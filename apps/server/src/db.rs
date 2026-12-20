//! The SQLite database.

use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension};

/// Each entry takes the schema from the version before it to its own. Released entries never
/// change: a new version is a new entry.
const MIGRATIONS: &[&str] = &[
    "
    CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    ) STRICT;

    CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX sessions_by_user ON sessions (user_id);
",
    "
    -- A folder with photos or videos somewhere in it. The library itself is the one without a
    -- parent, and its path is empty. Ids are never reused, so a URL with one can be cached forever.
    CREATE TABLE albums (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        parent_id INTEGER REFERENCES albums (id) ON DELETE CASCADE,
        path TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        -- the last scan that found it
        scan INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX albums_by_parent ON albums (parent_id);

    CREATE TABLE items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        album_id INTEGER NOT NULL REFERENCES albums (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        is_video INTEGER NOT NULL,
        size INTEGER NOT NULL,
        mtime_ms INTEGER NOT NULL,
        -- seconds since 1970: when it was taken, or the file's modification time if it doesn't say
        taken_at INTEGER NOT NULL,
        duration_ms INTEGER,
        has_thumb INTEGER NOT NULL DEFAULT 0,
        has_preview INTEGER NOT NULL DEFAULT 0,
        -- everything that should be generated for it has been
        done INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        UNIQUE (album_id, name)
    ) STRICT;
    CREATE INDEX items_in_order ON items (album_id, taken_at, id, has_thumb, mtime_ms);
    CREATE INDEX items_to_do ON items (id) WHERE done = 0;
",
    "
    -- What the clock said where it was taken, as if that were UTC, if the file knows.
    ALTER TABLE items ADD COLUMN taken_local INTEGER;
",
    "
    -- Goes up whenever the file or what's generated from it changes, so that URLs with it can be
    -- cached for good. It starts at the modification time, which is what those URLs had before.
    ALTER TABLE items ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
    UPDATE items SET version = mtime_ms;
    DROP INDEX items_in_order;
    CREATE INDEX items_in_order ON items (album_id, taken_at, id, has_thumb, version);
",
];

/// A handle to the one connection, which everything takes turns with: a household's requests don't
/// need more, and each connection has its own cache.
#[derive(Clone)]
pub struct Db(Arc<Mutex<Connection>>);

impl Db {
    /// Opens the database in `data`, creating it or bringing its schema up to date.
    pub fn open(data: &Path) -> Result<Self, String> {
        let path = data.join("photos.db");
        std::fs::create_dir_all(data)
            .map_err(|error| error.to_string())
            .and_then(|()| Self::connect(&path).map_err(|error| error.to_string()))
            .map_err(|error| {
                format!(
                    "can't open {}: {error}. Can this user write to the directory?",
                    path.display()
                )
            })?
            .ok_or_else(|| format!("{} is from a newer version of photos", path.display()))
    }

    /// `None` if a newer release has changed the schema to one this doesn't know.
    fn connect(path: &Path) -> rusqlite::Result<Option<Self>> {
        let mut connection = Connection::open(path)?;
        // The account commands write from a process of their own while the server runs.
        connection.busy_timeout(Duration::from_secs(10))?;
        connection.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA cache_size = -1024;",
        )?;
        let known = migrate(&mut connection)?;
        Ok(known.then(|| Self(Arc::new(Mutex::new(connection)))))
    }

    /// Runs `work` with the connection, on this thread.
    pub fn with<T>(&self, work: impl FnOnce(&mut Connection) -> T) -> T {
        // A panic elsewhere rolled its transaction back, so the connection is still good.
        work(&mut self.0.lock().unwrap_or_else(PoisonError::into_inner))
    }

    /// Runs `work` with the connection, off the thread that serves requests.
    pub async fn call<T, F>(&self, work: F) -> rusqlite::Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> rusqlite::Result<T> + Send + 'static,
    {
        let db = self.clone();
        tokio::task::spawn_blocking(move || db.with(work))
            .await
            .expect("database work panicked")
    }
}

/// Brings the schema up to date. False if it's newer than this release.
fn migrate(connection: &mut Connection) -> rusqlite::Result<bool> {
    // Immediate, so that two processes starting at once don't both migrate.
    let transaction = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let version: u32 = transaction.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    for migration in MIGRATIONS.iter().skip(version as usize) {
        transaction.execute_batch(migration)?;
    }
    let latest = MIGRATIONS.len() as u32;
    if version < latest {
        transaction.pragma_update(None, "user_version", latest)?;
    }
    transaction.commit()?;
    Ok(version <= latest)
}

/// The setting `key`, which is `default()` from the first time it's asked for.
pub fn setting(
    connection: &Connection,
    key: &str,
    default: impl FnOnce() -> String,
) -> rusqlite::Result<String> {
    let read = || {
        connection
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .optional()
    };
    if let Some(value) = read()? {
        return Ok(value);
    }
    connection.execute(
        "INSERT OR IGNORE INTO settings (key, value) VALUES (?1, ?2)",
        [key, &default()],
    )?;
    read()?.ok_or(rusqlite::Error::QueryReturnedNoRows)
}

/// Seconds since 1970.
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_secs() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reopens_what_it_created() {
        let dir = tempfile::tempdir().unwrap();
        let first = Db::open(dir.path())
            .unwrap()
            .with(|c| setting(c, "id", || "one".into()))
            .unwrap();
        let second = Db::open(dir.path())
            .unwrap()
            .with(|c| setting(c, "id", || "two".into()))
            .unwrap();
        assert_eq!((first.as_str(), second.as_str()), ("one", "one"));
    }

    #[test]
    fn refuses_a_newer_schema() {
        let dir = tempfile::tempdir().unwrap();
        Db::open(dir.path())
            .unwrap()
            .with(|c| c.pragma_update(None, "user_version", 999))
            .unwrap();
        assert!(Db::open(dir.path()).err().unwrap().contains("newer version"));
    }
}
