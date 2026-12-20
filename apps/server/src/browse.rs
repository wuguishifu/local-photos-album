//! Albums, what's in them, and the files themselves.

use axum::Json;
use axum::extract::{Path, Query, Request, State};
use axum::http::header::{CACHE_CONTROL, X_CONTENT_TYPE_OPTIONS};
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tower_http::services::ServeFile;

use crate::api::{ApiError, AppState};
use crate::library;

/// How many pictures an album's preview goes through.
const PREVIEWS: i64 = 10;
const MAX_PAGE: u32 = 500;

#[derive(Serialize)]
pub struct Album {
    id: i64,
    name: String,
    /// The albums it's in, from the top down. Leaves out the library itself.
    trail: Vec<Link>,
    albums: Vec<AlbumCard>,
    /// How many items are in it, not counting those in the albums in it.
    items: i64,
}

#[derive(Serialize)]
pub struct Link {
    id: i64,
    name: String,
}

#[derive(Serialize)]
pub struct AlbumCard {
    id: i64,
    name: String,
    /// How many items are in it and the albums in it.
    items: i64,
    /// How many albums are directly in it.
    albums: i64,
    /// Pictures from all over it, the first of which is its cover.
    previews: Vec<Picture>,
}

#[derive(Serialize)]
pub struct Picture {
    id: i64,
    /// Changes when the file or what's generated from it does. In a URL, it lets the browser keep
    /// what it got for good.
    version: i64,
}

#[derive(Serialize)]
pub struct Item {
    id: i64,
    version: i64,
    name: String,
    video: bool,
    taken_at: i64,
    taken_local: Option<i64>,
    duration_ms: Option<i64>,
    thumb: bool,
    preview: bool,
}

#[derive(Serialize)]
pub struct Page {
    items: Vec<Item>,
    /// What to pass as `after` for the next page. `None` on the last one.
    next: Option<String>,
}

/// `GET /api/albums`: the library itself, whose albums are the top level ones.
pub async fn top(State(app): State<AppState>) -> Result<Json<Album>, ApiError> {
    let album = app
        .db
        .call(|c| {
            let id = c
                .query_row("SELECT id FROM albums WHERE parent_id IS NULL", [], |row| {
                    row.get(0)
                })
                .optional()?;
            id.map_or(Ok(None), |id| load(c, id))
        })
        .await?;
    // Before the first scan there's nothing, not even the library.
    let empty = || Album {
        id: 0,
        name: String::new(),
        trail: vec![],
        albums: vec![],
        items: 0,
    };
    Ok(Json(album.unwrap_or_else(empty)))
}

/// `GET /api/albums/{id}`
pub async fn album(State(app): State<AppState>, Path(id): Path<i64>) -> Result<Json<Album>, ApiError> {
    app.db
        .call(move |c| load(c, id))
        .await?
        .map(Json)
        .ok_or_else(ApiError::not_found)
}

fn load(c: &mut Connection, id: i64) -> rusqlite::Result<Option<Album>> {
    // One transaction, so a scan can't change things halfway.
    let c = c.transaction()?;
    let name = c
        .query_row("SELECT name FROM albums WHERE id = ?1", [id], |row| row.get(0))
        .optional()?;
    let Some(name) = name else { return Ok(None) };
    let trail = c
        .prepare_cached(
            "WITH RECURSIVE up (id, parent_id, name, depth) AS (
                 SELECT id, parent_id, name, 0 FROM albums WHERE id = ?1
                 UNION ALL
                 SELECT albums.id, albums.parent_id, albums.name, depth + 1
                 FROM albums JOIN up ON albums.id = up.parent_id
             )
             SELECT id, name FROM up WHERE depth > 0 AND parent_id IS NOT NULL ORDER BY depth DESC",
        )?
        .query_map([id], |row| {
            Ok(Link {
                id: row.get(0)?,
                name: row.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let albums = c
        .prepare_cached(
            "SELECT id, name FROM albums WHERE parent_id = ?1 ORDER BY name COLLATE NOCASE, name",
        )?
        .query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .map(|row| row.and_then(|(id, name)| card(&c, id, name)))
        .collect::<rusqlite::Result<_>>()?;
    let items = c
        .prepare_cached("SELECT count(*) FROM items WHERE album_id = ?1")?
        .query_row([id], |row| row.get(0))?;
    Ok(Some(Album {
        id,
        name,
        trail,
        albums,
        items,
    }))
}

fn card(c: &Connection, id: i64, name: String) -> rusqlite::Result<AlbumCard> {
    // The album and all those in it, at any depth, with how many items and pictures each has.
    let folders: Vec<(i64, i64, i64, bool)> = c
        .prepare_cached(
            "WITH RECURSIVE down (id) AS (
                 SELECT ?1 UNION ALL SELECT albums.id FROM albums JOIN down ON albums.parent_id = down.id
             )
             SELECT albums.id, count(items.id), ifnull(sum(items.has_thumb), 0), albums.parent_id = ?1
             FROM down JOIN albums ON albums.id = down.id LEFT JOIN items ON items.album_id = albums.id
             GROUP BY albums.id ORDER BY albums.path",
        )?
        .query_map([id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?
        .collect::<rusqlite::Result<_>>()?;

    // Evenly spread over all the pictures, as if the albums were laid end to end.
    let pictures: i64 = folders.iter().map(|folder| folder.2).sum();
    let count = pictures.min(PREVIEWS);
    let mut wanted = (0..count).map(|i| i * pictures / count).peekable();
    let mut nth = c.prepare_cached(
        "SELECT id, version FROM items WHERE album_id = ?1 AND has_thumb
         ORDER BY taken_at, id LIMIT 1 OFFSET ?2",
    )?;
    let mut previews = Vec::new();
    let mut start = 0;
    for (folder, _, pictures, _) in &folders {
        while let Some(i) = wanted.next_if(|i| *i < start + pictures) {
            let picture = |row: &rusqlite::Row| {
                Ok(Picture {
                    id: row.get(0)?,
                    version: row.get(1)?,
                })
            };
            previews.push(nth.query_row([*folder, i - start], picture)?);
        }
        start += pictures;
    }
    Ok(AlbumCard {
        id,
        name,
        items: folders.iter().map(|folder| folder.1).sum(),
        albums: folders.iter().filter(|folder| folder.3).count() as i64,
        previews,
    })
}

#[derive(Deserialize)]
pub struct PageQuery {
    after: Option<String>,
    limit: Option<u32>,
}

/// `GET /api/albums/{id}/items`: the items directly in an album, oldest first, a page at a time.
pub async fn items(
    State(app): State<AppState>,
    Path(id): Path<i64>,
    Query(PageQuery { after, limit }): Query<PageQuery>,
) -> Result<Json<Page>, ApiError> {
    let after = match &after {
        None => (i64::MIN, 0),
        Some(after) => after
            .split_once('_')
            .and_then(|(taken_at, id)| Some((taken_at.parse().ok()?, id.parse().ok()?)))
            .ok_or(ApiError::new(StatusCode::BAD_REQUEST, "bad value for after"))?,
    };
    let limit = limit.unwrap_or(100).clamp(1, MAX_PAGE);
    // One more than asked for, to know whether there's a next page.
    let items = app.db.call(move |c| load_items(c, id, after, limit + 1)).await?;
    let mut items = items.ok_or_else(ApiError::not_found)?;
    let more = items.len() > limit as usize;
    items.truncate(limit as usize);
    let next = items
        .last()
        .filter(|_| more)
        .map(|last| format!("{}_{}", last.taken_at, last.id));
    Ok(Json(Page { items, next }))
}

/// `None` if there's no such album.
fn load_items(
    c: &Connection,
    album: i64,
    after: (i64, i64),
    limit: u32,
) -> rusqlite::Result<Option<Vec<Item>>> {
    if !c
        .prepare_cached("SELECT 1 FROM albums WHERE id = ?1")?
        .exists([album])?
    {
        return Ok(None);
    }
    c.prepare_cached(
        "SELECT id, version, name, is_video, taken_at, duration_ms, has_thumb, has_preview, taken_local
         FROM items
         WHERE album_id = ?1 AND (taken_at, id) > (?2, ?3) ORDER BY taken_at, id LIMIT ?4",
    )?
    .query_map(params![album, after.0, after.1, limit], |row| {
        Ok(Item {
            id: row.get(0)?,
            version: row.get(1)?,
            name: row.get(2)?,
            video: row.get(3)?,
            taken_at: row.get(4)?,
            duration_ms: row.get(5)?,
            thumb: row.get(6)?,
            preview: row.get(7)?,
            taken_local: row.get(8)?,
        })
    })?
    .collect::<rusqlite::Result<_>>()
    .map(Some)
}

#[derive(Deserialize)]
pub struct MediaQuery {
    v: Option<String>,
}

/// `GET /media/{id}/{kind}`: an item's `thumb`, `preview` or `original`, or `display`, which is
/// the original unless browsers can't show that.
pub async fn media(
    State(app): State<AppState>,
    Path((id, kind)): Path<(i64, String)>,
    Query(MediaQuery { v }): Query<MediaQuery>,
    request: Request,
) -> Result<Response, ApiError> {
    let generated = &app.tools.generated;
    let file = match kind.as_str() {
        "thumb" => Some(generated.thumb(id)),
        "preview" => Some(generated.preview(id)),
        "display" => Some(generated.display(id)).filter(|path| path.exists()),
        "original" => None,
        _ => return Err(ApiError::not_found()),
    };
    // A HEIC that hasn't been processed yet is sent as it is, which mustn't be remembered.
    let lasting = v.is_some() && (file.is_some() || kind == "original");
    let path = match file {
        Some(path) => path,
        None => {
            let library = app.config.library.clone();
            app.db
                .call(move |c| library::path_of(c, &library, id))
                .await?
                .ok_or_else(ApiError::not_found)?
        }
    };

    let mut response = match ServeFile::new(path).try_call(request).await {
        Ok(response) if response.status() == StatusCode::NOT_FOUND => return Err(ApiError::not_found()),
        Ok(response) => response,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Err(ApiError::not_found()),
        Err(error) => {
            eprintln!("can't serve item {id}: {error}");
            return Err(ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "can't read the file",
            ));
        }
    };
    let cache = if lasting {
        "private, max-age=31536000, immutable"
    } else {
        "private, no-cache"
    };
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static(cache));
    response
        .headers_mut()
        .insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    Ok(response.into_response())
}

#[cfg(test)]
mod tests {
    use axum::http::Method;
    use axum::http::header::{CONTENT_RANGE, CONTENT_TYPE, COOKIE, RANGE};
    use serde_json::{Value, json};

    use super::*;
    use crate::scan::tests::{library, scan};
    use crate::server::tests::Client;

    /// A library that's been scanned, as far as the database knows.
    fn scanned(files: &[&str]) -> Client {
        let client = Client::new();
        for file in files {
            let path = client.app.config.library.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "x").unwrap();
        }
        crate::library::update(&client.app.db, &client.app.config.library).unwrap();
        client
            .app
            .db
            .with(|c| c.execute("UPDATE items SET has_thumb = 1, taken_at = id / 2", []))
            .unwrap();
        client
    }

    async fn get(client: &Client, uri: &str) -> Value {
        let (status, body) = client.call(Method::GET, uri).await;
        assert_eq!(status, StatusCode::OK, "{uri}");
        body
    }

    fn names(list: &Value) -> Vec<&str> {
        list.as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["name"].as_str().unwrap())
            .collect()
    }

    #[tokio::test]
    async fn opens_albums_in_albums() {
        let client = scanned(&[
            "friends/alice/image.png",
            "friends/bob/video.mov",
            "people/charlie/image.png",
        ]);
        let top = get(&client, "/api/albums").await;
        assert_eq!(names(&top["albums"]), ["friends", "people"]);
        let card = &top["albums"][0];
        assert_eq!((&card["items"], &card["albums"]), (&json!(2), &json!(2)));
        assert_eq!(
            card["previews"].as_array().unwrap().len(),
            2,
            "a parent shows what's in its albums"
        );

        let friends = get(&client, &format!("/api/albums/{}", card["id"])).await;
        assert_eq!(names(&friends["albums"]), ["alice", "bob"]);
        assert_eq!((&friends["items"], &friends["trail"]), (&json!(0), &json!([])));

        let alice = get(&client, &format!("/api/albums/{}", friends["albums"][0]["id"])).await;
        assert_eq!(names(&alice["trail"]), ["friends"]);
        assert_eq!((&alice["items"], &alice["albums"]), (&json!(1), &json!([])));
    }

    #[tokio::test]
    async fn has_nothing_before_the_first_scan() {
        let client = Client::new();
        assert_eq!(get(&client, "/api/albums").await["albums"], json!([]));
        assert_eq!(
            client.call(Method::GET, "/api/albums/1").await.0,
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn spreads_previews_over_an_album() {
        let files: Vec<String> = (0..40)
            .map(|i| format!("a/{}/{i:02}.jpg", if i < 20 { "x" } else { "y" }))
            .collect();
        let client = scanned(&files.iter().map(String::as_str).collect::<Vec<_>>());
        let top = get(&client, "/api/albums").await;
        let previews = top["albums"][0]["previews"].as_array().unwrap();
        let ids: std::collections::HashSet<i64> =
            previews.iter().map(|p| p["id"].as_i64().unwrap()).collect();
        assert_eq!(ids.len(), 10);
        let in_x = client.app.db.with(|c| {
            let count = "SELECT count(*) FROM items JOIN albums ON albums.id = album_id WHERE items.id = ?1 AND path = 'a/x'";
            ids.iter().filter(|id| c.query_row(count, [id], |row| row.get::<_, bool>(0)).unwrap()).count()
        });
        assert_eq!(in_x, 5);
    }

    #[tokio::test]
    async fn pages_through_every_item_once() {
        // Dates come in pairs here, so pages also end between two items with the same one.
        let files: Vec<String> = (0..25).map(|i| format!("{i:02}.jpg")).collect();
        let client = scanned(&files.iter().map(String::as_str).collect::<Vec<_>>());
        let id = get(&client, "/api/albums").await["id"].clone();
        let (mut seen, mut after) = (Vec::new(), String::new());
        loop {
            let page = get(&client, &format!("/api/albums/{id}/items?limit=4{after}")).await;
            seen.extend(
                page["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|item| item["id"].as_i64().unwrap()),
            );
            match page["next"].as_str() {
                Some(next) => after = format!("&after={next}"),
                None => break,
            }
        }
        let mut unique = seen.clone();
        unique.sort();
        unique.dedup();
        assert_eq!((seen.len(), unique.len()), (25, 25));
        let full = get(&client, &format!("/api/albums/{id}/items?limit=25")).await;
        assert_eq!(
            (full["items"].as_array().unwrap().len(), &full["next"]),
            (25, &Value::Null)
        );
        assert_eq!(
            client.call(Method::GET, "/api/albums/999/items").await.0,
            StatusCode::NOT_FOUND
        );
        let bad = format!("/api/albums/{id}/items?after=x");
        assert_eq!(client.call(Method::GET, &bad).await.0, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn serves_files() {
        let Some(client) = library() else { return };
        scan(&client).await;
        let id = |name: &str| {
            let sql = "SELECT id FROM items WHERE name = ?1";
            client
                .app
                .db
                .with(|c| c.query_row(sql, [name], |row| row.get::<_, i64>(0)))
                .unwrap()
        };
        let fetch = async |uri: String, range: Option<&str>| {
            let mut request = Request::builder().uri(uri).header(COOKIE, &client.cookie);
            if let Some(range) = range {
                request = request.header(RANGE, range);
            }
            client.send(request, "").await
        };
        let kind = |response: &Response| response.headers()[CONTENT_TYPE].to_str().unwrap().to_owned();
        let cache = |response: &Response| response.headers()[CACHE_CONTROL].to_str().unwrap().to_owned();

        let thumb = fetch(format!("/media/{}/thumb?v=1", id("long.mov")), None).await;
        assert_eq!(
            (thumb.status(), kind(&thumb)),
            (StatusCode::OK, "image/jpeg".into())
        );
        assert!(cache(&thumb).contains("immutable"));

        let heic = id("phone.HEIC");
        assert_eq!(
            kind(&fetch(format!("/media/{heic}/display?v=1"), None).await),
            "image/jpeg"
        );
        assert_eq!(
            kind(&fetch(format!("/media/{heic}/original?v=1"), None).await),
            "image/heic"
        );
        let png = fetch(format!("/media/{}/display?v=1", id("plain.png")), None).await;
        assert_eq!(kind(&png), "image/png");

        let part = fetch(format!("/media/{}/original", id("long.mov")), Some("bytes=10-19")).await;
        assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
        assert!(
            part.headers()[CONTENT_RANGE]
                .to_str()
                .unwrap()
                .starts_with("bytes 10-19/")
        );

        for missing in ["/media/999/original", "/media/999/thumb?v=1", "/media/1/other"] {
            let response = fetch(missing.into(), None).await;
            assert_eq!(response.status(), StatusCode::NOT_FOUND, "{missing}");
            assert!(!response.headers().contains_key(CACHE_CONTROL), "{missing}");
        }
        let stranger = Request::builder().uri(format!("/media/{heic}/thumb"));
        assert_eq!(client.send(stranger, "").await.status(), StatusCode::UNAUTHORIZED);
    }
}
