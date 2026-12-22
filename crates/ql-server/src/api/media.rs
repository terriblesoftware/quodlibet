use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use ql_core::ids::{BlobHash, VaultId};
use tower::ServiceExt;
use tower_http::services::ServeFile;

use crate::api::extract::{Json, Path, Query, Vault};
use crate::app::AppState;
use crate::error::{Error, ErrorBody, Result};
use crate::model::{Blob, ImportReport, TagCount};
use crate::repo::{blobs, export, import, tags};

/// Uploads raw bytes. The `Content-Type` header declares the media type, which must match
/// the content's magic bytes for image/audio/video types. Identical bytes are deduplicated.
#[utoipa::path(
    post, path = "/api/v1/vaults/{vault}/blobs", tag = "blobs",
    params(("vault" = VaultId, Path)),
    request_body(content = Vec<u8>, content_type = "*/*"),
    responses(
        (status = 201, body = Blob),
        (status = 413, body = ErrorBody),
        (status = 415, body = ErrorBody),
    ),
)]
pub async fn upload_blob(
    State(s): State<AppState>,
    Vault(v): Vault,
    req: Request,
) -> Result<(StatusCode, Json<Blob>)> {
    let mime = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .ok_or_else(|| Error::UnsupportedMediaType("missing Content-Type".into()))?
        .to_owned();
    let stream = req.into_body().into_data_stream();
    let ingested = s
        .data
        .blobs
        .ingest(&mime, s.config.max_upload_bytes, stream)
        .await?;
    let blob = blobs::store(&s.data.db, &s.data.blobs, &v, ingested).await?;
    Ok((StatusCode::CREATED, Json(blob)))
}

#[derive(Debug, serde::Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub struct BlobQuery {
    /// Serve as an attachment saved under this file name.
    pub download: Option<String>,
}

/// `Content-Disposition: attachment` for a user-supplied name: an ASCII fallback plus the
/// exact name as RFC 5987 `filename*`. Characters that could break the header are dropped.
fn attachment(name: &str) -> Option<HeaderValue> {
    let name: String = name
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '/' | '\\'))
        .collect();
    if name.trim().is_empty() {
        return None;
    }
    let ascii: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_graphic() && c != '"' && c != '%' || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let mut encoded = String::new();
    for b in name.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            encoded.push(b as char);
        } else {
            encoded.push_str(&format!("%{b:02X}"));
        }
    }
    HeaderValue::from_str(&format!(
        "attachment; filename=\"{ascii}\"; filename*=UTF-8''{encoded}"
    ))
    .ok()
}

/// Downloads a blob. Supports `Range` requests (for media seeking and text previews).
#[utoipa::path(
    get, path = "/api/v1/vaults/{vault}/blobs/{hash}", tag = "blobs",
    params(("vault" = VaultId, Path), ("hash" = BlobHash, Path), BlobQuery),
    responses((status = 200, content_type = "*/*", body = Vec<u8>), (status = 206), (status = 404, body = ErrorBody)),
)]
pub async fn get_blob(
    State(s): State<AppState>,
    Vault(v): Vault,
    Path((_, hash)): Path<(VaultId, BlobHash)>,
    Query(q): Query<BlobQuery>,
    req: Request,
) -> Result<Response> {
    let blob = blobs::get(&s.data.db, &v, &hash)
        .await?
        .ok_or(Error::NotFound)?;
    let mime: mime::Mime = blob.mime.parse().unwrap_or(mime::APPLICATION_OCTET_STREAM);
    let mut res = ServeFile::new_with_mime(s.data.blobs.path_of(&hash), &mime)
        .oneshot(req)
        .await
        .map_err(|e| Error::Internal(anyhow::anyhow!("serving blob: {e}")))?
        .map(Body::new)
        .into_response();
    // Content-addressed: the bytes behind this URL never change. Errors may.
    let cache = if res.status().is_success() || res.status() == StatusCode::NOT_MODIFIED {
        "private, max-age=31536000, immutable"
    } else {
        "no-store"
    };
    let headers = res.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    // Never let an uploaded file act as a document with our origin's privileges.
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("sandbox; default-src 'none'"),
    );
    if let Some(disposition) = q.download.as_deref().and_then(attachment) {
        headers.insert(header::CONTENT_DISPOSITION, disposition);
    }
    Ok(res)
}

/// Downloads the whole vault as a ZIP: one Markdown file per idea, plus the media and files.
#[utoipa::path(
    get, path = "/api/v1/vaults/{vault}/export", tag = "vault",
    params(("vault" = VaultId, Path)),
    responses((status = 200, content_type = "application/zip", body = Vec<u8>)),
)]
pub async fn export_vault(State(s): State<AppState>, Vault(v): Vault) -> Result<Response> {
    let body = Body::from_stream(export::stream(&s.data, &v).await?);
    let name = format!("quodlibet-{}.zip", chrono::Utc::now().format("%Y-%m-%d"));
    let mut res = body.into_response();
    let headers = res.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/zip"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Some(disposition) = attachment(&name) {
        headers.insert(header::CONTENT_DISPOSITION, disposition);
    }
    Ok(res)
}

/// Adds the ideas of an archive downloaded from `export`, with their dates, tags and files.
/// Ideas that the vault already has are skipped, so an import can be repeated.
#[utoipa::path(
    post, path = "/api/v1/vaults/{vault}/import", tag = "vault",
    params(("vault" = VaultId, Path)),
    request_body(content = Vec<u8>, content_type = "application/zip"),
    responses((status = 200, body = ImportReport), (status = 422, body = ErrorBody)),
)]
pub async fn import_vault(
    State(s): State<AppState>,
    Vault(v): Vault,
    req: Request,
) -> Result<Json<ImportReport>> {
    // Reading a ZIP starts at its end, so all of it has to be here first.
    let body = req.into_body().into_data_stream();
    let archive = s.data.blobs.receive(body).await?;
    Ok(Json(
        import::import(&s.data, &v, &archive, s.config.max_upload_bytes).await?,
    ))
}

/// Tags in use, with idea counts, sorted by name.
#[utoipa::path(
    get, path = "/api/v1/vaults/{vault}/tags", tag = "tags",
    params(("vault" = VaultId, Path)),
    responses((status = 200, body = Vec<TagCount>)),
)]
pub async fn list_tags(State(s): State<AppState>, Vault(v): Vault) -> Result<Json<Vec<TagCount>>> {
    Ok(Json(tags::list(&s.data, &v).await?))
}

#[cfg(test)]
mod tests {
    use super::attachment;

    #[test]
    fn attachment_headers() {
        let h = attachment("Sång \"v2\".txt").unwrap();
        assert_eq!(
            h.to_str().unwrap(),
            "attachment; filename=\"S_ng _v2_.txt\"; filename*=UTF-8''S%C3%A5ng%20%22v2%22.txt"
        );
        assert!(attachment("\r\n").is_none());
        assert!(
            attachment("a\r\nSet-Cookie: x")
                .unwrap()
                .to_str()
                .unwrap()
                .contains("aSet-Cookie")
        );
    }
}
