//! What handlers share: the state they're given and the errors they return.

use std::sync::Arc;

use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use tokio::sync::Semaphore;

use crate::config::Config;
use crate::db::{self, Db};
use crate::limit::Limiter;
use crate::media::{Generated, Tools};
use crate::scan::Scanner;
use crate::users;
use crate::website::Website;

pub type AppState = Arc<App>;

pub struct App {
    pub config: Config,
    pub db: Db,
    /// Browsers send a host's cookies to every port on it, so instances on one NAS would overwrite
    /// each other's if the name didn't tell them apart.
    pub cookie: String,
    /// Password checks run one at a time, so guessing can't take up the whole CPU.
    pub password_checks: Semaphore,
    /// How many can be running or waiting. More than this are turned away, so that a flood of them
    /// can't make everyone else wait for minutes.
    pub password_queue: Semaphore,
    pub limiter: Limiter,
    pub tools: Tools,
    pub scanner: Scanner,
    pub website: Website,
}

impl App {
    pub fn new(config: Config) -> Result<AppState, String> {
        let db = Db::open(&config.data)?;
        let instance = db
            .with(|c| db::setting(c, "instance_id", users::random_hex::<4>))
            .map_err(|error| error.to_string())?;
        let tools = Tools {
            ffmpeg: config.ffmpeg.clone(),
            ffprobe: config.ffprobe.clone(),
            generated: Generated::new(&config.data),
        };
        let website = Website::new(&config.title);
        Ok(Arc::new(Self {
            config,
            db,
            cookie: format!("photos_{instance}"),
            password_checks: Semaphore::new(1),
            password_queue: Semaphore::new(10),
            limiter: Limiter::default(),
            tools,
            scanner: Scanner::default(),
            website,
        }))
    }
}

#[derive(Debug)]
pub struct ApiError(pub StatusCode, pub String);

impl ApiError {
    pub fn new(status: StatusCode, message: &str) -> Self {
        Self(status, message.to_owned())
    }

    pub fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "not found")
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(error: rusqlite::Error) -> Self {
        eprintln!("database error: {error}");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "database error")
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(serde_json::json!({ "error": self.1 }))).into_response()
    }
}
