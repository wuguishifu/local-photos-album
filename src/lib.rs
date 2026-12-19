//! A self-hosted album viewer for photos and videos on a filesystem.

pub mod config;
pub mod health;
pub mod server;

/// The released version, which the build gets from the release workflow. Anything else is 0.0.0.
pub const VERSION: &str = match option_env!("PHOTOS_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};
