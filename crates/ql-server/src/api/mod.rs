//! HTTP API: routes and the OpenAPI document.

mod auth;
pub mod extract;
mod ideas;
mod media;

use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::routing::{delete, get, post, put};
use tower_http::compression::CompressionLayer;
use utoipa::OpenApi;

use crate::app::AppState;
use crate::error::{Error, ErrorBody, ErrorCode};
use crate::model;

#[derive(OpenApi)]
#[openapi(
    info(
        title = "Quodlibet",
        description = "Private vault for multimodal creative ideas"
    ),
    paths(
        health,
        auth::login,
        auth::logout,
        auth::me,
        auth::change_password,
        auth::sign_out_others,
        ideas::list_ideas,
        ideas::list_full_ideas,
        ideas::create_idea,
        ideas::get_idea,
        ideas::delete_idea,
        ideas::set_content,
        ideas::set_tags,
        ideas::list_trash,
        ideas::empty_trash,
        ideas::restore_idea,
        media::upload_blob,
        media::get_blob,
        media::list_tags,
        media::export_vault,
        media::import_vault,
    ),
    components(schemas(ErrorBody, ErrorCode, ql_core::block::MediaClass))
)]
pub struct ApiDoc;

/// Liveness check.
#[utoipa::path(get, path = "/api/v1/health", tag = "meta", responses((status = 200, body = model::Health)))]
async fn health() -> extract::Json<model::Health> {
    extract::Json(model::Health {
        status: "ok",
        version: env!("CARGO_PKG_VERSION"),
    })
}

async fn openapi_json() -> axum::Json<utoipa::openapi::OpenApi> {
    axum::Json(ApiDoc::openapi())
}

async fn api_not_found() -> Error {
    Error::NotFound
}

/// Limit for JSON bodies: a long idea is several text blocks of up to 1 MiB each.
const MAX_JSON_BYTES: usize = 16 << 20;

pub fn router() -> Router<AppState> {
    let vault = Router::new()
        .route("/ideas", get(ideas::list_ideas).post(ideas::create_idea))
        // A static segment: takes precedence over `/ideas/{idea}`.
        .route("/ideas/full", get(ideas::list_full_ideas))
        .route(
            "/ideas/{idea}",
            get(ideas::get_idea).delete(ideas::delete_idea),
        )
        .route("/ideas/{idea}/content", put(ideas::set_content))
        .route("/ideas/{idea}/tags", put(ideas::set_tags))
        .route("/trash", get(ideas::list_trash).delete(ideas::empty_trash))
        .route("/trash/{idea}/restore", post(ideas::restore_idea))
        .route("/tags", get(media::list_tags))
        .layer(DefaultBodyLimit::max(MAX_JSON_BYTES))
        .layer(CompressionLayer::new())
        // Below: raw bytes, which must not be compressed (ranges, already compressed media).
        .route(
            "/blobs",
            // The upload handler enforces `max_upload_bytes` itself while streaming.
            post(media::upload_blob).layer(DefaultBodyLimit::disable()),
        )
        .route("/blobs/{hash}", get(media::get_blob))
        .route("/export", get(media::export_vault))
        .route(
            "/import",
            // No limit on the whole archive, only on each file in it.
            post(media::import_vault).layer(DefaultBodyLimit::disable()),
        );

    Router::new()
        .route("/health", get(health))
        .route("/openapi.json", get(openapi_json))
        .route("/auth/login", post(auth::login))
        .route("/auth/logout", post(auth::logout))
        .route("/me", get(auth::me))
        .route("/auth/password", post(auth::change_password))
        .route("/auth/sessions", delete(auth::sign_out_others))
        .nest("/vaults/{vault}", vault)
        .fallback(api_not_found)
}
