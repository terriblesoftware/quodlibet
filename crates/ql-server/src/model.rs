//! Request and response types of the HTTP API. These derive `ToSchema`, and the TypeScript
//! client is generated from the resulting OpenAPI document, so this file *is* the contract.

use chrono::{DateTime, Utc};
use ql_core::block::{BlockContent, BlockKind};
use ql_core::ids::{BlobHash, BlockId, IdeaId, UserId, VaultId};
use ql_core::layout::Layout;
use ql_core::tag::TagName;
use serde::{Deserialize, Serialize};
use surrealdb::types::SurrealValue;
use utoipa::ToSchema;

use crate::access::Role;

// ── Auth ─────────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LoginRequest {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ChangePassword {
    pub current_password: String,
    pub new_password: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SignedOut {
    /// How many other sessions (devices, browsers) were signed out.
    pub sessions: u64,
}

#[derive(Debug, Serialize, SurrealValue, ToSchema)]
pub struct UserInfo {
    pub id: UserId,
    pub username: String,
}

#[derive(Debug, Serialize, SurrealValue, ToSchema)]
pub struct VaultInfo {
    pub id: VaultId,
    pub name: String,
    pub role: Role,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct Me {
    pub user: UserInfo,
    /// Never empty: every user is created together with their own vault.
    pub vaults: Vec<VaultInfo>,
}

// ── Ideas ────────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, SurrealValue, ToSchema)]
pub struct Block {
    pub id: BlockId,
    pub content: BlockContent,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct Idea {
    pub id: IdeaId,
    /// Sorted by name.
    pub tags: Vec<TagName>,
    pub layout: Layout,
    /// Every block of the idea, in layout order.
    pub blocks: Vec<Block>,
    /// Incremented on every change to the idea's content (its blocks or their arrangement).
    /// Tags are metadata and don't change it, so retagging never conflicts with an edit.
    pub rev: i64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct IdeaSummary {
    pub id: IdeaId,
    pub tags: Vec<TagName>,
    /// Block kinds in layout order, for compact previews.
    pub kinds: Vec<BlockKind>,
    /// The beginning of the first text block, if any.
    pub excerpt: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct IdeaPage {
    pub items: Vec<IdeaSummary>,
    /// Pass as `cursor` to fetch the next page; absent on the last page.
    pub next_cursor: Option<IdeaId>,
}

/// A page of ideas with all their content (for the board view).
#[derive(Debug, Serialize, ToSchema)]
pub struct FullIdeaPage {
    pub items: Vec<Idea>,
    /// Pass as `cursor` to fetch the next page; absent on the last page.
    pub next_cursor: Option<IdeaId>,
}

/// A deleted idea that can still be restored.
#[derive(Debug, Serialize, ToSchema)]
pub struct TrashedIdea {
    pub idea: Idea,
    pub deleted_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub struct DeleteIdeaQuery {
    /// Only delete the idea if this is still its revision (else `conflict`).
    pub rev: Option<i64>,
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ListIdeasQuery {
    /// Boolean query over words, tags, quoted text and properties, e.g. `slow #melody has:audio "the intro"`. Empty
    /// matches everything.
    #[serde(default)]
    pub q: String,
    /// Return ideas older than this one.
    pub cursor: Option<IdeaId>,
    /// 1..=200, default 50.
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateIdea {
    #[serde(default)]
    pub tags: Vec<TagName>,
    /// Initial blocks, in order.
    #[serde(default)]
    pub blocks: Vec<BlockContent>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetTags {
    pub tags: Vec<TagName>,
}

/// One block of an idea's new content (see `PUT .../content`).
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ContentBlock {
    /// An existing block of this idea to keep (and update if its content changed), or absent
    /// for a new block.
    #[serde(default)]
    pub id: Option<BlockId>,
    pub content: BlockContent,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetContent {
    /// The `rev` of the idea the client edited. Fails with `conflict` if it is outdated.
    pub base_rev: i64,
    /// The complete new content, in order. Existing blocks left out are deleted.
    pub blocks: Vec<ContentBlock>,
}

// ── Tags & blobs ─────────────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, SurrealValue, ToSchema)]
pub struct TagCount {
    pub name: TagName,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize, SurrealValue, ToSchema)]
pub struct Blob {
    pub hash: BlobHash,
    pub mime: String,
    pub size: u64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct Health {
    pub status: &'static str,
    pub version: &'static str,
}

/// What an import did.
#[derive(Debug, Default, Serialize, utoipa::ToSchema)]
pub struct ImportReport {
    /// Ideas that were added.
    pub imported: u32,
    /// Ideas that were skipped because the vault has them (possibly changed since).
    pub existing: u32,
    /// Ideas that were skipped because they are in the trash.
    pub in_trash: u32,
    /// Images, recordings etc. left out of the added ideas because the archive lacks the file.
    pub missing_files: u32,
}
