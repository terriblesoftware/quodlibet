//! Blob records (per vault) and garbage collection of blob records and files.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, Utc};
use ql_core::block::{BlockContent, MediaClass};
use ql_core::ids::{BlobHash, VaultId};
use surrealdb::types::{RecordId, SurrealValue};

use crate::access::VaultAccess;
use crate::blobstore::{BlobStore, Ingested};
use crate::db::Db;
use crate::error::{Error, Result};
use crate::model::Blob;

/// Only the sweep deletes blobs, and only this long after they were last uploaded or
/// referenced by an idea: clients upload first and reference the blob afterwards, and undo in
/// an open editor can bring back media whose removal was already saved.
pub const GC_GRACE: Duration = Duration::days(7);

pub(super) fn blob_rid(vault: &VaultId, hash: &BlobHash) -> RecordId {
    // Array keys sort and compare structurally; [vault, hash] makes (vault, hash) unique.
    let key = surrealdb::types::Array::from(vec![
        surrealdb::types::Value::String(vault.as_str().to_owned()),
        surrealdb::types::Value::String(hash.as_str().to_owned()),
    ]);
    RecordId::new("blob", key)
}

/// Moves an ingested upload into the store and records it in the caller's vault.
pub async fn store(
    db: &Db,
    store: &BlobStore,
    access: &VaultAccess,
    ingested: Ingested,
) -> Result<Blob> {
    let blob = Blob {
        hash: ingested.hash.clone(),
        mime: ingested.mime.clone(),
        size: ingested.size,
    };
    let id = blob_rid(access.vault(), &blob.hash);
    let _guard = store.lock().await;
    store.commit(ingested).await?;
    let existing: Option<Blob> = db
        .query("SELECT hash, mime, size FROM $id")
        .bind(("id", id.clone()))
        .await?
        .take(0)?;
    match existing {
        Some(existing) => {
            // Bytes first stored as opaque data can turn out to be media.
            let mime = match MediaClass::of_mime(&existing.mime) {
                MediaClass::Data => blob.mime,
                _ => existing.mime,
            };
            db.query("UPDATE $id SET uploaded_at = time::now(), mime = $mime")
                .bind(("id", id))
                .bind(("mime", mime.clone()))
                .await?
                .check()?;
            Ok(Blob { mime, ..existing })
        }
        None => {
            db.query("CREATE $id CONTENT { vault: $vault, hash: $hash, mime: $mime, size: $size }")
                .bind(("id", id))
                .bind(("vault", access.vault_rid()))
                .bind(("hash", blob.hash.clone()))
                .bind(("mime", blob.mime.clone()))
                .bind(("size", blob.size))
                .await?
                .check()?;
            Ok(blob)
        }
    }
}

/// Restarts the grace period of a blob that is about to be used. False if the vault doesn't
/// have it.
pub async fn touch(db: &Db, access: &VaultAccess, hash: &BlobHash) -> Result<bool> {
    let touched: Option<Blob> = db
        .query("UPDATE $id SET uploaded_at = time::now() RETURN hash, mime, size")
        .bind(("id", blob_rid(access.vault(), hash)))
        .await?
        .take(0)?;
    Ok(touched.is_some())
}

pub async fn get(db: &Db, access: &VaultAccess, hash: &BlobHash) -> Result<Option<Blob>> {
    Ok(db
        .query("SELECT hash, mime, size FROM $id")
        .bind(("id", blob_rid(access.vault(), hash)))
        .await?
        .take(0)?)
}

/// Validates `contents`, and checks that every blob they reference exists in the vault with
/// the right media class.
pub async fn check_contents(
    db: &Db,
    access: &VaultAccess,
    contents: impl IntoIterator<Item = &BlockContent>,
) -> Result<()> {
    let mut refs = vec![];
    for content in contents {
        content.validate().map_err(Error::invalid)?;
        refs.extend(content.blob_refs());
    }
    if refs.is_empty() {
        return Ok(());
    }
    let ids: HashSet<&BlobHash> = refs.iter().map(|r| r.hash).collect();
    let ids: Vec<RecordId> = ids
        .into_iter()
        .map(|hash| blob_rid(access.vault(), hash))
        .collect();
    let blobs: Vec<Blob> = db
        .query("SELECT hash, mime, size FROM $ids")
        .bind(("ids", ids))
        .await?
        .take(0)?;
    let mimes: HashMap<&BlobHash, &str> =
        blobs.iter().map(|b| (&b.hash, b.mime.as_str())).collect();
    for r in refs {
        let mime = mimes
            .get(r.hash)
            .ok_or_else(|| Error::invalid(format!("unknown blob {}", r.hash)))?;
        if !r.required_class.accepts(MediaClass::of_mime(mime)) {
            return Err(Error::invalid(format!(
                "blob {} is {mime} but a {:?} blob is required",
                r.hash, r.required_class
            )));
        }
    }
    Ok(())
}

#[derive(SurrealValue)]
struct BlobRow {
    vault: VaultId,
    hash: BlobHash,
    uploaded_at: DateTime<Utc>,
}

#[derive(SurrealValue)]
struct BlockBlobsRow {
    vault: VaultId,
    blobs: Vec<BlobHash>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct SweepReport {
    pub records: usize,
    pub files: usize,
    pub tmp_files: usize,
}

/// Full sweep over every vault: unreferenced blob records, unrecorded files, stale temp files.
pub async fn sweep(db: &Db, store: &BlobStore) -> Result<SweepReport> {
    let mut report = SweepReport::default();
    let _guard = store.lock().await;

    let mut res = db
        .query("SELECT record::id(vault) AS vault, hash, uploaded_at FROM blob")
        .query("SELECT record::id(vault) AS vault, blobs FROM block")
        .await?;
    let blobs: Vec<BlobRow> = res.take(0)?;
    let blocks: Vec<BlockBlobsRow> = res.take(1)?;
    let referenced: HashSet<(VaultId, BlobHash)> = blocks
        .into_iter()
        .flat_map(|b| b.blobs.into_iter().map(move |h| (b.vault.clone(), h)))
        .collect();

    let cutoff = Utc::now() - GC_GRACE;
    let mut recorded: HashSet<BlobHash> = HashSet::new();
    for b in blobs {
        if referenced.contains(&(b.vault.clone(), b.hash.clone())) || b.uploaded_at > cutoff {
            recorded.insert(b.hash);
            continue;
        }
        db.query("DELETE $id")
            .bind(("id", blob_rid(&b.vault, &b.hash)))
            .await?
            .check()?;
        report.records += 1;
    }

    // Files on disk without any record (e.g. a crash between writing the file and the record).
    for file in walk_files(store.blobs_root()).await? {
        let Some(hash) = file
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.parse::<BlobHash>().ok())
        else {
            continue;
        };
        if recorded.contains(&hash) {
            continue;
        }
        let young = tokio::fs::metadata(&file)
            .await?
            .modified()
            .ok()
            .and_then(|m| m.elapsed().ok())
            .is_some_and(|age| age < GC_GRACE.to_std().unwrap_or_default());
        if !young {
            store.remove(&hash).await?;
            report.files += 1;
        }
    }

    report.tmp_files = store
        .sweep_tmp(std::time::Duration::from_secs(24 * 3600))
        .await?;
    Ok(report)
}

async fn walk_files(root: &std::path::Path) -> Result<Vec<std::path::PathBuf>> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let mut entries = tokio::fs::read_dir(&dir).await?;
        while let Some(e) = entries.next_entry().await? {
            let ft = e.file_type().await?;
            if ft.is_dir() {
                stack.push(e.path());
            } else if ft.is_file() {
                out.push(e.path());
            }
        }
    }
    Ok(out)
}
