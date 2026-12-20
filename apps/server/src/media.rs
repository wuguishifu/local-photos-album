//! Thumbnails and previews, which FFmpeg makes, and what a file says about itself.

use std::fs;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use exif::{In, Tag, Value};
use serde::Deserialize;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::Command;

/// A thumbnail's shorter side: a grid cell on a high density screen, which crops it to a square. It
/// keeps the item's shape, so that the viewer can show it in place until the rest arrives.
const THUMB: u32 = 400;
/// A thumbnail's longer side at most, for panoramas and tall screenshots. Their shorter side is less.
const THUMB_LONGEST: u32 = 800;
/// Previews are squares of this many pixels, to play over a thumbnail in the grid.
const SQUARE: u32 = 400;
/// The longest side of the JPEG made of a photo browsers can't show.
const DISPLAY: u32 = 2560;
/// A preview is this many clips, spread over the video, of this many seconds each.
const CLIPS: u32 = 5;
const CLIP_SECONDS: f64 = 1.2;
/// A damaged file can keep FFmpeg busy forever.
const TIMEOUT: Duration = Duration::from_secs(300);

/// The files made for each item, named after its id.
#[derive(Debug, Clone)]
pub struct Generated(PathBuf);

impl Generated {
    pub fn new(data: &Path) -> Self {
        Self(data.join("generated"))
    }

    /// A still of any item.
    pub fn thumb(&self, id: i64) -> PathBuf {
        self.path(id, "thumb.jpg")
    }

    /// A short silent video of a video.
    pub fn preview(&self, id: i64) -> PathBuf {
        self.path(id, "preview.mp4")
    }

    /// A photo that browsers can't show, as one they can.
    pub fn display(&self, id: i64) -> PathBuf {
        self.path(id, "display.jpg")
    }

    /// Spread over 256 directories, so none of them gets huge.
    fn path(&self, id: i64, name: &str) -> PathBuf {
        self.0
            .join(format!("{:02x}", id & 0xff))
            .join(format!("{id}-{name}"))
    }

    fn temporary(&self) -> PathBuf {
        self.0.join("tmp")
    }

    /// Makes the directories, and clears out what an interrupted run left behind.
    pub fn prepare(&self) -> std::io::Result<()> {
        let _ = fs::remove_dir_all(self.temporary());
        fs::create_dir_all(self.temporary())?;
        (0..=0xff).try_for_each(|id| fs::create_dir_all(self.path(id, "").parent().expect("has a parent")))
    }

    pub fn remove(&self, id: i64) {
        for path in [self.thumb(id), self.preview(id), self.display(id)] {
            let _ = fs::remove_file(path);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Date {
    /// Seconds since 1970, for ordering. Without a time zone, which is common in Exif, the date
    /// is taken to be in UTC.
    pub at: i64,
    /// What the clock said where it was taken, as if that were UTC. `None` if the file only has
    /// the date in UTC, which doesn't tell.
    pub local: Option<i64>,
}

#[derive(Debug, Default)]
pub struct Info {
    /// If the file says.
    pub taken_at: Option<Date>,
    pub duration_ms: Option<i64>,
    /// Why there's a thumbnail but no preview.
    pub preview_error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Format {
    /// What FFmpeg calls the decoder.
    Plain(&'static str),
    Heic,
    Avif,
}

/// What a photo really is. Names lie: phones and apps save HEIC as .jpg and JPEG as .png.
fn sniff(head: &[u8]) -> Option<Format> {
    Some(match head {
        [0xff, 0xd8, 0xff, ..] => Format::Plain("mjpeg"),
        [0x89, b'P', b'N', b'G', ..] => Format::Plain("png"),
        [b'G', b'I', b'F', b'8', ..] => Format::Plain("gif"),
        [b'B', b'M', ..] => Format::Plain("bmp"),
        [b'I', b'I', 42, 0, ..] | [b'M', b'M', 0, 42, ..] => Format::Plain("tiff"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Format::Plain("webp"),
        [
            _,
            _,
            _,
            _,
            b'f',
            b't',
            b'y',
            b'p',
            b'a',
            b'v',
            b'i',
            b'f' | b's',
            ..,
        ] => Format::Avif,
        [_, _, _, _, b'f', b't', b'y', b'p', ..] => Format::Heic,
        _ => return None,
    })
}

/// How a photo has to be turned to be upright, as Exif counts it: 1 is as it is.
type Orientation = u32;

fn upright(orientation: Orientation) -> &'static str {
    match orientation {
        2 => "hflip",
        3 => "hflip,vflip",
        4 => "vflip",
        5 => "transpose=0",
        6 => "transpose=1",
        7 => "transpose=3",
        8 => "transpose=2",
        _ => "null",
    }
}

fn square() -> String {
    format!("scale={SQUARE}:{SQUARE}:force_original_aspect_ratio=increase,crop={SQUARE}:{SQUARE},setsar=1")
}

/// Scales to a thumbnail, in the shape it's shown in: a video's pixels needn't be square. Never up.
fn thumb() -> String {
    let shown = "iw*sar";
    let scale = format!("min(min({THUMB}/min({shown},ih),{THUMB_LONGEST}/max({shown},ih)),1)");
    // Even sides, which 4:2:0 needs.
    let side = |length: &str| format!("max(2,round({length}*{scale}/2)*2)");
    format!("scale='{}':'{}',setsar=1", side(shown), side("ih"))
}

#[derive(Debug, Clone)]
pub struct Tools {
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
    pub generated: Generated,
}

impl Tools {
    /// Whether FFmpeg and FFprobe run at all.
    pub async fn check(&self) -> Result<(), String> {
        for tool in [&self.ffmpeg, &self.ffprobe] {
            run(Command::new(tool).arg("-version")).await.map_err(|error| {
                format!(
                    "can't run {}: {error}. Is it mounted, and a static build for this CPU?",
                    tool.display()
                )
            })?;
        }
        Ok(())
    }

    /// Makes the thumbnail of a photo, and a version of it to display if browsers can't.
    pub async fn photo(&self, id: i64, source: &Path) -> Result<Info, String> {
        let path = source.to_owned();
        let (format, orientation, taken_at) = tokio::task::spawn_blocking(move || read_photo(&path))
            .await
            .expect("reading a photo panicked")
            .map_err(|error| error.to_string())?;
        let format = format.ok_or("not a photo, or a kind that isn't supported")?;
        // Browsers go by the container for AVIF, whatever its Exif says, and they show the original.
        let orientation = orientation.filter(|_| format != Format::Avif);

        let mut command = self.ffmpeg();
        // `input` is the filters that give the whole, upright photo.
        let input = match format {
            // FFmpeg would take a % in the name for a pattern, and the extension for the format.
            // Which versions turn photos upright differs, so none of them get to.
            Format::Plain(decoder) => {
                command.args([
                    "-f",
                    "image2",
                    "-pattern_type",
                    "none",
                    "-c:v",
                    decoder,
                    "-noautorotate",
                ]);
                format!("[0:v:0]{}", upright(orientation.unwrap_or(1)))
            }
            Format::Heic | Format::Avif => match self.tiles(source).await? {
                Some(grid) => {
                    command.arg("-noautorotate");
                    let turn = upright(orientation.unwrap_or(grid.orientation));
                    format!("{},{turn}", grid.filter)
                }
                // FFmpeg 7 doesn't turn these by itself, and later versions do.
                None => match orientation {
                    Some(orientation) => {
                        command.arg("-noautorotate");
                        format!("[0:V:0]{}", upright(orientation))
                    }
                    None => "[0:V:0]null".into(),
                },
            },
        };
        command.args(["-threads", "1", "-i"]).arg(source);

        let mut outputs = vec![Output::new(self, id, self.generated.thumb(id))];
        if matches!(format, Format::Heic | Format::Plain("tiff")) {
            outputs.push(Output::new(self, id, self.generated.display(id)));
            command.args([
                "-filter_complex",
                &format!(
                    "{input},split[a][b];[a]{},format=yuvj420p[thumb];
                     [b]scale='min({DISPLAY},iw)':'min({DISPLAY},ih)':force_original_aspect_ratio=decrease,\
                     format=yuvj420p[display]",
                    thumb()
                ),
            ]);
        } else {
            command.args([
                "-filter_complex",
                &format!("{input},{},format=yuvj420p[thumb]", thumb()),
            ]);
        }
        for (output, label) in outputs.iter().zip(["[thumb]", "[display]"]) {
            // Without the metadata: an orientation in it would turn the photo again.
            command.args([
                "-map",
                label,
                "-map_metadata",
                "-1",
                "-frames:v",
                "1",
                "-q:v",
                "4",
                "-f",
                "mjpeg",
            ]);
            command.arg(&output.temporary);
        }
        run(&mut command).await?;
        outputs.into_iter().try_for_each(Output::keep)?;
        Ok(Info {
            taken_at,
            ..Info::default()
        })
    }

    /// Makes the thumbnail and the preview of a video.
    pub async fn video(&self, id: i64, source: &Path) -> Result<Info, String> {
        let Probe { streams, format, .. } = self
            .probe(
                source,
                "format=duration:format_tags:stream=codec_type:stream_disposition=attached_pic",
                &[],
            )
            .await?;
        // An audio file's cover art is a video stream too.
        if !streams
            .iter()
            .any(|stream| stream.codec_type == "video" && stream.disposition.attached_pic == 0)
        {
            return Err("there's no video in it".into());
        }
        let seconds = format
            .duration
            .as_deref()
            .and_then(|duration| duration.parse().ok())
            .unwrap_or(0.0);
        let taken_at = format
            .tags
            .apple
            .or(format.tags.creation_time)
            .and_then(|date| parse_date(&date, None));

        // Past the start, which is often black or a blur.
        let still = f64::min(seconds / 10.0, 3.0);
        if let Err(error) = self.still(id, source, still).await {
            if still == 0.0 {
                return Err(error);
            }
            self.still(id, source, 0.0).await?;
        }
        Ok(Info {
            // Cameras whose clock was never set write the year their format counts from.
            taken_at: taken_at.filter(|date| date.at > 366 * 24 * 60 * 60),
            duration_ms: (seconds > 0.0).then_some((seconds * 1000.0) as i64),
            preview_error: self.clips(id, source, seconds).await.err(),
        })
    }

    async fn still(&self, id: i64, source: &Path, at: f64) -> Result<(), String> {
        let output = Output::new(self, id, self.generated.thumb(id));
        let mut command = self.ffmpeg();
        command
            .args(["-threads", "2", "-ss", &at.to_string(), "-i"])
            .arg(source);
        command.args([
            "-map",
            "0:V:0",
            "-map_metadata",
            "-1",
            "-frames:v",
            "1",
            "-q:v",
            "4",
        ]);
        command
            .args(["-vf", &format!("{},format=yuvj420p", thumb()), "-f", "mjpeg"])
            .arg(&output.temporary);
        run(&mut command).await?;
        output.keep()
    }

    /// Cuts the clips one by one and then joins them. Doing it all at once would keep a decoder
    /// open for each, which takes over a gigabyte for a 4K video.
    async fn clips(&self, id: i64, source: &Path, seconds: f64) -> Result<(), String> {
        let total = CLIP_SECONDS * f64::from(CLIPS);
        let clips: Vec<(f64, f64)> = if seconds > total {
            let part = seconds / f64::from(CLIPS);
            (0..CLIPS)
                .map(|i| ((f64::from(i) + 0.5) * part - CLIP_SECONDS / 2.0, CLIP_SECONDS))
                .collect()
        } else {
            vec![(0.0, total)]
        };

        let mut parts = Vec::new();
        for (i, (start, length)) in clips.into_iter().enumerate() {
            let part = Temporary(self.generated.temporary().join(format!("{id}-{i}.mp4")));
            let mut command = self.ffmpeg();
            command.args([
                "-threads",
                "2",
                "-ss",
                &start.to_string(),
                "-t",
                &length.to_string(),
                "-i",
            ]);
            command
                .arg(source)
                .args(["-map", "0:V:0", "-an", "-sn", "-dn", "-map_metadata", "-1"]);
            command.args(["-vf", &format!("fps=24,{},format=yuv420p", square())]);
            command.args([
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-threads", "2", "-f", "mp4",
            ]);
            run(command.arg(&part.0)).await?;
            parts.push(part);
        }

        let list = Temporary(self.generated.temporary().join(format!("{id}.txt")));
        let names: String = (0..parts.len()).map(|i| format!("file {id}-{i}.mp4\n")).collect();
        fs::write(&list.0, names).map_err(|error| error.to_string())?;
        let output = Output::new(self, id, self.generated.preview(id));
        let mut command = self.ffmpeg();
        command.args(["-f", "concat", "-i"]).arg(&list.0);
        // faststart puts the index first, so a browser can play it as it arrives.
        command
            .args(["-c", "copy", "-movflags", "+faststart", "-f", "mp4"])
            .arg(&output.temporary);
        run(&mut command).await?;
        output.keep()
    }

    fn ffmpeg(&self) -> Command {
        let mut command = Command::new(&self.ffmpeg);
        command.args(["-nostdin", "-hide_banner", "-v", "error", "-y"]);
        command
    }

    async fn probe(&self, source: &Path, entries: &str, extra: &[&str]) -> Result<Probe, String> {
        let mut command = Command::new(&self.ffprobe);
        command.args(["-v", "error", "-of", "json"]).args(extra);
        if !entries.is_empty() {
            command.args(["-show_entries", entries]);
        }
        let json = run(command.arg(source)).await?;
        serde_json::from_slice(&json).map_err(|error| format!("can't read ffprobe's output: {error}"))
    }

    /// Phones store a HEIC as a grid of tiles, each a stream of its own. FFmpeg 7 is the first to
    /// say how they fit together, and leaves joining them to us.
    async fn tiles(&self, source: &Path) -> Result<Option<Grid>, String> {
        let probe = self
            .probe(source, "", &["-show_stream_groups"])
            .await
            .map_err(|error| {
                if error.contains("show_stream_groups") {
                    "HEIC and AVIF photos need FFmpeg 7 or later".into()
                } else {
                    error
                }
            })?;
        Ok(probe.stream_groups.iter().find_map(StreamGroup::grid))
    }
}

struct Grid {
    filter: String,
    /// From the container, for files with no Exif.
    orientation: Orientation,
}

#[derive(Deserialize)]
struct Probe {
    #[serde(default)]
    streams: Vec<Stream>,
    #[serde(default)]
    format: ProbeFormat,
    #[serde(default)]
    stream_groups: Vec<StreamGroup>,
}

#[derive(Deserialize)]
struct Stream {
    #[serde(default)]
    codec_type: String,
    #[serde(default)]
    disposition: Disposition,
}

#[derive(Deserialize, Default)]
struct Disposition {
    #[serde(default)]
    attached_pic: u8,
}

#[derive(Deserialize, Default)]
struct ProbeFormat {
    duration: Option<String>,
    #[serde(default)]
    tags: Tags,
}

#[derive(Deserialize, Default)]
struct Tags {
    creation_time: Option<String>,
    /// The same, with the time zone it was taken in.
    #[serde(rename = "com.apple.quicktime.creationdate")]
    apple: Option<String>,
}

#[derive(Deserialize)]
struct StreamGroup {
    #[serde(default)]
    components: Vec<TileGrid>,
    #[serde(default)]
    side_data_list: Vec<SideData>,
}

#[derive(Deserialize)]
struct TileGrid {
    width: u32,
    height: u32,
    #[serde(default)]
    horizontal_offset: u32,
    #[serde(default)]
    vertical_offset: u32,
    #[serde(default)]
    subcomponents: Vec<Tile>,
}

#[derive(Deserialize)]
struct Tile {
    stream_index: u32,
    tile_horizontal_offset: u32,
    tile_vertical_offset: u32,
}

#[derive(Deserialize)]
struct SideData {
    rotation: Option<f64>,
}

impl StreamGroup {
    fn grid(&self) -> Option<Grid> {
        let TileGrid {
            width,
            height,
            horizontal_offset: x,
            vertical_offset: y,
            subcomponents: tiles,
        } = self
            .components
            .iter()
            .find(|grid| !grid.subcomponents.is_empty())?;
        let inputs: String = tiles
            .iter()
            .map(|tile| format!("[0:{}]", tile.stream_index))
            .collect();
        let stack = if tiles.len() == 1 {
            String::new()
        } else {
            let layout: Vec<String> = tiles
                .iter()
                .map(|tile| format!("{}_{}", tile.tile_horizontal_offset, tile.tile_vertical_offset))
                .collect();
            format!("xstack=inputs={}:layout={},", tiles.len(), layout.join("|"))
        };
        // FFprobe counts counterclockwise.
        let orientation = match self.side_data_list.iter().find_map(|data| data.rotation) {
            Some(-90.0) => 6,
            Some(90.0) => 8,
            Some(180.0 | -180.0) => 3,
            _ => 1,
        };
        Some(Grid {
            filter: format!("{inputs}{stack}crop={width}:{height}:{x}:{y}"),
            orientation,
        })
    }
}

/// A file FFmpeg writes to one place, which only then goes where it's served from. So what's there
/// is always whole.
struct Output {
    temporary: PathBuf,
    path: PathBuf,
}

impl Output {
    fn new(tools: &Tools, id: i64, path: PathBuf) -> Self {
        let name = path.file_name().expect("has a name").to_string_lossy();
        debug_assert!(name.starts_with(&id.to_string()));
        Self {
            temporary: tools.generated.temporary().join(&*name),
            path,
        }
    }

    fn keep(self) -> Result<(), String> {
        // FFmpeg can succeed without writing a frame, if a file ends before where it looked.
        let empty = fs::metadata(&self.temporary).map_or(true, |metadata| metadata.len() == 0);
        if empty {
            return Err("FFmpeg found no picture in it".into());
        }
        fs::rename(&self.temporary, &self.path)
            .map_err(|error| format!("can't write {}: {error}", self.path.display()))
    }
}

/// A file that's deleted when it's done with.
struct Temporary(PathBuf);

impl Drop for Temporary {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Runs a command and returns its output, or the start of what it complained about.
async fn run(command: &mut Command) -> Result<Vec<u8>, String> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| error.to_string())?;
    let stdout = read_start(child.stdout.take().expect("is piped"), 1 << 20);
    let stderr = read_start(child.stderr.take().expect("is piped"), 1 << 10);
    let finished = tokio::time::timeout(TIMEOUT, async { tokio::join!(stdout, stderr, child.wait()) }).await;
    let (stdout, stderr, status) =
        finished.map_err(|_| format!("gave up after {} seconds", TIMEOUT.as_secs()))?;
    let status = status.map_err(|error| error.to_string())?;
    if status.success() {
        return Ok(stdout);
    }
    let complaint = String::from_utf8_lossy(&stderr);
    match complaint.lines().find(|line| !line.trim().is_empty()) {
        Some(line) => Err(line.trim().to_owned()),
        None => Err(status.to_string()),
    }
}

/// Reads to the end but keeps only the start: FFmpeg can have a lot to say about a damaged file.
async fn read_start(mut stream: impl AsyncRead + Unpin, limit: u64) -> Vec<u8> {
    let mut start = Vec::new();
    let _ = (&mut stream).take(limit).read_to_end(&mut start).await;
    let _ = tokio::io::copy(&mut stream, &mut tokio::io::sink()).await;
    start
}

/// A photo's format, orientation and date, the last two if it has Exif with them in it.
fn read_photo(path: &Path) -> std::io::Result<(Option<Format>, Option<Orientation>, Option<Date>)> {
    let mut head = Vec::new();
    fs::File::open(path)?.take(16).read_to_end(&mut head)?;
    let format = sniff(&head);

    let mut reader = exif::Reader::new();
    reader.continue_on_error(true);
    let exif = reader
        .read_from_container(&mut BufReader::new(fs::File::open(path)?))
        .or_else(|error| error.distill_partial_result(|_| {}));
    let Ok(exif) = exif else {
        return Ok((format, None, None));
    };
    let orientation = exif
        .get_field(Tag::Orientation, In::PRIMARY)
        .and_then(|field| field.value.get_uint(0))
        .filter(|orientation| (1..=8).contains(orientation));
    let text = |tag| match &exif.get_field(tag, In::PRIMARY)?.value {
        Value::Ascii(lines) => Some(String::from_utf8_lossy(lines.first()?).into_owned()),
        _ => None,
    };
    let taken_at = [
        (Tag::DateTimeOriginal, Tag::OffsetTimeOriginal),
        (Tag::DateTimeDigitized, Tag::OffsetTimeDigitized),
    ]
    .into_iter()
    .find_map(|(date, offset)| parse_date(&text(date)?, text(offset).as_deref()));
    Ok((format, orientation, taken_at))
}

/// Reads a date like Exif's `2021:05:06 07:08:09` or FFmpeg's `2021-05-06T07:08:09.000000Z`.
fn parse_date(date: &str, offset: Option<&str>) -> Option<Date> {
    let number = |range: std::ops::Range<usize>| date.get(range)?.parse::<i64>().ok();
    let (year, month, day) = (number(0..4)?, number(5..7)?, number(8..10)?);
    let (hour, minute, second) = (number(11..13)?, number(14..16)?, number(17..19)?);
    if year == 0 || !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 {
        return None;
    }
    // Days since 1970, counting years from March so that a leap day comes last.
    let (y, m) = if month > 2 {
        (year, month - 3)
    } else {
        (year - 1, month + 9)
    };
    let days = y * 365 + y / 4 - y / 100 + y / 400 + (m * 153 + 2) / 5 + day - 1 - 719_468;
    let offset = offset
        .or_else(|| date.get(19..))
        .and_then(parse_offset)
        .unwrap_or(0);
    let local = days * 86_400 + hour * 3600 + minute * 60 + second;
    Some(Date {
        at: local - offset,
        local: (!date.ends_with('Z')).then_some(local),
    })
}

/// The seconds in a time zone like `+02:00` or `-0800`, after any fraction of a second.
fn parse_offset(text: &str) -> Option<i64> {
    let text = &text[text.find(['+', '-'])?..];
    let digits: String = text.chars().filter(char::is_ascii_digit).collect();
    let seconds = digits.get(0..2)?.parse::<i64>().ok()? * 3600 + digits.get(2..4)?.parse::<i64>().ok()? * 60;
    Some(if text.starts_with('-') { -seconds } else { seconds })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_dates() {
        let date = |text, offset| parse_date(text, offset).map(|date| date.at);
        assert_eq!(date("1970:01:01 00:00:00", None), Some(0));
        assert_eq!(date("2021:05:06 07:08:09", None), Some(1_620_284_889));
        assert_eq!(
            date("2021:05:06 07:08:09", Some("+02:00")),
            Some(1_620_284_889 - 7200)
        );
        assert_eq!(date("2021-05-06T07:08:09.000000Z", None), Some(1_620_284_889));
        assert_eq!(
            date("2021-05-06T07:08:09-0800", None),
            Some(1_620_284_889 + 28_800)
        );
        assert_eq!(date("2024:02:29 12:00:00", None), Some(1_709_208_000));
        assert_eq!(date("2000:03:01 00:00:00", None), Some(951_868_800));
        for bad in [
            "",
            "0000:00:00 00:00:00",
            "    :  :     :  :  ",
            "2021:13:01 00:00:00",
            "2021:05:06",
        ] {
            assert_eq!(date(bad, None), None, "{bad}");
        }

        let local = |text, offset| parse_date(text, offset).unwrap().local;
        assert_eq!(local("2021:05:06 07:08:09", Some("+02:00")), Some(1_620_284_889));
        assert_eq!(local("2021-05-06T07:08:09-0800", None), Some(1_620_284_889));
        assert_eq!(local("2021-05-06T07:08:09.000000Z", None), None);
    }

    #[test]
    fn knows_a_photo_by_its_contents() {
        assert_eq!(sniff(b"\xff\xd8\xff\xe1"), Some(Format::Plain("mjpeg")));
        assert_eq!(sniff(b"\0\0\0\x18ftypheic"), Some(Format::Heic));
        assert_eq!(sniff(b"\0\0\0\x18ftypavif"), Some(Format::Avif));
        assert_eq!(sniff(b"<html>"), None);
        assert_eq!(sniff(b""), None);
    }
}
