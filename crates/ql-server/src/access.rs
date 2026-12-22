//! Capability tokens proving who the caller is and which vault they may touch.
//!
//! [`Authenticated`] and [`VaultAccess`] have private fields and are only constructed in this
//! module, after checking a session and a `member_of` edge respectively. Every vault-scoped
//! repository function takes a `&VaultAccess`, so data access that skips the membership
//! check does not compile.

use ql_core::ids::{UserId, VaultId};
use serde::Serialize;
use surrealdb::types::{RecordId, SurrealValue};

use crate::db::Db;
use crate::error::Result;
use crate::session::{self, SessionToken};

/// A user's role in a vault. Only `owner` exists today; finer roles are additive.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, SurrealValue, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
#[surreal(rename_all = "snake_case")]
pub enum Role {
    Owner,
}

/// Proof that the request carries a valid session.
#[derive(Debug, Clone)]
pub struct Authenticated {
    user: UserId,
    token: SessionToken,
}

impl Authenticated {
    pub async fn from_session(db: &Db, token: SessionToken) -> Result<Option<Self>> {
        Ok(session::lookup(db, &token)
            .await?
            .map(|user| Self { user, token }))
    }

    pub fn user(&self) -> &UserId {
        &self.user
    }

    pub fn token(&self) -> &SessionToken {
        &self.token
    }
}

/// Proof that the authenticated user is a member of `vault`.
#[derive(Debug, Clone)]
pub struct VaultAccess {
    user: UserId,
    vault: VaultId,
}

impl VaultAccess {
    /// Returns `None` when the user is not a member (callers map that to 404).
    pub async fn check(db: &Db, auth: &Authenticated, vault: VaultId) -> Result<Option<Self>> {
        let role: Option<Role> = db
            .query(
                "SELECT VALUE role FROM ONLY member_of WHERE in = $user AND out = $vault LIMIT 1",
            )
            .bind(("user", RecordId::new(UserId::TABLE, auth.user.as_str())))
            .bind(("vault", RecordId::new(VaultId::TABLE, vault.as_str())))
            .await?
            .take(0)?;
        // `Owner` is the only role, and may do everything.
        Ok(role.map(|Role::Owner| Self {
            user: auth.user.clone(),
            vault,
        }))
    }

    pub fn user(&self) -> &UserId {
        &self.user
    }

    pub fn vault(&self) -> &VaultId {
        &self.vault
    }

    pub fn user_rid(&self) -> RecordId {
        RecordId::new(UserId::TABLE, self.user.as_str())
    }

    pub fn vault_rid(&self) -> RecordId {
        RecordId::new(VaultId::TABLE, self.vault.as_str())
    }
}
