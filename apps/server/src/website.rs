//! The website, which is part of the binary.

use axum::extract::{Path, State};
use axum::http::header::{
    CACHE_CONTROL, CONTENT_SECURITY_POLICY, CONTENT_TYPE, ETAG, IF_NONE_MATCH, REFERRER_POLICY,
    X_CONTENT_TYPE_OPTIONS,
};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};

use crate::api::{ApiError, AppState};
use crate::users;

macro_rules! asset {
    ($name:literal, $kind:literal) => {
        ($name, $kind, include_str!(concat!("../../web/src/", $name)))
    };
}

const ASSETS: &[(&str, &str, &str)] = &[
    asset!("app.js", "text/javascript"),
    asset!("dom.js", "text/javascript"),
    asset!("hover.js", "text/javascript"),
    asset!("icon.svg", "image/svg+xml"),
    asset!("scan.js", "text/javascript"),
    asset!("style.css", "text/css"),
    asset!("viewer.js", "text/javascript"),
];
/// Only the page's own files, so that nothing that ends up in it can run or send anything away.
const POLICY: &str = "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

pub struct Website {
    page: String,
    /// Browsers ask each time whether they still have the right files, so that a new release is
    /// never mixed with an old one. This is one tag for all of them.
    tag: String,
}

impl Website {
    pub fn new(title: &str) -> Self {
        let title = title
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('"', "&quot;");
        let page = include_str!("../../web/src/index.html").replace("{{title}}", &title);
        let all: String = ASSETS
            .iter()
            .map(|asset| asset.2)
            .chain([page.as_str()])
            .collect();
        Self {
            tag: format!("\"{}\"", &users::sha256_hex(&all)[..16]),
            page,
        }
    }

    fn send(&self, headers: &HeaderMap, kind: &str, body: String) -> Response {
        let known = headers
            .get(IF_NONE_MATCH)
            .is_some_and(|tag| tag == self.tag.as_str());
        let headers = [
            (CONTENT_TYPE, format!("{kind}; charset=utf-8")),
            (ETAG, self.tag.clone()),
            (CACHE_CONTROL, "no-cache".into()),
            (CONTENT_SECURITY_POLICY, POLICY.into()),
            (X_CONTENT_TYPE_OPTIONS, "nosniff".into()),
            (REFERRER_POLICY, "same-origin".into()),
        ];
        if known {
            (StatusCode::NOT_MODIFIED, headers).into_response()
        } else {
            (headers, body).into_response()
        }
    }
}

pub async fn page(State(app): State<AppState>, headers: HeaderMap) -> Response {
    app.website.send(&headers, "text/html", app.website.page.clone())
}

pub async fn asset(
    State(app): State<AppState>,
    Path(name): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let (_, kind, body) = ASSETS
        .iter()
        .find(|asset| asset.0 == name)
        .ok_or_else(ApiError::not_found)?;
    Ok(app.website.send(&headers, kind, (*body).to_owned()))
}

#[cfg(test)]
mod tests {
    use axum::http::Request;
    use http_body_util::BodyExt;

    use super::*;
    use crate::server::tests::Client;

    #[tokio::test]
    async fn serves_every_file_the_page_asks_for() {
        let client = Client::with(|config| config.title = "Bo & <Co>".into());
        let get = async |uri: &str| client.send(Request::builder().uri(uri), "").await;
        let response = get("/albums/1").await;
        assert_eq!(response.status(), StatusCode::OK);
        let tag = response.headers()[ETAG].clone();
        let page =
            String::from_utf8(response.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
        assert!(page.contains("<title>Bo &amp; &lt;Co></title>"), "{page}");

        let mut files: Vec<&str> = page
            .split("\"/assets/")
            .skip(1)
            .map(|rest| rest.split('"').next().unwrap())
            .collect();
        files.extend(
            ASSETS
                .iter()
                .flat_map(|asset| asset.2.split("from \"./").skip(1))
                .map(|rest| rest.split('"').next().unwrap()),
        );
        assert!(files.len() > 5);
        for file in files {
            assert_eq!(
                get(&format!("/assets/{file}")).await.status(),
                StatusCode::OK,
                "{file}"
            );
        }
        assert_eq!(get("/assets/other.js").await.status(), StatusCode::NOT_FOUND);

        let again = Request::builder().uri("/").header(IF_NONE_MATCH, tag);
        assert_eq!(client.send(again, "").await.status(), StatusCode::NOT_MODIFIED);
    }
}
