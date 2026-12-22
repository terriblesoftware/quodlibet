use axum::extract::State;
use axum::http::StatusCode;
use axum_extra::extract::CookieJar;
use axum_extra::extract::cookie::{Cookie, SameSite};
use chrono::{DateTime, Utc};

use crate::api::extract::{Auth, Json, SESSION_COOKIE};
use crate::app::AppState;
use crate::error::{Error, ErrorBody, Result};
use crate::model::{ChangePassword, LoginRequest, Me, SignedOut};
use crate::repo::users;
use crate::session::{self, SessionToken};

async fn me_for(state: &AppState, user: &ql_core::ids::UserId) -> Result<Me> {
    Ok(Me {
        user: users::info(&state.data.db, user).await?,
        vaults: users::vaults(&state.data.db, user).await?,
    })
}

fn session_cookie(
    state: &AppState,
    token: &SessionToken,
    expires_at: DateTime<Utc>,
) -> Cookie<'static> {
    let max_age = (expires_at - Utc::now()).num_seconds();
    Cookie::build((SESSION_COOKIE, token.as_str().to_owned()))
        .path("/")
        .http_only(true)
        .secure(state.config.secure_cookies)
        .same_site(SameSite::Strict)
        .max_age(time::Duration::seconds(max_age))
        .build()
}

/// Signs in and sets the session cookie.
#[utoipa::path(
    post, path = "/api/v1/auth/login", tag = "auth",
    request_body = LoginRequest,
    responses(
        (status = 200, body = Me),
        (status = 401, body = ErrorBody, description = "Wrong username or password"),
    ),
)]
pub async fn login(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(req): Json<LoginRequest>,
) -> Result<(CookieJar, Json<Me>)> {
    let creds = users::credentials(&state.data.db, &req.username).await?;
    // Verify against a dummy hash for unknown users so timing doesn't reveal which exist.
    let (user, phc) = match creds {
        Some(c) => (Some(c.id), c.password_hash),
        None => (None, state.dummy_hash.clone()),
    };
    let password = req.password;
    let ok = state
        .hashing(move || session::verify_password(&password, &phc))
        .await?;
    let user = match (ok, user) {
        (true, Some(user)) => user,
        _ => return Err(Error::InvalidCredentials),
    };

    let (token, expires_at) = session::create(&state.data.db, &user).await?;
    Ok((
        jar.add(session_cookie(&state, &token, expires_at)),
        Json(me_for(&state, &user).await?),
    ))
}

/// Ends the current session.
#[utoipa::path(post, path = "/api/v1/auth/logout", tag = "auth", responses((status = 204)))]
pub async fn logout(
    State(state): State<AppState>,
    jar: CookieJar,
) -> Result<(CookieJar, StatusCode)> {
    if let Some(token) = jar
        .get(SESSION_COOKIE)
        .and_then(|c| session::SessionToken::parse(c.value()))
    {
        session::delete(&state.data.db, &token).await?;
    }
    Ok((
        jar.remove(Cookie::build(SESSION_COOKIE).path("/")),
        StatusCode::NO_CONTENT,
    ))
}

/// The signed-in user and the vaults they can access. The app asks this when it starts, so
/// this is also where a session in use is extended.
#[utoipa::path(
    get, path = "/api/v1/me", tag = "auth",
    responses((status = 200, body = Me), (status = 401, body = ErrorBody)),
)]
pub async fn me(
    State(state): State<AppState>,
    Auth(auth): Auth,
    mut jar: CookieJar,
) -> Result<(CookieJar, Json<Me>)> {
    if let Some(expires_at) = session::renew(&state.data.db, auth.token()).await? {
        jar = jar.add(session_cookie(&state, auth.token(), expires_at));
    }
    Ok((jar, Json(me_for(&state, auth.user()).await?)))
}

/// Changes the signed-in user's password. Every other session is signed out; this one stays.
#[utoipa::path(
    post, path = "/api/v1/auth/password", tag = "auth",
    request_body = ChangePassword,
    responses(
        (status = 200, body = SignedOut),
        (status = 401, body = ErrorBody, description = "Not signed in"),
        (status = 422, body = ErrorBody, description = "Wrong current password (`invalid_credentials`), or the new one is too weak (`invalid_input`)"),
    ),
)]
pub async fn change_password(
    State(state): State<AppState>,
    Auth(auth): Auth,
    Json(req): Json<ChangePassword>,
) -> Result<Json<SignedOut>> {
    users::validate_password(&req.new_password)?;
    let current = users::password_hash(&state.data.db, auth.user()).await?;
    let new_hash = state
        .hashing(move || {
            session::verify_password(&req.current_password, &current)
                .then(|| session::hash_password(&req.new_password))
        })
        .await?
        .ok_or(Error::WrongPassword)??;
    users::set_password_hash(&state.data.db, auth.user(), &new_hash).await?;
    let sessions = session::delete_others(&state.data.db, auth.user(), auth.token()).await?;
    Ok(Json(SignedOut { sessions }))
}

/// Signs out every other session of the signed-in user (other devices and browsers).
#[utoipa::path(
    delete, path = "/api/v1/auth/sessions", tag = "auth",
    responses((status = 200, body = SignedOut), (status = 401, body = ErrorBody)),
)]
pub async fn sign_out_others(
    State(state): State<AppState>,
    Auth(auth): Auth,
) -> Result<Json<SignedOut>> {
    let sessions = session::delete_others(&state.data.db, auth.user(), auth.token()).await?;
    Ok(Json(SignedOut { sessions }))
}
