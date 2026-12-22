use axum::extract::State;
use axum::http::StatusCode;
use ql_core::ids::{IdeaId, VaultId};

use crate::api::extract::{Json, Path, Query, Vault};
use crate::app::AppState;
use crate::error::{ErrorBody, Result};
use crate::model::{
    CreateIdea, DeleteIdeaQuery, FullIdeaPage, Idea, IdeaPage, ListIdeasQuery, SetContent, SetTags,
    TrashedIdea,
};
use crate::repo::ideas;

/// Lists ideas, newest first, optionally filtered by a query over tags and text.
#[utoipa::path(
    get, path = "/api/v1/vaults/{vault}/ideas", tag = "ideas",
    params(("vault" = VaultId, Path), ListIdeasQuery),
    responses(
        (status = 200, body = IdeaPage),
        (status = 422, body = ErrorBody, description = "Invalid query (with `span`)"),
    ),
)]
pub async fn list_ideas(
    State(s): State<AppState>,
    Vault(v): Vault,
    Query(q): Query<ListIdeasQuery>,
) -> Result<Json<IdeaPage>> {
    Ok(Json(ideas::list(&s.data, &v, &q).await?))
}

/// Like `list_ideas`, but each idea comes with all of its blocks (for the board view).
#[utoipa::path(
    get, path = "/api/v1/vaults/{vault}/ideas/full", tag = "ideas",
    params(("vault" = VaultId, Path), ListIdeasQuery),
    responses(
        (status = 200, body = FullIdeaPage),
        (status = 422, body = ErrorBody, description = "Invalid query (with `span`)"),
    ),
)]
pub async fn list_full_ideas(
    State(s): State<AppState>,
    Vault(v): Vault,
    Query(q): Query<ListIdeasQuery>,
) -> Result<Json<FullIdeaPage>> {
    Ok(Json(ideas::list_full(&s.data, &v, &q).await?))
}

#[utoipa::path(
    post, path = "/api/v1/vaults/{vault}/ideas", tag = "ideas",
    params(("vault" = VaultId, Path)),
    request_body = CreateIdea,
    responses((status = 201, body = Idea), (status = 422, body = ErrorBody)),
)]
pub async fn create_idea(
    State(s): State<AppState>,
    Vault(v): Vault,
    Json(req): Json<CreateIdea>,
) -> Result<(StatusCode, Json<Idea>)> {
    Ok((
        StatusCode::CREATED,
        Json(ideas::create(&s.data, &v, req).await?),
    ))
}

#[utoipa::path(
    get, path = "/api/v1/vaults/{vault}/ideas/{idea}", tag = "ideas",
    params(("vault" = VaultId, Path), ("idea" = IdeaId, Path)),
    responses((status = 200, body = Idea), (status = 404, body = ErrorBody)),
)]
pub async fn get_idea(
    State(s): State<AppState>,
    Vault(v): Vault,
    Path((_, id)): Path<(VaultId, IdeaId)>,
) -> Result<Json<Idea>> {
    Ok(Json(ideas::get(&s.data, &v, &id).await?))
}

/// Moves an idea to the trash (an idea without content is deleted for good).
#[utoipa::path(
    delete, path = "/api/v1/vaults/{vault}/ideas/{idea}", tag = "ideas",
    params(("vault" = VaultId, Path), ("idea" = IdeaId, Path), DeleteIdeaQuery),
    responses(
        (status = 204),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody, description = "The idea changed since `rev`"),
    ),
)]
pub async fn delete_idea(
    State(s): State<AppState>,
    Vault(v): Vault,
    Path((_, id)): Path<(VaultId, IdeaId)>,
    Query(q): Query<DeleteIdeaQuery>,
) -> Result<StatusCode> {
    ideas::delete(&s.data, &v, &id, q.rev).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Replaces the idea's whole content (what the editor saves). Fails with `409 conflict` if
/// `base_rev` is not the idea's current revision.
#[utoipa::path(
    put, path = "/api/v1/vaults/{vault}/ideas/{idea}/content", tag = "ideas",
    params(("vault" = VaultId, Path), ("idea" = IdeaId, Path)),
    request_body = SetContent,
    responses(
        (status = 200, body = Idea),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody, description = "The idea changed since `base_rev`"),
        (status = 422, body = ErrorBody),
    ),
)]
pub async fn set_content(
    State(s): State<AppState>,
    Vault(v): Vault,
    Path((_, id)): Path<(VaultId, IdeaId)>,
    Json(req): Json<SetContent>,
) -> Result<Json<Idea>> {
    Ok(Json(ideas::set_content(&s.data, &v, &id, req).await?))
}

/// Replaces the idea's tags.
#[utoipa::path(
    put, path = "/api/v1/vaults/{vault}/ideas/{idea}/tags", tag = "ideas",
    params(("vault" = VaultId, Path), ("idea" = IdeaId, Path)),
    request_body = SetTags,
    responses((status = 200, body = Idea), (status = 404, body = ErrorBody), (status = 422, body = ErrorBody)),
)]
pub async fn set_tags(
    State(s): State<AppState>,
    Vault(v): Vault,
    Path((_, id)): Path<(VaultId, IdeaId)>,
    Json(req): Json<SetTags>,
) -> Result<Json<Idea>> {
    Ok(Json(ideas::set_tags(&s.data, &v, &id, req.tags).await?))
}

/// Deleted ideas, most recently deleted first. They are kept for 30 days.
#[utoipa::path(
    get, path = "/api/v1/vaults/{vault}/trash", tag = "trash",
    params(("vault" = VaultId, Path)),
    responses((status = 200, body = Vec<TrashedIdea>)),
)]
pub async fn list_trash(
    State(s): State<AppState>,
    Vault(v): Vault,
) -> Result<Json<Vec<TrashedIdea>>> {
    Ok(Json(ideas::list_trash(&s.data, &v).await?))
}

/// Deletes everything in the trash for good.
#[utoipa::path(
    delete, path = "/api/v1/vaults/{vault}/trash", tag = "trash",
    params(("vault" = VaultId, Path)),
    responses((status = 204)),
)]
pub async fn empty_trash(State(s): State<AppState>, Vault(v): Vault) -> Result<StatusCode> {
    ideas::empty_trash(&s.data, &v).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Takes an idea out of the trash.
#[utoipa::path(
    post, path = "/api/v1/vaults/{vault}/trash/{idea}/restore", tag = "trash",
    params(("vault" = VaultId, Path), ("idea" = IdeaId, Path)),
    responses((status = 200, body = Idea), (status = 404, body = ErrorBody)),
)]
pub async fn restore_idea(
    State(s): State<AppState>,
    Vault(v): Vault,
    Path((_, id)): Path<(VaultId, IdeaId)>,
) -> Result<Json<Idea>> {
    Ok(Json(ideas::restore(&s.data, &v, &id).await?))
}
