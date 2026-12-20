//! The HTTP server.

use std::net::SocketAddr;
use std::time::Duration;

use axum::routing::{get, post};
use axum::{Router, middleware};
use tokio::net::TcpListener;
use tokio::signal::unix::{SignalKind, signal};

use crate::api::{App, AppState};
use crate::auth;
use crate::browse;
use crate::config::Config;
use crate::scan;
use crate::website;

/// How long open requests (a video being watched, say) get to finish after a stop signal. Docker
/// kills a container 10 seconds after asking it to stop.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(3);

pub fn router(app: AppState) -> Router {
    // Everything here needs a session. What doesn't is listed below it.
    let private = Router::new()
        .route("/api/session", get(auth::session))
        .route("/api/albums", get(browse::top))
        .route("/api/albums/{id}", get(browse::album))
        .route("/api/albums/{id}/items", get(browse::items))
        .route("/media/{id}/{kind}", get(browse::media))
        .route("/api/scan", get(scan::status).post(scan::start))
        .route_layer(middleware::from_fn_with_state(app.clone(), auth::require_user));
    Router::new()
        .merge(private)
        .route("/api/login", post(auth::login))
        .route("/api/logout", post(auth::logout))
        // The page itself isn't secret: what it shows comes from the API.
        .route("/", get(website::page))
        .route("/albums/{id}", get(website::page))
        .route("/assets/{name}", get(website::asset))
        .route("/healthz", get(|| async { "ok" }))
        .layer(middleware::from_fn(auth::require_own_page))
        .with_state(app)
}

/// Serves until SIGTERM or SIGINT.
pub async fn serve(config: Config) -> Result<(), String> {
    let app = App::new(config.clone())?;
    let listener = TcpListener::bind(config.bind)
        .await
        .map_err(|error| format!("can't listen on {}: {error}", config.bind))?;
    let mut terminate = signal(SignalKind::terminate()).map_err(|error| error.to_string())?;
    let mut interrupt = signal(SignalKind::interrupt()).map_err(|error| error.to_string())?;
    eprintln!("photos {} listening on {}", crate::VERSION, config.bind);

    tokio::spawn(scan::resume(app.clone()));
    let service = router(app).into_make_service_with_connect_info::<SocketAddr>();
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let server = axum::serve(listener, service).with_graceful_shutdown(async {
        let _ = stopped.await;
    });
    let mut server = std::pin::pin!(server.into_future());

    tokio::select! {
        result = &mut server => return result.map_err(|error| error.to_string()),
        _ = terminate.recv() => {}
        _ = interrupt.recv() => {}
    }
    eprintln!("stopping");
    let _ = stop.send(());
    let _ = tokio::time::timeout(SHUTDOWN_GRACE, server).await;
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use axum::body::Body;
    use axum::http::header::{COOKIE, SET_COOKIE};
    use axum::http::{Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use super::*;
    use crate::users;

    /// Where a tool is, going by PATH.
    fn tool(name: &str) -> std::path::PathBuf {
        let path = std::env::var_os("PATH").unwrap_or_default();
        std::env::split_paths(&path)
            .map(|dir| dir.join(name))
            .find(|path| path.exists())
            .unwrap_or(name.into())
    }

    /// An app with one user, and the cookie of a session of theirs.
    pub struct Client {
        pub app: AppState,
        pub cookie: String,
        _dir: tempfile::TempDir,
    }

    impl Client {
        pub fn new() -> Self {
            Self::with(|_| {})
        }

        pub fn with(change: impl FnOnce(&mut Config)) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let mut config = Config {
                bind: "127.0.0.1:0".parse().unwrap(),
                library: dir.path().join("library"),
                data: dir.path().join("data"),
                title: "Test".into(),
                ffmpeg: tool("ffmpeg"),
                ffprobe: tool("ffprobe"),
                jobs: 2,
            };
            change(&mut config);
            let app = App::new(config).unwrap();
            let token = app.db.with(|c| {
                users::add(c, "bo", "correct horse").unwrap();
                users::start_session(c, 1).unwrap()
            });
            Self {
                cookie: format!("{}={token}", app.cookie),
                app,
                _dir: dir,
            }
        }

        pub async fn send(
            &self,
            request: axum::http::request::Builder,
            body: &str,
        ) -> axum::response::Response {
            let request = request
                .header("content-type", "application/json")
                .body(Body::from(body.to_owned()))
                .unwrap();
            router(self.app.clone()).oneshot(request).await.unwrap()
        }

        /// A request from the signed-in user. The body is null if it isn't JSON.
        pub async fn call(&self, method: Method, uri: &str) -> (StatusCode, serde_json::Value) {
            let request = Request::builder().method(method).uri(uri);
            let response = self
                .send(request.header(COOKIE, &self.cookie).header("x-photos", "1"), "")
                .await;
            let status = response.status();
            let body = response.into_body().collect().await.unwrap().to_bytes();
            (status, serde_json::from_slice(&body).unwrap_or_default())
        }
    }

    fn login(password: &str) -> (axum::http::request::Builder, String) {
        let body = serde_json::json!({ "username": "bo", "password": password }).to_string();
        (
            Request::builder()
                .method("POST")
                .uri("/api/login")
                .header("x-photos", "1"),
            body,
        )
    }

    #[tokio::test]
    async fn signs_in_and_out() {
        let mut client = Client::new();
        let (request, body) = login("wrong horse");
        assert_eq!(
            client.send(request, &body).await.status(),
            StatusCode::UNAUTHORIZED
        );

        let (request, body) = login("correct horse");
        let response = client.send(request, &body).await;
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let cookie = response.headers()[SET_COOKIE].to_str().unwrap().to_owned();
        assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Lax") && !cookie.contains("Secure"));

        client.cookie = cookie.split(';').next().unwrap().to_owned();
        let (status, session) = client.call(Method::GET, "/api/session").await;
        assert_eq!((status, &session["username"]), (StatusCode::OK, &"bo".into()));
        client.call(Method::POST, "/api/logout").await;
        assert_eq!(
            client.call(Method::GET, "/api/session").await.0,
            StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn keeps_strangers_out() {
        let client = Client::new();
        let get = || Request::builder().uri("/api/session");
        assert_eq!(client.send(get(), "").await.status(), StatusCode::UNAUTHORIZED);
        let forged = get().header(COOKIE, format!("{}=nonsense", client.app.cookie));
        assert_eq!(client.send(forged, "").await.status(), StatusCode::UNAUTHORIZED);
        let health = Request::builder().uri("/healthz").body(Body::empty()).unwrap();
        assert_eq!(
            router(client.app.clone()).oneshot(health).await.unwrap().status(),
            StatusCode::OK
        );
    }

    #[tokio::test]
    async fn refuses_posts_from_other_pages() {
        let client = Client::new();
        let request = Request::builder()
            .method("POST")
            .uri("/api/logout")
            .header(COOKIE, &client.cookie);
        assert_eq!(client.send(request, "").await.status(), StatusCode::FORBIDDEN);
        assert_eq!(client.call(Method::GET, "/api/session").await.0, StatusCode::OK);
    }

    #[tokio::test]
    async fn marks_the_cookie_secure_behind_https() {
        let client = Client::new();
        let (request, body) = login("correct horse");
        let response = client
            .send(request.header("x-forwarded-proto", "https"), &body)
            .await;
        assert!(
            response.headers()[SET_COOKIE]
                .to_str()
                .unwrap()
                .contains("; Secure")
        );
    }

    #[tokio::test]
    async fn limits_failed_sign_ins() {
        let client = Client::new();
        let attempt = async |password: &str, forwarded: &str| {
            let (request, body) = login(password);
            client
                .send(request.header("x-forwarded-for", forwarded), &body)
                .await
                .status()
        };
        for _ in 0..10 {
            assert_eq!(attempt("wrong horse", "10.0.0.1").await, StatusCode::UNAUTHORIZED);
        }
        assert_eq!(
            attempt("correct horse", "10.0.0.1").await,
            StatusCode::TOO_MANY_REQUESTS
        );
        // Only the address the proxy added counts, not what the client claimed before it.
        assert_eq!(
            attempt("correct horse", "1.2.3.4, 10.0.0.1").await,
            StatusCode::TOO_MANY_REQUESTS
        );
        assert_eq!(attempt("correct horse", "10.0.0.2").await, StatusCode::NO_CONTENT);
        assert_eq!(
            client.call(Method::GET, "/api/session").await.0,
            StatusCode::OK,
            "sessions go on"
        );
    }

    #[tokio::test]
    async fn finishes_sign_ins_of_clients_that_hang_up() {
        let client = Client::new();
        let places = client.app.password_queue.available_permits();
        let turn = client.app.password_checks.acquire().await.unwrap();
        let (request, body) = login("wrong horse");
        let hung_up = tokio::time::timeout(Duration::from_millis(50), client.send(request, &body)).await;
        assert!(hung_up.is_err());
        assert_eq!(
            client.app.password_queue.available_permits(),
            places - 1,
            "it's still in the queue"
        );
        drop(turn);
        let all = client.app.password_queue.acquire_many(places as u32);
        let finished = tokio::time::timeout(Duration::from_secs(10), all).await;
        assert!(finished.is_ok(), "it gives its place back");
    }
}
