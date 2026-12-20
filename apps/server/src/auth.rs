//! Signing in and out, and keeping everyone else out.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Instant;

use axum::extract::{ConnectInfo, Request, State};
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
}

/// The signed-in user, for handlers behind [`require_user`].
#[derive(Clone)]
pub struct User(pub String);

pub async fn login(
    State(app): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(Login { username, password }): Json<Login>,
) -> Result<Response, ApiError> {
    let address = client_address(&headers, peer.map(|Extension(ConnectInfo(peer))| peer.ip()));
    // A task of its own, because this function is dropped when the client hangs up. The password
    // check can't be stopped halfway, so it has to keep its turn and its place until it's done.
    let token = tokio::spawn(sign_in(app.clone(), address, username, password))
        .await
        .expect("signing in panicked")?;
    let cookie = cookie(&app, &headers, &token, SESSION_SECONDS);
    Ok((StatusCode::NO_CONTENT, [(SET_COOKIE, cookie)]).into_response())
}

/// Checks a password and starts a session, whose token it returns.
async fn sign_in(
    app: AppState,
    address: IpAddr,
    username: String,
    password: String,
) -> Result<String, ApiError> {
    let too_many = |message: String| ApiError(StatusCode::TOO_MANY_REQUESTS, message);
    let _place = app
        .password_queue
        .try_acquire()
        .map_err(|_| too_many("Too many people are signing in. Try again in a moment.".into()))?;
    let last = app
        .limiter
        .attempt(address, &username, Instant::now())
        .map_err(|wait| {
            let minutes = wait.as_secs().div_ceil(60);
            let s = if minutes == 1 { "" } else { "s" };
            too_many(format!(
                "Too many failed sign-ins. Try again in {minutes} minute{s}."
            ))
        })?;

    let name = username.clone();
    let credentials = app.db.call(move |c| users::credentials(c, &name)).await?;
    let known = credentials.is_some();
    let user_id = {
        let _turn = app.password_checks.acquire().await.expect("never closed");
        tokio::task::spawn_blocking(move || users::verify(credentials, &password))
            .await
            .expect("password check panicked")
    };
    let Some(user_id) = user_id else {
        // Not what was typed if there's no such user: it may well be a password.
        let who = if known {
            format!("{username:?}")
        } else {
            "an unknown user".into()
        };
        eprintln!("sign-in failed for {who} from {address}");
        if last {
            eprintln!(
                "too many failed sign-ins for {who} from {address}: refusing more for up to 15 minutes"
            );
        }
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "Wrong username or password",
        ));
    };
    app.limiter.succeeded(address, &username);
    Ok(app.db.call(move |c| users::start_session(c, user_id)).await?)
}

/// Who's asking: what the nearest proxy says, which is the last address in the header, or whoever
/// connected if there's no proxy. Without one, the header can be made up.
fn client_address(headers: &HeaderMap, peer: Option<IpAddr>) -> IpAddr {
    let forwarded = headers.get_all("x-forwarded-for").iter().next_back();
    forwarded
        .and_then(|value| value.to_str().ok()?.rsplit(',').next()?.trim().parse().ok())
        .or(peer)
        .unwrap_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED))
}

pub async fn logout(State(app): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    if let Some(token) = token(&app, &headers).map(str::to_owned) {
        app.db.call(move |c| users::end_session(c, &token)).await?;
    }
    let cookie = cookie(&app, &headers, "", 0);
    Ok((StatusCode::NO_CONTENT, [(SET_COOKIE, cookie)]).into_response())
}

pub async fn session(Extension(User(username)): Extension<User>) -> Json<Session> {
    Json(Session { username })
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
