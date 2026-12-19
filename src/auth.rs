//! Signing in and out, and keeping everyone else out.

use axum::extract::{Request, State};
use axum::http::header::{COOKIE, SET_COOKIE};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};

use crate::api::{ApiError, App, AppState};
use crate::users::{self, SESSION_SECONDS};

#[derive(Deserialize)]
pub struct Login {
    username: String,
    password: String,
}

#[derive(Serialize)]
pub struct Session {
    username: String,
    title: String,
}

/// The signed-in user, for handlers behind [`require_user`].
#[derive(Clone)]
pub struct User(pub String);

pub async fn login(
    State(app): State<AppState>,
    headers: HeaderMap,
    Json(Login { username, password }): Json<Login>,
) -> Result<Response, ApiError> {
    let credentials = app.db.call(move |c| users::credentials(c, &username)).await?;
    let user_id = {
        let _turn = app.password_checks.acquire().await.expect("never closed");
        tokio::task::spawn_blocking(move || users::verify(credentials, &password))
            .await
            .expect("password check panicked")
    };
    let Some(user_id) = user_id else {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "Wrong username or password",
        ));
    };
    let token = app.db.call(move |c| users::start_session(c, user_id)).await?;
    let cookie = cookie(&app, &headers, &token, SESSION_SECONDS);
    Ok((StatusCode::NO_CONTENT, [(SET_COOKIE, cookie)]).into_response())
}

pub async fn logout(State(app): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    if let Some(token) = token(&app, &headers).map(str::to_owned) {
        app.db.call(move |c| users::end_session(c, &token)).await?;
    }
    let cookie = cookie(&app, &headers, "", 0);
    Ok((StatusCode::NO_CONTENT, [(SET_COOKIE, cookie)]).into_response())
}

pub async fn session(
    State(app): State<AppState>,
    Extension(User(username)): Extension<User>,
) -> Json<Session> {
    Json(Session {
        username,
        title: app.config.title.clone(),
    })
}

/// Lets a request through only with a session.
pub async fn require_user(
    State(app): State<AppState>,
    mut request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let user = match token(&app, request.headers()).map(str::to_owned) {
        Some(token) => app.db.call(move |c| users::session_user(c, &token)).await?,
        None => None,
    };
    let user = user.ok_or(ApiError::new(StatusCode::UNAUTHORIZED, "not signed in"))?;
    request.extensions_mut().insert(User(user));
    Ok(next.run(request).await)
}

/// Other sites, and other services on the same host, can make a browser send a POST with the
/// session's cookie, but not with a header of their choosing. The page always sends this one.
pub async fn require_own_page(request: Request, next: Next) -> Result<Response, ApiError> {
    let safe = matches!(*request.method(), Method::GET | Method::HEAD);
    if !safe && !request.headers().contains_key("x-photos") {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "missing X-Photos header"));
    }
    Ok(next.run(request).await)
}

fn token<'a>(app: &App, headers: &'a HeaderMap) -> Option<&'a str> {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find_map(|(name, value)| (name == app.cookie).then_some(value))
}

fn cookie(app: &App, headers: &HeaderMap, token: &str, max_age: i64) -> String {
    // Plain HTTP is normal on a home network, where a browser would drop a Secure cookie.
    let https = headers
        .get("x-forwarded-proto")
        .is_some_and(|proto| proto == "https");
    let secure = if https { "; Secure" } else { "" };
    format!(
        "{}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}",
        app.cookie
    )
}
