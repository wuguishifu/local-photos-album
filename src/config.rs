//! Settings, all from environment variables. The defaults are the container's mounts.

use std::net::SocketAddr;
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct Config {
    /// The address the server listens on.
    pub bind: SocketAddr,
    /// Where the photos and videos are. Never written to.
    pub library: PathBuf,
    /// Where the database and the generated thumbnails and previews are kept.
    pub data: PathBuf,
    /// What this instance calls itself, to tell several of them apart.
    pub title: String,
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
    /// How many photos are processed at once. Videos always go one at a time.
    pub jobs: usize,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    /// `lookup` stands in for the environment, so tests don't have to change the process's own.
    fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        // Compose files often pass a variable through empty; that means "not set".
        let get = |name: &str| lookup(name).filter(|value| !value.is_empty());
        let path = |name: &str, default: &str| PathBuf::from(get(name).unwrap_or(default.into()));

        let bind = get("PHOTOS_BIND").unwrap_or("127.0.0.1:8080".into());
        Ok(Self {
            bind: bind
                .parse()
                .map_err(|_| format!("PHOTOS_BIND is \"{bind}\", expected an address like 0.0.0.0:8080"))?,
            library: path("PHOTOS_LIBRARY", "/library"),
            data: path("PHOTOS_DATA", "/data"),
            title: get("PHOTOS_TITLE").unwrap_or("Photos".into()),
            ffmpeg: path("PHOTOS_FFMPEG", "/bin/ffmpeg"),
            ffprobe: path("PHOTOS_FFPROBE", "/bin/ffprobe"),
            jobs: match get("PHOTOS_JOBS") {
                Some(jobs) => jobs
                    .parse()
                    .ok()
                    .filter(|jobs| *jobs > 0)
                    .ok_or(format!("PHOTOS_JOBS is \"{jobs}\", expected a number from 1"))?,
                None => std::thread::available_parallelism().map_or(1, |cores| cores.get().min(4)),
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_to_the_container_mounts() {
        let config = Config::from_lookup(|_| None).unwrap();
        assert_eq!(config.library, PathBuf::from("/library"));
        assert_eq!(config.data, PathBuf::from("/data"));
        assert!(config.bind.ip().is_loopback());
    }

    #[test]
    fn empty_means_unset() {
        let config = Config::from_lookup(|_| Some(String::new())).unwrap();
        assert_eq!(config.data, PathBuf::from("/data"));
    }

    #[test]
    fn rejects_no_jobs() {
        assert!(Config::from_lookup(|name| (name == "PHOTOS_JOBS").then(|| "0".into())).is_err());
    }

    #[test]
    fn rejects_a_bad_address() {
        let error = Config::from_lookup(|name| (name == "PHOTOS_BIND").then(|| "8080".into())).unwrap_err();
        assert!(error.contains("PHOTOS_BIND"), "{error}");
    }
}
