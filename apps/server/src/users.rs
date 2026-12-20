//! Accounts and their sessions. There's no sign-up: accounts come from the `photos user` command.

use std::io::{BufRead, IsTerminal};

use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};

use crate::db::{Db, now};

/// 2^12 rounds, a few tenths of a second on a NAS. The unit tests don't need to be slow.
const COST: u32 = if cfg!(test) { 4 } else { 12 };
const MIN_PASSWORD_CHARS: usize = 8;
/// bcrypt ignores everything after this, so a longer password would be weaker than it looks.
const MAX_PASSWORD_BYTES: usize = 72;
pub const SESSION_SECONDS: i64 = 30 * 24 * 60 * 60;

/// The `photos user` commands.
pub fn command(db: &Db, args: &[&str]) -> Result<(), String> {
    match args {
        ["add", username] => {
            check_username(username)?;
            if db.with(|c| exists(c, username)).map_err(describe)? {
                return Err(format!("there's already a user called {username}"));
            }
            let password = read_password()?;
            db.with(|c| add(c, username, &password))?;
            println!("added {username}");
        }
        ["passwd", username] => {
            if !db.with(|c| exists(c, username)).map_err(describe)? {
                return Err(format!("there's no user called {username}"));
            }
            let password = read_password()?;
            db.with(|c| set_password(c, username, &password))?;
            println!("changed the password of {username}, who is now signed out everywhere");
        }
        ["remove", username] => {
            let removed = db
                .with(|c| c.execute("DELETE FROM users WHERE username = ?1", [username]))
                .map_err(describe)?;
            if removed == 0 {
                return Err(format!("there's no user called {username}"));
            }
            println!("removed {username}");
        }
        ["list"] => {
            for username in db.with(|c| list(c)).map_err(describe)? {
                println!("{username}");
            }
        }
        _ => return Err("usage: photos user add|passwd|remove <username>, or photos user list".into()),
    }
    Ok(())
}

fn describe(error: rusqlite::Error) -> String {
    error.to_string()
}

/// Asks for a password twice without showing it, or reads one line when input is piped in.
fn read_password() -> Result<String, String> {
    let password = if std::io::stdin().is_terminal() {
        let prompt = |text: &str| rpassword::prompt_password(text).map_err(|error| error.to_string());
        let password = prompt("Password: ")?;
        check_password(&password)?;
        if prompt("Password again: ")? != password {
            return Err("the passwords don't match".into());
        }
        password
    } else {
        let mut line = String::new();
        std::io::stdin()
            .lock()
            .read_line(&mut line)
            .map_err(|error| error.to_string())?;
        line.trim_end_matches(['\r', '\n']).to_owned()
    };
    check_password(&password)?;
    Ok(password)
}

fn check_username(username: &str) -> Result<(), String> {
    if username.is_empty() || username.trim() != username || username.chars().any(char::is_control) {
        return Err("a username can't be empty, or start or end with a space".into());
    }
    Ok(())
}

fn check_password(password: &str) -> Result<(), String> {
    if password.chars().count() < MIN_PASSWORD_CHARS {
        return Err(format!(
            "the password has to be at least {MIN_PASSWORD_CHARS} characters"
        ));
    }
    if password.len() > MAX_PASSWORD_BYTES {
        return Err(format!(
            "the password can't be over {MAX_PASSWORD_BYTES} bytes, bcrypt's limit"
        ));
    }
    Ok(())
}

fn exists(connection: &Connection, username: &str) -> rusqlite::Result<bool> {
    connection.query_row(
        "SELECT EXISTS (SELECT 1 FROM users WHERE username = ?1)",
        [username],
        |row| row.get(0),
    )
}

fn list(connection: &Connection) -> rusqlite::Result<Vec<String>> {
    connection
        .prepare("SELECT username FROM users ORDER BY username")?
        .query_map([], |row| row.get(0))?
        .collect()
}

fn hash(password: &str) -> Result<String, String> {
    check_password(password)?;
    bcrypt::hash(password, COST).map_err(|error| error.to_string())
}

pub fn add(connection: &Connection, username: &str, password: &str) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO users (username, password_hash, created_at) VALUES (?1, ?2, ?3)",
            params![username, hash(password)?, now()],
        )
        .map(drop)
        .map_err(describe)
}

/// Changing a password ends the sessions started with the old one.
fn set_password(connection: &mut Connection, username: &str, password: &str) -> Result<(), String> {
    let hash = hash(password)?;
    let change = |connection: &mut Connection| {
        let transaction = connection.transaction()?;
        transaction.execute(
            "UPDATE users SET password_hash = ?2 WHERE username = ?1",
            [username, &hash],
        )?;
        transaction.execute(
            "DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = ?1)",
            [username],
        )?;
        transaction.commit()
    };
    change(connection).map_err(describe)
}

/// What's needed to check a password, looked up apart from checking it: that takes long enough
/// that the database shouldn't be held for it.
pub fn credentials(connection: &Connection, username: &str) -> rusqlite::Result<Option<(i64, String)>> {
    connection
        .query_row(
            "SELECT id, password_hash FROM users WHERE username = ?1",
            [username],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
}

/// The user's id if the password is theirs. Takes as long when there's no such user, so the time
/// doesn't tell which usernames exist.
pub fn verify(credentials: Option<(i64, String)>, password: &str) -> Option<i64> {
    match credentials {
        Some((id, hash)) => bcrypt::verify(password, &hash).unwrap_or(false).then_some(id),
        None => {
            let _ = bcrypt::hash(password, COST);
            None
        }
    }
}

/// Starts a session and returns its token. Only a hash of it is stored, so a copy of the database
/// doesn't let anyone in. The token is random, so the hash doesn't need to be a slow one.
pub fn start_session(connection: &Connection, user_id: i64) -> rusqlite::Result<String> {
    let token = random_hex::<32>();
    connection.execute("DELETE FROM sessions WHERE expires_at <= ?1", [now()])?;
    connection.execute(
        "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?1, ?2, ?3)",
        params![token_hash(&token), user_id, now() + SESSION_SECONDS],
    )?;
    Ok(token)
}

/// The username a session belongs to, if it hasn't ended.
pub fn session_user(connection: &Connection, token: &str) -> rusqlite::Result<Option<String>> {
    connection
        .prepare_cached(
            "SELECT username FROM sessions JOIN users ON users.id = user_id
             WHERE token_hash = ?1 AND expires_at > ?2",
        )?
        .query_row(params![token_hash(token), now()], |row| row.get(0))
        .optional()
}

pub fn end_session(connection: &Connection, token: &str) -> rusqlite::Result<()> {
    connection
        .execute("DELETE FROM sessions WHERE token_hash = ?1", [token_hash(token)])
        .map(drop)
}

fn token_hash(token: &str) -> String {
    sha256_hex(token)
}

pub fn sha256_hex(text: &str) -> String {
    hex(&Sha256::digest(text.as_bytes()))
}

pub fn random_hex<const BYTES: usize>() -> String {
    let mut bytes = [0; BYTES];
    getrandom::fill(&mut bytes).expect("the system has no random numbers");
    hex(&bytes)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open() -> (tempfile::TempDir, Db) {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::open(dir.path()).unwrap();
        (dir, db)
    }

    #[test]
    fn checks_passwords() {
        let (_dir, db) = open();
        db.with(|c| {
            add(c, "bo", "correct horse").unwrap();
            add(c, "al", "correct horse").unwrap();
            let check =
                |name: &str, password: &str| verify(credentials(c, name).unwrap(), password).is_some();
            assert!(check("bo", "correct horse"));
            assert!(check("BO", "correct horse"), "usernames ignore case");
            assert!(!check("bo", "wrong horse"));
            assert!(!check("nobody", "correct horse"));

            let stored = |name: &str| credentials(c, name).unwrap().unwrap().1;
            assert!(stored("bo").starts_with("$2b$"));
            assert_ne!(stored("bo"), stored("al"), "each password has its own salt");
        });
    }

    #[test]
    fn refuses_passwords_bcrypt_would_cut_short() {
        let (_dir, db) = open();
        db.with(|c| {
            assert!(add(c, "bo", "short").is_err());
            assert!(add(c, "bo", &"x".repeat(73)).is_err());
            assert!(add(c, "bo", &"x".repeat(72)).is_ok());
            assert!(add(c, "Bo", "correct horse").is_err(), "the username is taken");
        });
    }

    #[test]
    fn sessions_end() {
        let (_dir, db) = open();
        db.with(|c| {
            add(c, "bo", "correct horse").unwrap();
            let id = credentials(c, "bo").unwrap().unwrap().0;

            let token = start_session(c, id).unwrap();
            assert_eq!(session_user(c, &token).unwrap().as_deref(), Some("bo"));
            end_session(c, &token).unwrap();
            assert_eq!(session_user(c, &token).unwrap(), None);

            let token = start_session(c, id).unwrap();
            c.execute("UPDATE sessions SET expires_at = ?1", [now()]).unwrap();
            assert_eq!(session_user(c, &token).unwrap(), None, "expired");

            let token = start_session(c, id).unwrap();
            set_password(c, "bo", "another horse").unwrap();
            assert_eq!(session_user(c, &token).unwrap(), None, "the password changed");

            let token = start_session(c, id).unwrap();
            c.execute("DELETE FROM users", []).unwrap();
            assert_eq!(session_user(c, &token).unwrap(), None, "the user is gone");
        });
    }
}
