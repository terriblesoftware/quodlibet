//! Accounts and vault memberships. Not vault-scoped (this is where scoping comes from).

use ql_core::ids::{UserId, VaultId};
use surrealdb::types::{RecordId, SurrealValue};

use crate::db::Db;
use crate::error::{Error, Result};
use crate::model::{UserInfo, VaultInfo};
use crate::repo::new_id;

pub fn validate_username(username: &str) -> Result<()> {
    let ok_len = (1..=64).contains(&username.chars().count());
    let ok_chars = username
        .chars()
        .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if !(ok_len && ok_chars) {
        return Err(Error::invalid(
            "username must be 1-64 letters, digits, '-', '_' or '.'",
        ));
    }
    Ok(())
}

pub fn validate_password(password: &str) -> Result<()> {
    if password.chars().count() < 8 {
        return Err(Error::invalid("password must be at least 8 characters"));
    }
    Ok(())
}

/// Creates a user, their personal vault and the owner membership, atomically.
pub async fn create_with_vault(
    db: &Db,
    username: &str,
    password_hash: &str,
) -> Result<(UserId, VaultId)> {
    validate_username(username)?;
    let user: UserId = new_id();
    let vault: VaultId = new_id();
    let user_rid = RecordId::new(UserId::TABLE, user.as_str());
    let vault_rid = RecordId::new(VaultId::TABLE, vault.as_str());

    let exists: Option<UserIdRow> = db
        .query("SELECT record::id(id) AS id FROM user WHERE username = $username LIMIT 1")
        .bind(("username", username.to_owned()))
        .await?
        .take(0)?;
    if exists.is_some() {
        return Err(Error::Conflict(format!("user {username:?} already exists")));
    }

    db.query(
        "BEGIN TRANSACTION;
         CREATE $user CONTENT { username: $username, password_hash: $hash };
         CREATE $vault CONTENT { name: $username };
         RELATE $user->member_of->$vault CONTENT { role: 'owner' };
         COMMIT TRANSACTION;",
    )
    .bind(("user", user_rid))
    .bind(("vault", vault_rid))
    .bind(("username", username.to_owned()))
    .bind(("hash", password_hash.to_owned()))
    .await?
    .check()?;
    Ok((user, vault))
}

#[derive(SurrealValue)]
struct UserIdRow {
    id: UserId,
}

#[derive(SurrealValue)]
pub struct Credentials {
    pub id: UserId,
    pub password_hash: String,
}

pub async fn credentials(db: &Db, username: &str) -> Result<Option<Credentials>> {
    Ok(db
        .query("SELECT record::id(id) AS id, password_hash FROM user WHERE username = $username LIMIT 1")
        .bind(("username", username.to_owned()))
        .await?
        .take(0)?)
}

pub async fn password_hash(db: &Db, user: &UserId) -> Result<String> {
    #[derive(SurrealValue)]
    struct Row {
        password_hash: String,
    }
    let row: Option<Row> = db
        .query("SELECT password_hash FROM $user")
        .bind(("user", RecordId::new(UserId::TABLE, user.as_str())))
        .await?
        .take(0)?;
    row.map(|r| r.password_hash).ok_or(Error::Unauthenticated)
}

pub async fn set_password_hash(db: &Db, user: &UserId, password_hash: &str) -> Result<()> {
    db.query("UPDATE $user SET password_hash = $hash")
        .bind(("user", RecordId::new(UserId::TABLE, user.as_str())))
        .bind(("hash", password_hash.to_owned()))
        .await?
        .check()?;
    Ok(())
}

pub async fn info(db: &Db, user: &UserId) -> Result<UserInfo> {
    let info: Option<UserInfo> = db
        .query("SELECT record::id(id) AS id, username FROM $user")
        .bind(("user", RecordId::new(UserId::TABLE, user.as_str())))
        .await?
        .take(0)?;
    info.ok_or(Error::Unauthenticated)
}

pub async fn vaults(db: &Db, user: &UserId) -> Result<Vec<VaultInfo>> {
    let mut vaults: Vec<VaultInfo> = db
        .query(
            "SELECT record::id(out) AS id, out.name AS name, role FROM member_of WHERE in = $user",
        )
        .bind(("user", RecordId::new(UserId::TABLE, user.as_str())))
        .await?
        .take(0)?;
    vaults.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(vaults)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn create_and_lookup() {
        let db = crate::db::open_memory().await.unwrap();
        let (user, vault) = create_with_vault(&db, "alice", "phc").await.unwrap();
        let creds = credentials(&db, "alice").await.unwrap().unwrap();
        assert_eq!(creds.id, user);
        assert_eq!(creds.password_hash, "phc");
        let vaults = vaults(&db, &user).await.unwrap();
        assert_eq!(vaults.len(), 1);
        assert_eq!(vaults[0].id, vault);
        assert_eq!(vaults[0].name, "alice");
        assert!(matches!(
            create_with_vault(&db, "alice", "x").await,
            Err(Error::Conflict(_))
        ));
        assert!(matches!(
            create_with_vault(&db, "a b", "x").await,
            Err(Error::InvalidInput(_))
        ));
    }
}
