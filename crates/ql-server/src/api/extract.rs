//! Extractors whose rejections are our typed JSON [`Error`], plus the auth extractors.

use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use axum::extract::{FromRequest, FromRequestParts, RawPathParams};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum_extra::extract::CookieJar;
use ql_core::ids::VaultId;

use crate::access::{Authenticated, VaultAccess};
use crate::app::AppState;
use crate::error::Error;
use crate::session::SessionToken;

pub const SESSION_COOKIE: &str = "ql_session";

#[derive(FromRequest)]
#[from_request(via(axum::Json), rejection(Error))]
pub struct Json<T>(pub T);

impl<T: serde::Serialize> axum::response::IntoResponse for Json<T> {
    fn into_response(self) -> axum::response::Response {
        axum::Json(self.0).into_response()
    }
}

#[derive(FromRequestParts)]
#[from_request(via(axum::extract::Path), rejection(Error))]
pub struct Path<T>(pub T);

#[derive(FromRequestParts)]
#[from_request(via(axum::extract::Query), rejection(Error))]
pub struct Query<T>(pub T);

impl From<JsonRejection> for Error {
    fn from(r: JsonRejection) -> Self {
        match r {
            JsonRejection::MissingJsonContentType(_) => Error::UnsupportedMediaType(r.body_text()),
            _ if r.status() == StatusCode::PAYLOAD_TOO_LARGE => Error::PayloadTooLarge,
            _ => Error::InvalidInput(r.body_text()),
        }
    }
}

impl From<PathRejection> for Error {
    // A malformed id in the path can't name an existing resource.
    fn from(_: PathRejection) -> Self {
        Error::NotFound
    }
}

impl From<QueryRejection> for Error {
    fn from(r: QueryRejection) -> Self {
        Error::InvalidInput(r.body_text())
    }
}

/// The signed-in user. Rejects with 401.
pub struct Auth(pub Authenticated);

impl FromRequestParts<AppState> for Auth {
    type Rejection = Error;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let jar = CookieJar::from_headers(&parts.headers);
        let token = jar
            .get(SESSION_COOKIE)
            .and_then(|c| SessionToken::parse(c.value()))
            .ok_or(Error::Unauthenticated)?;
        Authenticated::from_session(&state.data.db, token)
            .await?
            .map(Auth)
            .ok_or(Error::Unauthenticated)
    }
}

/// Access to the vault named by the `{vault}` path segment. Rejects with 401 when signed out
/// and 404 when the vault does not exist or the user is not a member.
pub struct Vault(pub VaultAccess);

impl FromRequestParts<AppState> for Vault {
    type Rejection = Error;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let Auth(auth) = Auth::from_request_parts(parts, state).await?;
        let params = RawPathParams::from_request_parts(parts, state)
            .await
            .map_err(|_| Error::NotFound)?;
        let vault: VaultId = params
            .iter()
            .find(|(k, _)| *k == "vault")
            .and_then(|(_, v)| v.parse().ok())
            .ok_or(Error::NotFound)?;
        VaultAccess::check(&state.data.db, &auth, vault)
            .await?
            .map(Vault)
            .ok_or(Error::NotFound)
    }
}
