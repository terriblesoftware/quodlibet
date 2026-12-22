//! Opaque session tokens and password hashing.
//!
//! The raw token (32 random bytes, base64url) only ever lives in the client's cookie. The
//! database stores its BLAKE3 digest as the session record key, so a leaked database does
//! not leak usable sessions.

use std::fmt;

use argon2::Argon2;
use argon2::password_hash::phc::PasswordHash;
use argon2::password_hash::{PasswordHasher, PasswordVerifier};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{DateTime, Duration, Utc};
use ql_core::ids::UserId;
use surrealdb::types::{RecordId, SurrealValue};

use crate::db::Db;
use crate::error::Result;

/// How long a session lasts after its last (daily) renewal.
pub const SESSION_TTL: Duration = Duration::days(30);

#[derive(Clone, PartialEq, Eq)]
pub struct SessionToken(String);

impl SessionToken {
    pub fn generate() -> Self {
        let mut bytes = [0u8; 32];
        rand::fill(&mut bytes);
        Self(URL_SAFE_NO_PAD.encode(bytes))
    }

    /// Parses a token from a cookie value. Rejects anything that could not have been issued.
    pub fn parse(raw: &str) -> Option<Self> {
        let bytes = URL_SAFE_NO_PAD.decode(raw).ok()?;
        (bytes.len() == 32).then(|| Self(raw.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    fn record_id(&self) -> RecordId {
        RecordId::new(
            "session",
            blake3::hash(self.0.as_bytes()).to_hex().to_string(),
        )
    }
}

impl fmt::Debug for SessionToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SessionToken(..)")
    }
}

pub async fn create(db: &Db, user: &UserId) -> Result<(SessionToken, DateTime<Utc>)> {
    let token = SessionToken::generate();
    let expires_at = Utc::now() + SESSION_TTL;
    db.query("CREATE $id CONTENT { user: $user, expires_at: $expires_at }")
        .bind(("id", token.record_id()))
        .bind(("user", RecordId::new(UserId::TABLE, user.as_str())))
        .bind(("expires_at", expires_at))
        .await?
        .check()?;
    Ok((token, expires_at))
}

#[derive(SurrealValue)]
struct SessionRow {
    user: UserId,
}

/// Resolves a token to its user if the session exists and has not expired.
pub async fn lookup(db: &Db, token: &SessionToken) -> Result<Option<UserId>> {
    let row: Option<SessionRow> = db
        .query("SELECT record::id(user) AS user FROM ONLY $id WHERE expires_at > time::now()")
        .bind(("id", token.record_id()))
        .await?
        .take(0)?;
    Ok(row.map(|r| r.user))
}

/// Extends a session to the full [`SESSION_TTL`], at most once a day. Returns the new expiry
/// if it changed.
pub async fn renew(db: &Db, token: &SessionToken) -> Result<Option<DateTime<Utc>>> {
    let expires_at = Utc::now() + SESSION_TTL;
    let renewed: Vec<surrealdb::types::Value> = db
        .query("UPDATE $id SET expires_at = $expires_at WHERE expires_at < $due")
        .bind(("id", token.record_id()))
        .bind(("expires_at", expires_at))
        .bind(("due", expires_at - Duration::days(1)))
        .await?
        .take(0)?;
    Ok((!renewed.is_empty()).then_some(expires_at))
}

pub async fn delete(db: &Db, token: &SessionToken) -> Result<()> {
    db.query("DELETE $id")
        .bind(("id", token.record_id()))
        .await?
        .check()?;
    Ok(())
}

pub async fn delete_all_for_user(db: &Db, user: &UserId) -> Result<()> {
    db.query("DELETE session WHERE user = $user")
        .bind(("user", RecordId::new(UserId::TABLE, user.as_str())))
        .await?
        .check()?;
    Ok(())
}

/// Ends every session of `user` except `keep` (the caller's own). Returns how many ended.
pub async fn delete_others(db: &Db, user: &UserId, keep: &SessionToken) -> Result<u64> {
    let deleted: Vec<surrealdb::types::Value> = db
        .query("DELETE session WHERE user = $user AND id != $keep RETURN BEFORE")
        .bind(("user", RecordId::new(UserId::TABLE, user.as_str())))
        .bind(("keep", keep.record_id()))
        .await?
        .take(0)?;
    Ok(deleted.len() as u64)
}

pub async fn purge_expired(db: &Db) -> Result<()> {
    db.query("DELETE session WHERE expires_at <= time::now()")
        .await?
        .check()?;
    Ok(())
}

/// Hashes a password with Argon2id (default params). CPU-heavy: call from a blocking task.
pub fn hash_password(password: &str) -> anyhow::Result<String> {
    Argon2::default()
        .hash_password(password.as_bytes())
        .map(|h| h.to_string())
        .map_err(|e| anyhow::anyhow!("hashing password: {e}"))
}

/// Verifies a password against a PHC string. CPU-heavy: call from a blocking task.
pub fn verify_password(password: &str, phc: &str) -> bool {
    match PasswordHash::new(phc) {
        Ok(parsed) => Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok(),
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_roundtrip() {
        let t = SessionToken::generate();
        assert_eq!(SessionToken::parse(t.as_str()), Some(t));
        assert_eq!(SessionToken::parse("short"), None);
    }

    #[test]
    fn password_roundtrip() {
        let h = hash_password("hunter42").unwrap();
        assert!(verify_password("hunter42", &h));
        assert!(!verify_password("hunter43", &h));
        assert!(!verify_password("hunter42", "garbage"));
    }
}
