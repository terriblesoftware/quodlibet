//! Tag listing (for autocomplete and the tag browser).

use surrealdb::types::SurrealValue;

use crate::access::VaultAccess;
use crate::error::Result;
use crate::model::TagCount;
use crate::repo::Data;

#[derive(SurrealValue)]
struct Row {
    name: ql_core::tag::TagName,
    count: u64,
}

/// Tags in use in the vault with the number of ideas carrying each, sorted by name.
pub async fn list(data: &Data, access: &VaultAccess) -> Result<Vec<TagCount>> {
    let rows: Vec<Row> = data
        .db
        .query("SELECT name, count(<-tagged[WHERE in.deleted_at = NONE]) AS count FROM tag WHERE vault = $vault")
        .bind(("vault", access.vault_rid()))
        .await?
        .take(0)?;
    let mut tags: Vec<TagCount> = rows
        .into_iter()
        .filter(|r| r.count > 0)
        .map(|r| TagCount {
            name: r.name,
            count: r.count,
        })
        .collect();
    tags.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(tags)
}
