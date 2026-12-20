//! Finding what changed in the library, and bringing the database in line with it.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use rusqlite::{Connection, OptionalExtension, params};

use crate::db::Db;

const PHOTOS: &[&str] = &[
    "jpg", "jpeg", "jpe", "png", "webp", "gif", "heic", "heif", "hif", "avif", "tif", "tiff", "bmp",
];
const VIDEOS: &[&str] = &[
    "mp4", "mov", "m4v", "mkv", "webm", "avi", "mts", "m2ts", "3gp", "3g2", "mpg", "mpeg", "wmv", "flv",
    "ogv",
];
/// Folders that NASes and operating systems keep for themselves. Synology's @eaDir is full of
/// JPEG thumbnails of its own.
const IGNORED: &[&str] = &[
    "@eaDir",
    "#recycle",
    "#snapshot",
    "@Recycle",
    "@Recently-Snapshot",
    "$RECYCLE.BIN",
    "System Volume Information",
    "lost+found",
];

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Changes {
    pub added: usize,
    pub changed: usize,
    pub removed: usize,
    /// Files and folders that couldn't be read. What the database has for them is kept.
    pub unreadable: usize,
    /// The removed items, whose generated files are no longer needed.
    pub removed_ids: Vec<i64>,
}

struct Folder {
    folders: Vec<String>,
    files: Vec<File>,
    unreadable: usize,
}

struct File {
    name: String,
    is_video: bool,
    size: i64,
    mtime_ms: i64,
}

struct Walk<'a> {
    db: &'a Db,
    library: &'a Path,
    scan: i64,
    changes: Changes,
}

/// Walks all of `library`. The database is updated a folder at a time, so it's never held while
/// waiting for the disk and the walk's memory doesn't grow with the library.
pub fn update(db: &Db, library: &Path) -> Result<Changes, String> {
    let root =
        read(library).map_err(|error| format!("can't read the library, {}: {error}", library.display()))?;
    let has_items = db
        .with(|c| {
            c.query_row("SELECT EXISTS (SELECT 1 FROM items)", [], |row| {
                row.get::<_, bool>(0)
            })
        })
        .map_err(describe)?;
    if has_items && root.folders.is_empty() && root.files.is_empty() {
        // Much more likely to be a mount that's gone than a library that is, and going along with
        // it would throw away every thumbnail.
        return Err(format!(
            "the library, {}, is empty. Is it mounted?",
            library.display()
        ));
    }

    let scan = db
        .with(|c| {
            c.query_row("SELECT ifnull(max(scan), 0) + 1 FROM albums", [], |row| {
                row.get(0)
            })
        })
        .map_err(describe)?;
    let mut walk = Walk {
        db,
        library,
        scan,
        changes: Changes::default(),
    };
    walk.visit(None, String::new(), root).map_err(describe)?;
    let removed = db.with(|c| remove_missing_albums(c, scan)).map_err(describe)?;
    walk.changes.removed += removed.len();
    walk.changes.removed_ids.extend(removed);
    Ok(walk.changes)
}

fn describe(error: rusqlite::Error) -> String {
    format!("database error: {error}")
}

impl Walk<'_> {
    fn visit(&mut self, parent: Option<i64>, path: String, folder: Folder) -> rusqlite::Result<()> {
        let Folder {
            folders,
            files,
            unreadable,
        } = folder;
        self.changes.unreadable += unreadable;
        let album = self.db.with(|c| {
            let transaction = c.transaction()?;
            let album = upsert_album(&transaction, parent, &path, self.scan)?;
            // A file that can't be read may still be there, so nothing is removed on its account.
            update_items(&transaction, album, files, unreadable == 0, &mut self.changes)?;
            transaction.commit()?;
            Ok::<_, rusqlite::Error>(album)
        })?;
        for name in folders {
            let path = if path.is_empty() {
                name
            } else {
                format!("{path}/{name}")
            };
            match read(&self.library.join(&path)) {
                Ok(folder) => self.visit(Some(album), path, folder)?,
                Err(error) => {
                    eprintln!("can't read {path}: {error}");
                    self.changes.unreadable += 1;
                    self.db.with(|c| keep_albums(c, &path, self.scan))?;
                }
            }
        }
        Ok(())
    }
}

fn read(path: &Path) -> io::Result<Folder> {
    let mut folder = Folder {
        folders: Vec::new(),
        files: Vec::new(),
        unreadable: 0,
    };
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else {
            eprintln!("skipping {}: its name isn't UTF-8", entry.path().display());
            continue;
        };
        if name.starts_with('.') || IGNORED.contains(&name.as_str()) {
            continue;
        }
        // Doesn't follow symbolic links, which could lead out of the library or around in circles.
        let kind = entry.file_type()?;
        if kind.is_dir() {
            folder.folders.push(name);
        } else if kind.is_file()
            && let Some(is_video) = is_video(&name)
        {
            match entry.metadata() {
                Ok(metadata) => folder.files.push(File {
                    name,
                    is_video,
                    size: metadata.len() as i64,
                    mtime_ms: metadata
                        .modified()?
                        .duration_since(UNIX_EPOCH)
                        .map_or(0, |time| time.as_millis() as i64),
                }),
                Err(error) => {
                    eprintln!("can't read {}: {error}", entry.path().display());
                    folder.unreadable += 1;
                }
            }
        }
    }
    // Ids settle the order of items from the same second, like those of a burst.
    folder.files.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(folder)
}

/// Whether a file is a video or a photo, or `None` if it's neither.
fn is_video(name: &str) -> Option<bool> {
    let extension = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    if PHOTOS.contains(&extension.as_str()) {
        Some(false)
    } else {
        VIDEOS.contains(&extension.as_str()).then_some(true)
    }
}

fn upsert_album(c: &Connection, parent: Option<i64>, path: &str, scan: i64) -> rusqlite::Result<i64> {
    let name = path.rsplit('/').next().unwrap_or_default();
    c.prepare_cached(
        "INSERT INTO albums (parent_id, path, name, scan) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (path) DO UPDATE SET scan = excluded.scan RETURNING id",
    )?
    .query_row(params![parent, path, name, scan], |row| row.get(0))
}

fn update_items(
    c: &Connection,
    album: i64,
    files: Vec<File>,
    remove: bool,
    changes: &mut Changes,
) -> rusqlite::Result<()> {
    let mut known: HashMap<String, (i64, i64, i64)> = c
        .prepare_cached("SELECT name, id, size, mtime_ms FROM items WHERE album_id = ?1")?
        .query_map([album], |row| {
            Ok((row.get(0)?, (row.get(1)?, row.get(2)?, row.get(3)?)))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut insert = c.prepare_cached(
        "INSERT INTO items (album_id, name, is_video, size, mtime_ms, version, taken_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)",
    )?;
    let mut update = c.prepare_cached(
        "UPDATE items SET size = ?2, mtime_ms = ?3, version = version + 1, taken_at = ?4, taken_local = NULL,
             duration_ms = NULL, has_thumb = 0, has_preview = 0, done = 0, error = NULL
         WHERE id = ?1",
    )?;
    for File {
        name,
        is_video,
        size,
        mtime_ms,
    } in files
    {
        match known.remove(&name) {
            None => {
                insert.execute(params![album, name, is_video, size, mtime_ms, mtime_ms / 1000])?;
                changes.added += 1;
            }
            Some((id, old_size, old_mtime)) if (old_size, old_mtime) != (size, mtime_ms) => {
                update.execute([id, size, mtime_ms, mtime_ms / 1000])?;
                changes.changed += 1;
            }
            Some(_) => {}
        }
    }
    if remove {
        let mut delete = c.prepare_cached("DELETE FROM items WHERE id = ?1")?;
        for (id, _, _) in known.into_values() {
            delete.execute([id])?;
            changes.removed += 1;
            changes.removed_ids.push(id);
        }
    }
    Ok(())
}

/// Marks the album at `path` and everything in it as found.
fn keep_albums(c: &Connection, path: &str, scan: i64) -> rusqlite::Result<()> {
    c.execute(
        "UPDATE albums SET scan = ?2 WHERE path = ?1 OR substr(path, 1, length(?1) + 1) = ?1 || '/'",
        params![path, scan],
    )
    .map(drop)
}

/// Removes the albums this scan didn't find, and those with nothing in them. Returns the items
/// that went with them.
fn remove_missing_albums(c: &mut Connection, scan: i64) -> rusqlite::Result<Vec<i64>> {
    let transaction = c.transaction()?;
    let removed = transaction
        .prepare("SELECT items.id FROM items JOIN albums ON albums.id = album_id WHERE scan != ?1")?
        .query_map([scan], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    transaction.execute("DELETE FROM albums WHERE scan != ?1", [scan])?;
    // Removing an empty folder can leave the one it was in empty. The library itself stays.
    while transaction.execute(
        "DELETE FROM albums WHERE parent_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM items WHERE album_id = albums.id)
             AND NOT EXISTS (SELECT 1 FROM albums AS child WHERE child.parent_id = albums.id)",
        [],
    )? > 0
    {}
    transaction.commit()?;
    Ok(removed)
}

/// Where an item's file is.
pub fn path_of(c: &Connection, library: &Path, item: i64) -> rusqlite::Result<Option<PathBuf>> {
    c.prepare_cached(
        "SELECT path, items.name FROM items JOIN albums ON albums.id = album_id WHERE items.id = ?1",
    )?
    .query_row([item], |row| {
        Ok(library
            .join(row.get_ref(0)?.as_str()?)
            .join(row.get_ref(1)?.as_str()?))
    })
    .optional()
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Library {
        dir: tempfile::TempDir,
        db: Db,
    }

    impl Library {
        fn new(files: &[&str]) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let library = Self {
                db: Db::open(&dir.path().join("data")).unwrap(),
                dir,
            };
            fs::create_dir(library.root()).unwrap();
            for file in files {
                library.write(file, "x");
            }
            library
        }

        fn root(&self) -> PathBuf {
            self.dir.path().join("library")
        }

        fn write(&self, path: &str, contents: &str) {
            let path = self.root().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, contents).unwrap();
        }

        /// Scans, and returns how much was added, changed and removed.
        fn scan(&self) -> (usize, usize, usize) {
            let changes = update(&self.db, &self.root()).unwrap();
            assert_eq!(changes.removed, changes.removed_ids.len());
            (changes.added, changes.changed, changes.removed)
        }

        fn strings(&self, sql: &str) -> Vec<String> {
            self.db.with(|c| {
                c.prepare(sql)
                    .unwrap()
                    .query_map([], |row| row.get(0))
                    .unwrap()
                    .flatten()
                    .collect()
            })
        }

        fn albums(&self) -> Vec<String> {
            self.strings("SELECT path FROM albums ORDER BY path")
        }
    }

    #[test]
    fn nests_albums_as_folders_are() {
        let library = Library::new(&[
            "friends/alice/image.png",
            "friends/bob/video.MOV",
            "people/charlie/image.png",
        ]);
        assert_eq!(library.scan(), (3, 0, 0));
        assert_eq!(
            library.albums(),
            [
                "",
                "friends",
                "friends/alice",
                "friends/bob",
                "people",
                "people/charlie"
            ]
        );
        let parents = "SELECT child.name || ' in ' || parent.name FROM albums AS child
                       JOIN albums AS parent ON parent.id = child.parent_id WHERE parent.name != '' ORDER BY 1";
        assert_eq!(
            library.strings(parents),
            ["alice in friends", "bob in friends", "charlie in people"]
        );
        assert_eq!(
            library.strings("SELECT name FROM items WHERE is_video"),
            ["video.MOV"]
        );
    }

    #[test]
    fn follows_changes() {
        let library = Library::new(&["a/1.jpg", "a/2.jpg", "b/c/3.jpg"]);
        library.scan();
        assert_eq!(library.scan(), (0, 0, 0), "nothing changed");

        library.write("a/1.jpg", "longer");
        library.write("d/4.jpg", "x");
        fs::remove_file(library.root().join("a/2.jpg")).unwrap();
        fs::remove_dir_all(library.root().join("b")).unwrap();
        assert_eq!(library.scan(), (1, 1, 2));
        assert_eq!(library.albums(), ["", "a", "d"]);
    }

    #[test]
    fn leaves_out_what_is_not_an_album() {
        let library = Library::new(&[
            "a/1.jpg",
            "a/notes.txt",
            "a/._1.jpg",
            "a/@eaDir/1.jpg/SYNOPHOTO_THUMB_M.jpg",
            "#recycle/2.jpg",
            ".hidden/3.jpg",
            "documents/taxes/2020.pdf",
        ]);
        assert_eq!(library.scan(), (1, 0, 0));
        assert_eq!(library.albums(), ["", "a"]);
    }

    #[test]
    fn keeps_everything_when_the_mount_is_gone() {
        let library = Library::new(&["a/1.jpg"]);
        library.scan();
        fs::remove_dir_all(library.root().join("a")).unwrap();
        assert!(
            update(&library.db, &library.root())
                .unwrap_err()
                .contains("mounted")
        );
        fs::remove_dir(library.root()).unwrap();
        assert!(update(&library.db, &library.root()).is_err());
        assert_eq!(library.albums(), ["", "a"]);
    }

    #[test]
    fn keeps_folders_it_cannot_read() {
        use std::os::unix::fs::PermissionsExt;
        let library = Library::new(&["a/b/1.jpg", "ab/2.jpg", "c/3.jpg"]);
        library.scan();
        let locked = library.root().join("a");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o0)).unwrap();
        let is_root = fs::read_dir(&locked).is_ok();
        let changes = update(&library.db, &library.root()).unwrap();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        if !is_root {
            assert_eq!((changes.removed, changes.unreadable), (0, 1));
            assert_eq!(library.albums(), ["", "a", "a/b", "ab", "c"]);
        }
    }

    #[test]
    fn finds_a_file_again() {
        let library = Library::new(&["1.jpg", "a/b/2.jpg"]);
        library.scan();
        for file in ["1.jpg", "a/b/2.jpg"] {
            let name = file.rsplit('/').next().unwrap();
            let sql = format!("SELECT CAST(id AS TEXT) FROM items WHERE name = '{name}'");
            let id = library.strings(&sql)[0].parse().unwrap();
            let path = library.db.with(|c| path_of(c, &library.root(), id)).unwrap();
            assert_eq!(path, Some(library.root().join(file)));
        }
    }
}
