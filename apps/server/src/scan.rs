//! A scan: finding what changed in the library, then generating what's missing.

use std::sync::{Arc, Mutex, PoisonError};

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tokio::task::{JoinSet, spawn_blocking};

use crate::api::{ApiError, AppState};
use crate::db::now;
use crate::library;

/// How the running scan is going, or how the last one went.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Status {
    pub running: bool,
    /// Whether it generates everything again, rather than only what's missing.
    pub regenerate: bool,
    /// Items that were to be processed, which is only known once the library has been walked.
    pub total: Option<usize>,
    pub processed: usize,
    pub added: usize,
    pub changed: usize,
    pub removed: usize,
    /// Files that couldn't be read or processed. The log says why, and the next scan tries again.
    pub failed: usize,
    /// Why the scan stopped early.
    pub error: Option<String>,
    pub finished_at: Option<i64>,
}

#[derive(Default)]
pub struct Scanner(Mutex<Status>);

impl Scanner {
    pub fn status(&self) -> Status {
        self.update(|status| status.clone())
    }

    fn update<T>(&self, change: impl FnOnce(&mut Status) -> T) -> T {
        change(&mut self.0.lock().unwrap_or_else(PoisonError::into_inner))
    }

    /// False if a scan is already running.
    fn begin(&self, regenerate: bool) -> bool {
        self.update(|status| {
            let idle = !status.running;
            if idle {
                *status = Status {
                    running: true,
                    regenerate,
                    ..Status::default()
                };
            }
            idle
        })
    }
}

#[derive(Debug, Default, Deserialize)]
pub struct Start {
    /// Generates the thumbnails and previews of everything again, for when how they're made has
    /// changed, and reads the dates in the files again.
    #[serde(default)]
    regenerate: bool,
}

/// `POST /api/scan`, with a `Start` as JSON or nothing.
pub async fn start(State(app): State<AppState>, body: Bytes) -> Result<(StatusCode, Json<Status>), ApiError> {
    let Start { regenerate } = if body.is_empty() {
        Start::default()
    } else {
        serde_json::from_slice(&body).map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "bad options"))?
    };
    if !app.scanner.begin(regenerate) {
        return Err(ApiError::new(StatusCode::CONFLICT, "A scan is already running"));
    }
    tokio::spawn(run(app.clone(), true, regenerate));
    Ok((StatusCode::ACCEPTED, Json(app.scanner.status())))
}

/// `GET /api/scan`
pub async fn status(State(app): State<AppState>) -> Json<Status> {
    Json(app.scanner.status())
}

/// Finishes what a scan was doing when the server stopped. Doesn't look for changes, and leaves
/// what failed for the next scan.
pub async fn resume(app: AppState) {
    let unfinished = app
        .db
        .call(|c| {
            c.query_row(
                "SELECT EXISTS (SELECT 1 FROM items WHERE done = 0 AND error IS NULL)",
                [],
                |row| row.get(0),
            )
        })
        .await;
    if matches!(unfinished, Ok(true)) && app.scanner.begin(false) {
        eprintln!("finishing the last scan");
        run(app, false, false).await;
    }
}

async fn run(app: AppState, walk: bool, regenerate: bool) {
    let result = scan(&app, walk, regenerate).await;
    let status = app.scanner.update(|status| {
        status.running = false;
        status.finished_at = Some(now());
        status.error = result.err();
        status.clone()
    });
    let Status {
        added,
        changed,
        removed,
        failed,
        ..
    } = status;
    eprintln!("scan finished: {added} added, {changed} changed, {removed} removed, {failed} failed");
    if let Some(error) = status.error {
        eprintln!("scan error: {error}");
    }
}

async fn scan(app: &AppState, walk: bool, regenerate: bool) -> Result<(), String> {
    if walk {
        let walker = app.clone();
        let changes = spawn_blocking(move || {
            let changes = library::update(&walker.db, &walker.config.library)?;
            for id in &changes.removed_ids {
                walker.tools.generated.remove(*id);
            }
            Ok::<_, String>(changes)
        })
        .await
        .expect("walking the library panicked")?;
        app.scanner.update(|status| {
            status.added = changes.added;
            status.changed = changes.changed;
            status.removed = changes.removed;
            status.failed = changes.unreadable;
        });
    }
    let describe = |error: rusqlite::Error| format!("database error: {error}");
    if regenerate {
        // What's there now stays until its replacement is ready. If the server stops, it carries on
        // from where it was when it starts again.
        app.db
            .call(|c| c.execute("UPDATE items SET done = 0, error = NULL", []))
            .await
            .map_err(describe)?;
    }

    let to_do = |is_video: bool| {
        app.db.call(move |c| {
            c.prepare(
                "SELECT id FROM items WHERE done = 0 AND is_video = ?1 AND (?2 OR error IS NULL) ORDER BY id",
            )?
            .query_map([is_video, walk], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()
        })
    };
    let photos = to_do(false).await.map_err(describe)?;
    let videos = to_do(true).await.map_err(describe)?;
    app.scanner
        .update(|status| status.total = Some(photos.len() + videos.len()));
    if photos.is_empty() && videos.is_empty() {
        return Ok(());
    }

    app.tools.check().await?;
    let generated = app.tools.generated.clone();
    spawn_blocking(move || generated.prepare())
        .await
        .expect("making directories panicked")
        .map_err(|error| format!("can't write to the data directory: {error}"))?;
    // A video takes a lot of memory, and as many threads as it can use, so they take turns.
    process_all(app, photos, app.config.jobs).await?;
    process_all(app, videos, 1).await
}

/// Processes `items`, `jobs` at a time.
async fn process_all(app: &AppState, items: Vec<i64>, jobs: usize) -> Result<(), String> {
    let items = Arc::new(Mutex::new(items.into_iter()));
    let mut workers: JoinSet<Result<(), String>> = JoinSet::new();
    for _ in 0..jobs {
        let (app, items) = (app.clone(), items.clone());
        workers.spawn(async move {
            loop {
                let next = items.lock().unwrap_or_else(PoisonError::into_inner).next();
                let Some(id) = next else { return Ok(()) };
                let ok = process(&app, id)
                    .await
                    .map_err(|error| format!("database error: {error}"))?;
                app.scanner.update(|status| {
                    status.processed += 1;
                    status.failed += usize::from(!ok);
                });
            }
        });
    }
    while let Some(result) = workers.join_next().await {
        // Returning drops the other workers, which stops them and the FFmpegs they're running.
        result.expect("a worker panicked")?;
    }
    Ok(())
}

/// Generates what an item needs and records it. False if that failed.
async fn process(app: &AppState, id: i64) -> rusqlite::Result<bool> {
    let library = app.config.library.clone();
    let item = app
        .db
        .call(move |c| {
            let Some(path) = library::path_of(c, &library, id)? else {
                return Ok(None);
            };
            c.query_row(
                "SELECT is_video, mtime_ms FROM items WHERE id = ?1",
                [id],
                |row| Ok((path, row.get::<_, bool>(0)?, row.get::<_, i64>(1)?)),
            )
            .optional()
        })
        .await?;
    let Some((path, is_video, mtime_ms)) = item else {
        return Ok(true);
    };

    let result = if is_video {
        app.tools.video(id, &path).await
    } else {
        app.tools.photo(id, &path).await
    };
    let (info, error) = match result {
        Ok(mut info) => {
            let error = info.preview_error.take();
            (Some(info), error)
        }
        Err(error) => (None, Some(error)),
    };
    let ok = error.is_none();
    if let Some(error) = &error {
        eprintln!("can't process {}: {error}", path.display());
    }
    app.db
        .call(move |c| {
            let has_thumb = info.is_some();
            let info = info.unwrap_or_default();
            // Nothing if the file was changed in the meantime. The version goes up with what was
            // made, which may have replaced what was there. What wasn't made again keeps what it
            // had: regenerating can fail where the last time didn't, and the old files are still
            // there. A file that changed has nothing to keep.
            c.prepare_cached(
                "UPDATE items SET taken_at = ifnull(?3, taken_at),
                     taken_local = CASE WHEN ?5 THEN ?9 ELSE taken_local END,
                     duration_ms = CASE WHEN ?5 THEN ?4 ELSE duration_ms END,
                     has_thumb = ?5 OR has_thumb, has_preview = CASE WHEN ?7 THEN ?6 ELSE has_preview END,
                     done = ?7, error = ?8, version = version + 1
                 WHERE id = ?1 AND mtime_ms = ?2",
            )?
            .execute(params![
                id,
                mtime_ms,
                info.taken_at.map(|date| date.at),
                info.duration_ms,
                has_thumb,
                is_video && ok,
                ok,
                error,
                info.taken_at.and_then(|date| date.local)
            ])
        })
        .await?;
    Ok(ok)
}

/// These run the real FFmpeg, and are skipped where there's none.
#[cfg(test)]
pub(crate) mod tests {
    use std::path::Path;
    use std::process::Command;
    use std::time::Duration;

    use axum::http::Method;
    use serde_json::Value;

    use super::*;
    use crate::server::tests::Client;

    /// A client of an app whose library has a file of every kind that matters, or `None` without
    /// FFmpeg. CI sets PHOTOS_REQUIRE_FFMPEG, so that the tests can't be skipped there.
    pub(crate) fn library() -> Option<Client> {
        let client = Client::new();
        if !client.app.config.ffmpeg.is_absolute() {
            assert!(
                std::env::var_os("PHOTOS_REQUIRE_FFMPEG").is_none(),
                "FFmpeg isn't in PATH"
            );
            eprintln!("skipped: FFmpeg isn't in PATH");
            return None;
        }
        let album = client.app.config.library.join("friends/alice");
        std::fs::create_dir_all(&album).unwrap();
        // Upright, this is red and green over blue and white. It's stored on its side.
        let quadrants = "color=red:s=300x400[r];color=lime:s=300x400[g];color=blue:s=300x400[b];\
                         color=white:s=300x400[w];[r][g]hstack[t];[b][w]hstack[u];[t][u]vstack,transpose=2";
        let picture = |name: &str| {
            ffmpeg(
                &client,
                &["-f", "lavfi", "-i", quadrants, "-frames:v", "1"],
                &album.join(name),
            )
        };
        picture("plain.jpg");
        picture("scan.tiff");
        picture("plain.png");
        ffmpeg(
            &client,
            &["-f", "lavfi", "-i", "color=gray:s=4000x1000", "-frames:v", "1"],
            &album.join("panorama.jpg"),
        );
        let turned = with_exif(&std::fs::read(album.join("plain.jpg")).unwrap());
        // An awkward name, and an extension that isn't what it is.
        std::fs::write(album.join("100%03d it's.jpg"), &turned).unwrap();
        std::fs::write(album.join("mislabeled.png"), &turned).unwrap();
        std::fs::write(
            album.join("phone.HEIC"),
            include_bytes!("../tests/fixtures/rotated.heic"),
        )
        .unwrap();
        let untiled = include_bytes!("../tests/fixtures/rotated-untiled.heic");
        std::fs::write(album.join("small.heic"), untiled).unwrap();
        std::fs::write(album.join("broken.jpg"), "not a photo").unwrap();

        let bob = client.app.config.library.join("friends/bob");
        std::fs::create_dir_all(&bob).unwrap();
        let video = |seconds: &str, name: &str| {
            let source = format!("testsrc2=s=640x360:r=30:d={seconds}");
            let date = "creation_time=2022-03-04T05:06:07Z";
            ffmpeg(
                &client,
                &[
                    "-f",
                    "lavfi",
                    "-i",
                    &source,
                    "-pix_fmt",
                    "yuv420p",
                    "-metadata",
                    date,
                ],
                &bob.join(name),
            );
        };
        video("20", "long.mov");
        video("1", "short.mp4");
        Some(client)
    }

    fn ffmpeg(client: &Client, args: &[&str], output: &Path) {
        let status = Command::new(&client.app.config.ffmpeg)
            .args(["-v", "error", "-y"])
            .args(args)
            .arg(output)
            .status()
            .unwrap();
        assert!(status.success());
    }

    /// A JPEG with Exif that says to turn it clockwise, and when it was taken.
    fn with_exif(jpeg: &[u8]) -> Vec<u8> {
        let mut exif = b"Exif\0\0MM\0\x2a\0\0\0\x08".to_vec();
        exif.extend(b"\0\x02\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\x87\x69\0\x04\0\0\0\x01\0\0\0\x26\0\0\0\0");
        exif.extend(b"\0\x01\x90\x03\0\x02\0\0\0\x14\0\0\0\x38\0\0\0\x002021:05:06 07:08:09\0");
        let length = (exif.len() as u16 + 2).to_be_bytes();
        [&jpeg[..2], b"\xff\xe1", &length, &exif, &jpeg[2..]].concat()
    }

    /// Scans, and returns the status once that's finished.
    pub(crate) async fn scan(client: &Client) -> Value {
        start(client, "").await
    }

    /// Scans with options, and returns the status once that's finished.
    async fn start(client: &Client, options: &str) -> Value {
        let request = axum::http::Request::builder()
            .method(Method::POST)
            .uri("/api/scan")
            .header(axum::http::header::COOKIE, &client.cookie)
            .header("x-photos", "1");
        let response = client.send(request, options).await;
        assert_eq!(response.status(), StatusCode::ACCEPTED);
        loop {
            let (_, status) = client.call(Method::GET, "/api/scan").await;
            if status["running"] == false {
                return status;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    pub(crate) fn id(client: &Client, name: &str) -> i64 {
        client
            .app
            .db
            .with(|c| c.query_row("SELECT id FROM items WHERE name = ?1", [name], |row| row.get(0)))
            .unwrap()
    }

    /// The colors of the four quarters of a picture, rounded to all or nothing.
    fn quarters(client: &Client, picture: &Path) -> Vec<[bool; 3]> {
        let output = Command::new(&client.app.config.ffmpeg)
            .args(["-v", "error", "-i"])
            .arg(picture)
            .args([
                "-vf",
                "format=rgb24,scale=2:2:flags=area",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "-",
            ])
            .output()
            .unwrap();
        output
            .stdout
            .chunks(3)
            .map(|pixel| [pixel[0] > 128, pixel[1] > 128, pixel[2] > 128])
            .collect()
    }

    fn size(client: &Client, path: &Path) -> String {
        let output = Command::new(&client.app.config.ffprobe)
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=codec_name,width,height",
                "-of",
                "csv=p=0",
            ])
            .arg(path)
            .output()
            .unwrap();
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }

    #[tokio::test]
    async fn generates_what_the_library_needs() {
        let Some(client) = library() else { return };
        let status = scan(&client).await;
        assert_eq!(status["added"], 11, "{status}");
        assert_eq!(status["processed"], 11, "{status}");
        assert_eq!(status["failed"], 1, "only broken.jpg: {status}");
        assert_eq!(status["error"], Value::Null);

        let generated = &client.app.tools.generated;
        let upright = [
            [true, false, false],
            [false, true, false],
            [false, false, true],
            [true, true, true],
        ];
        // In the photo's shape, with the shorter side as long as a grid cell needs.
        // In the photo's shape, with the shorter side as long as a grid cell needs, and never larger
        // than the photo.
        for (name, expected) in [
            ("100%03d it's.jpg", "mjpeg,400,534"),
            ("mislabeled.png", "mjpeg,400,534"),
            ("phone.HEIC", "mjpeg,400,534"),
            ("small.heic", "mjpeg,300,400"),
        ] {
            let id = id(&client, name);
            assert_eq!(size(&client, &generated.thumb(id)), expected, "{name}");
            assert_eq!(quarters(&client, &generated.thumb(id)), upright, "{name}");
        }
        // A panorama's longer side is what's limited.
        for (name, expected) in [
            ("scan.tiff", "mjpeg,534,400"),
            ("short.mp4", "mjpeg,640,360"),
            ("panorama.jpg", "mjpeg,800,200"),
        ] {
            assert_eq!(
                size(&client, &generated.thumb(id(&client, name))),
                expected,
                "{name}"
            );
        }
        for (name, expected) in [("phone.HEIC", "mjpeg,1200,1600"), ("scan.tiff", "mjpeg,800,600")] {
            assert_eq!(
                size(&client, &generated.display(id(&client, name))),
                expected,
                "{name}"
            );
        }
        assert_eq!(
            quarters(&client, &generated.display(id(&client, "phone.HEIC"))),
            upright
        );
        assert!(
            !generated.display(id(&client, "plain.png")).exists(),
            "browsers can show a PNG"
        );

        for (name, seconds) in [("long.mov", 6.0), ("short.mp4", 1.0)] {
            let preview = generated.preview(id(&client, name));
            assert_eq!(size(&client, &preview), "h264,400,400", "{name}");
            let probe = client.app.tools.ffprobe.clone();
            let output = Command::new(probe)
                .args([
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration",
                    "-of",
                    "csv=p=0",
                ])
                .arg(&preview)
                .output()
                .unwrap();
            let duration: f64 = String::from_utf8(output.stdout).unwrap().trim().parse().unwrap();
            assert!(
                (duration - seconds).abs() < 0.5,
                "{name} has a preview of {duration} seconds"
            );
        }

        let taken_at = |name: &str| {
            let id = id(&client, name);
            client
                .app
                .db
                .with(|c| {
                    c.query_row("SELECT taken_at FROM items WHERE id = ?1", [id], |row| {
                        row.get::<_, i64>(0)
                    })
                })
                .unwrap()
        };
        for name in ["100%03d it's.jpg", "phone.HEIC"] {
            assert_eq!(taken_at(name), 1_620_284_889, "{name}");
        }
        assert_eq!(taken_at("long.mov"), 1_646_370_367);
        let leftovers = std::fs::read_dir(client.app.config.data.join("generated/tmp"))
            .unwrap()
            .count();
        assert_eq!(leftovers, 0);

        // Only what failed is tried again, and what's removed takes its files with it.
        let gone = id(&client, "long.mov");
        std::fs::remove_file(client.app.config.library.join("friends/bob/long.mov")).unwrap();
        let status = scan(&client).await;
        assert_eq!(
            (&status["removed"], &status["total"]),
            (&1.into(), &1.into()),
            "{status}"
        );
        assert!(!generated.thumb(gone).exists() && !generated.preview(gone).exists());
    }

    #[tokio::test]
    async fn regenerates_everything() {
        let Some(client) = library() else { return };
        scan(&client).await;
        let versions = || {
            client
                .app
                .db
                .with(|c| {
                    c.prepare("SELECT id, version FROM items ORDER BY id")?
                        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                        .collect::<rusqlite::Result<Vec<(i64, i64)>>>()
                })
                .unwrap()
        };
        let before = versions();
        let thumb = client.app.tools.generated.thumb(id(&client, "phone.HEIC"));
        std::fs::remove_file(&thumb).unwrap();

        assert_eq!(scan(&client).await["total"], 1, "only broken.jpg is tried again");
        let status = start(&client, r#"{"regenerate":true}"#).await;
        assert_eq!(
            (&status["regenerate"], &status["processed"], &status["failed"]),
            (&true.into(), &11.into(), &1.into()),
            "{status}"
        );
        assert!(thumb.exists());
        // So that what was cached of them isn't used again.
        for ((id, old), (_, new)) in before.iter().zip(versions()) {
            assert!(new > *old, "item {id}");
        }

        // One that can't be made again keeps what it had. The scan only sees the change in it if
        // its size or time does.
        let path = client.app.config.library.join("friends/alice/plain.jpg");
        let file = std::fs::File::options().write(true).open(&path).unwrap();
        let modified = file.metadata().unwrap().modified().unwrap();
        let length = file.metadata().unwrap().len() as usize;
        std::fs::write(&path, vec![b'x'; length]).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        let status = start(&client, r#"{"regenerate":true}"#).await;
        assert_eq!(
            (&status["changed"], &status["failed"]),
            (&0.into(), &2.into()),
            "{status}"
        );
        let plain = id(&client, "plain.jpg");
        let has_thumb: bool = client
            .app
            .db
            .with(|c| {
                c.query_row("SELECT has_thumb FROM items WHERE id = ?1", [plain], |row| {
                    row.get(0)
                })
            })
            .unwrap();
        assert!(has_thumb && client.app.tools.generated.thumb(plain).exists());
    }

    #[tokio::test]
    async fn says_when_ffmpeg_is_missing() {
        let client = Client::with(|config| config.ffmpeg = "/nowhere/ffmpeg".into());
        std::fs::create_dir_all(&client.app.config.library).unwrap();
        std::fs::write(client.app.config.library.join("1.jpg"), "x").unwrap();
        let status = scan(&client).await;
        assert!(
            status["error"].as_str().unwrap().contains("/nowhere/ffmpeg"),
            "{status}"
        );
        assert_eq!(status["added"], 1, "what was found is kept");
    }

    #[tokio::test]
    async fn runs_one_scan_at_a_time() {
        let client = Client::new();
        assert!(client.app.scanner.begin(false));
        assert_eq!(
            client.call(Method::POST, "/api/scan").await.0,
            StatusCode::CONFLICT
        );
    }
}
