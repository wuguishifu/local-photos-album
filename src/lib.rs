//! A self-hosted album viewer for photos and videos on a filesystem.

pub mod api;
pub mod auth;
pub mod browse;
pub mod config;
pub mod db;
pub mod health;
pub mod library;
pub mod limit;
pub mod media;
pub mod scan;
pub mod server;
pub mod users;
pub mod website;

/// The released version, which the build gets from the release workflow. Anything else is 0.0.0.
pub const VERSION: &str = match option_env!("PHOTOS_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};
