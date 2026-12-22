//! Database connection and schema migrations.

use std::path::Path;

use anyhow::Context;
use surrealdb::Surreal;
use surrealdb::engine::local::{Mem, SurrealKv};
use surrealdb::types::{RecordId, SurrealValue};

pub type Db = Surreal<surrealdb::engine::local::Db>;

const NAMESPACE: &str = "quodlibet";
const DATABASE: &str = "quodlibet";

struct Migration {
    version: i64,
    name: &'static str,
    sql: &'static str,
}

/// Append-only. Never edit an applied migration; add a new one.
const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "init",
        sql: include_str!("../../migrations/0001_init.surql"),
    },
    Migration {
        version: 2,
        name: "no_titles",
        sql: include_str!("../../migrations/0002_no_titles.surql"),
    },
    Migration {
        version: 3,
        name: "file_blocks",
        sql: include_str!("../../migrations/0003_file_blocks.surql"),
    },
    Migration {
        version: 4,
        name: "trash_and_thumbs",
        sql: include_str!("../../migrations/0004_trash_and_thumbs.surql"),
    },
];

/// Opens (or creates) the on-disk database and brings its schema up to date.
pub async fn open(path: &Path) -> anyhow::Result<Db> {
    let db = Surreal::new::<SurrealKv>(path.to_path_buf())
        .await
        .with_context(|| format!("opening database at {}", path.display()))?;
    init(db).await
}

/// An in-memory database with the full schema, for tests.
pub async fn open_memory() -> anyhow::Result<Db> {
    let db = Surreal::new::<Mem>(()).await?;
    init(db).await
}

async fn init(db: Db) -> anyhow::Result<Db> {
    db.use_ns(NAMESPACE).use_db(DATABASE).await?;
    migrate(&db, MIGRATIONS).await?;
    Ok(db)
}

#[derive(SurrealValue)]
struct Applied {
    version: i64,
}

async fn migrate(db: &Db, migrations: &[Migration]) -> anyhow::Result<()> {
    db.query(
        "DEFINE TABLE IF NOT EXISTS migration SCHEMAFULL;
         DEFINE FIELD IF NOT EXISTS version    ON migration TYPE int;
         DEFINE FIELD IF NOT EXISTS name       ON migration TYPE string;
         DEFINE FIELD IF NOT EXISTS applied_at ON migration TYPE datetime DEFAULT time::now();",
    )
    .await?
    .check()?;

    let applied: Vec<Applied> = db.query("SELECT version FROM migration").await?.take(0)?;
    let current = applied.iter().map(|m| m.version).max().unwrap_or(0);

    for m in migrations.iter().filter(|m| m.version > current) {
        tracing::info!(version = m.version, name = m.name, "applying migration");
        db.query("BEGIN TRANSACTION")
            .query(m.sql)
            .query("CREATE $id CONTENT { version: $version, name: $name }")
            .query("COMMIT TRANSACTION")
            .bind(("id", RecordId::new("migration", m.version)))
            .bind(("version", m.version))
            .bind(("name", m.name))
            .await?
            .check()
            .with_context(|| format!("migration {} ({})", m.version, m.name))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn migrations_apply_and_are_idempotent() {
        let db = open_memory().await.unwrap();
        migrate(&db, MIGRATIONS).await.unwrap();
        let applied: Vec<Applied> = db
            .query("SELECT version FROM migration")
            .await
            .unwrap()
            .take(0)
            .unwrap();
        assert_eq!(applied.len(), MIGRATIONS.len());
    }

    /// Images stored before thumbnails existed still load, and can still be changed.
    #[tokio::test]
    async fn old_image_blocks_survive_the_thumbnail_migration() {
        use ql_core::block::BlockContent;
        #[derive(SurrealValue)]
        struct Row {
            content: BlockContent,
        }
        let db: Db = Surreal::new::<Mem>(()).await.unwrap();
        db.use_ns(NAMESPACE).use_db(DATABASE).await.unwrap();
        migrate(&db, &MIGRATIONS[..3]).await.unwrap();
        db.query(
            "CREATE block:b CONTENT { vault: vault:v, idea: idea:i, content:
                { kind: 'image', blob: string::repeat('a', 64), width: 2, height: 3 } }",
        )
        .await
        .unwrap()
        .check()
        .unwrap();
        migrate(&db, MIGRATIONS).await.unwrap();
        let row: Option<Row> = db
            .query("UPDATE block:b SET updated_at = time::now()")
            .await
            .unwrap()
            .take(0)
            .unwrap();
        assert!(matches!(
            row.unwrap().content,
            BlockContent::Image {
                thumb: None,
                width: 2,
                ..
            }
        ));
    }
}
