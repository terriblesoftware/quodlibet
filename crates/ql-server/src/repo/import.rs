//! Brings ideas back from an archive made by [`export`](super::export).
//!
//! Ideas keep their ids, so importing twice (or after an interruption) adds only what isn't
//! there yet, and nothing that exists is ever changed.

use std::collections::{BTreeSet, HashMap};
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;
use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use futures_util::Stream;
use ql_core::block::BlockContent;
use ql_core::ids::{BlobHash, IdeaId, VaultId};
use tokio::sync::mpsc;
use zip::ZipArchive;

use crate::access::VaultAccess;
use crate::error::{Error, Result};
use crate::model::ImportReport;
use crate::repo::export::{FORMAT_VERSION, MANIFEST, Manifest, file_key};
use crate::repo::ideas::{self, Presence};
use crate::repo::{Data, blobs};

/// Imports the archive at `path`. `max_file_bytes` is the usual limit for one uploaded file.
pub async fn import(
    data: &Data,
    access: &VaultAccess,
    path: &Path,
    max_file_bytes: u64,
) -> Result<ImportReport> {
    let owned = path.to_owned();
    let (archive, manifest) = blocking(move || Archive::open(&owned)).await?;
    // Look at everything before writing anything.
    for idea in &manifest.ideas {
        ideas::check_tags(&idea.tags)?;
        for block in &idea.blocks {
            block.validate().map_err(Error::invalid)?;
        }
    }

    let mut report = ImportReport::default();
    let mut presence = ideas::presence(data, access, manifest.ideas.iter().map(|i| &i.id)).await?;
    let mut available: HashMap<BlobHash, bool> = HashMap::new();
    for mut idea in manifest.ideas {
        match presence.remove(&idea.id) {
            Some(Presence::Here) => {
                report.existing += 1;
                continue;
            }
            Some(Presence::InTrash) => {
                report.in_trash += 1;
                continue;
            }
            Some(Presence::ElsewhereAs(id)) => idea.id = id,
            None => {}
        }
        for hash in idea.blocks.iter().flat_map(|b| b.blob_refs()) {
            let hash = hash.hash;
            if available.contains_key(hash) {
                continue;
            }
            let mime = manifest.blobs.get(hash).map(String::as_str);
            let ok = blobs::touch(&data.db, access, hash).await?
                || fetch(data, access, &archive, hash, mime, max_file_bytes).await?;
            available.insert(hash.clone(), ok);
        }
        let has = |hash: &BlobHash| available.get(hash) == Some(&true);
        idea.blocks.retain_mut(|block| {
            let found = drop_missing(block, has);
            report.missing_files += u32::from(!found);
            found
        });
        ideas::insert(data, access, idea).await?;
        report.imported += 1;
    }
    Ok(report)
}

/// Stores one file of the archive in the vault. False if the archive doesn't have it.
async fn fetch(
    data: &Data,
    access: &VaultAccess,
    archive: &Archive,
    hash: &BlobHash,
    mime: Option<&str>,
    max_bytes: u64,
) -> Result<bool> {
    let Some(content) = archive.read(hash) else {
        return Ok(false);
    };
    let mime = mime.unwrap_or("application/octet-stream");
    let ingested = data
        .blobs
        .ingest(mime, max_bytes, Box::pin(content))
        .await
        .map_err(|e| match e {
            Error::Internal(e) => Error::Internal(e),
            e => Error::invalid(format!("file {} in the archive: {e}", file_key(hash))),
        })?;
    if ingested.hash != *hash {
        return Err(Error::invalid(format!(
            "file {} in the archive is damaged",
            file_key(hash)
        )));
    }
    blobs::store(&data.db, &data.blobs, access, ingested).await?;
    Ok(true)
}

/// Does without previews that are missing. False if the content itself is missing.
fn drop_missing(block: &mut BlockContent, has: impl Fn(&BlobHash) -> bool) -> bool {
    let (blob, preview) = match block {
        BlockContent::Text { .. } => return true,
        BlockContent::Image { blob, thumb, .. } => (blob, Some(thumb)),
        BlockContent::Audio { blob, peaks, .. } => (blob, Some(peaks)),
        BlockContent::Video { blob, poster, .. } => (blob, Some(poster)),
        BlockContent::File { blob, .. } => (blob, None),
    };
    if let Some(preview) = preview {
        preview.take_if(|hash| !has(hash));
    }
    has(blob)
}

/// The id an idea gets when its own is taken in a vault the caller may not know about: at the
/// same place in time, and the same one whenever the import is repeated.
pub(super) fn substitute_id(vault: &VaultId, id: &IdeaId) -> IdeaId {
    let ulid: ulid::Ulid = id.as_str().parse().expect("ids are ULIDs");
    let hash = blake3::hash(format!("{vault}/{id}").as_bytes());
    let mut random = [0; 16];
    random.copy_from_slice(&hash.as_bytes()[..16]);
    ulid::Ulid::from_parts(ulid.timestamp_ms(), u128::from_be_bytes(random))
        .to_string()
        .parse()
        .expect("a ULID is a valid id")
}

struct Archive {
    zip: Arc<Mutex<ZipArchive<BufReader<File>>>>,
    /// Where the file with each [`file_key`] is. (Not looked up by path: names can change
    /// slightly when an archive is unpacked and packed again.)
    files: HashMap<String, usize>,
}

impl Archive {
    fn open(path: &Path) -> Result<(Self, Manifest)> {
        let mut zip = ZipArchive::new(BufReader::new(File::open(path)?))
            .map_err(|e| Error::invalid(format!("this isn't a readable ZIP file: {e}")))?;
        let names: Vec<String> = zip.file_names().map(str::to_owned).collect();
        // Unpacked and packed again, everything can end up inside a folder.
        let root = names
            .iter()
            .filter_map(|n| n.strip_suffix(MANIFEST))
            .filter(|root| root.is_empty() || root.ends_with('/'))
            .min_by_key(|root| root.len())
            .ok_or_else(|| {
                Error::invalid(format!(
                    "this isn't an export that can be imported: it has no {MANIFEST}"
                ))
            })?
            .to_owned();

        let bad = |e: &dyn std::fmt::Display| Error::invalid(format!("{MANIFEST}: {e}"));
        let file = zip
            .by_name(&format!("{root}{MANIFEST}"))
            .map_err(|e| bad(&e))?;
        let value: serde_json::Value =
            serde_json::from_reader(BufReader::new(file)).map_err(|e| bad(&e))?;
        // Checked first: other versions may not have the same fields.
        if value["version"] != FORMAT_VERSION {
            return Err(Error::invalid(
                "this export was made by a different version of Quodlibet",
            ));
        }
        let manifest: Manifest = serde_json::from_value(value).map_err(|e| bad(&e))?;
        let ids: BTreeSet<&IdeaId> = manifest.ideas.iter().map(|i| &i.id).collect();
        if ids.len() != manifest.ideas.len() {
            return Err(bad(&"the same idea is in it twice"));
        }

        let mut files = HashMap::new();
        for name in names.iter().filter(|n| !n.ends_with('/')) {
            let key = name
                .strip_prefix(&root)
                .and_then(|n| n.strip_prefix("files/"))
                .and_then(|n| n.split(['/', '.']).next());
            if let (Some(key), Some(index)) = (key, zip.index_for_name(name)) {
                files.insert(key.to_owned(), index);
            }
        }
        let zip = Arc::new(Mutex::new(zip));
        Ok((Self { zip, files }, manifest))
    }

    /// Streams the content of a file, if the archive has it.
    fn read(
        &self,
        hash: &BlobHash,
    ) -> Option<impl Stream<Item = std::io::Result<Bytes>> + Send + use<>> {
        let index = *self.files.get(file_key(hash))?;
        let zip = self.zip.clone();
        let (tx, rx) = mpsc::channel(4);
        tokio::task::spawn_blocking(move || {
            let copy = || -> std::io::Result<()> {
                let mut zip = zip
                    .lock()
                    .map_err(|_| std::io::Error::other("reading the archive failed before"))?;
                let mut file = zip.by_index(index).map_err(std::io::Error::other)?;
                let mut buf = vec![0; 256 << 10];
                loop {
                    let n = file.read(&mut buf)?;
                    // A closed channel: the receiver gave up on this file.
                    if n == 0
                        || tx
                            .blocking_send(Ok(Bytes::copy_from_slice(&buf[..n])))
                            .is_err()
                    {
                        return Ok(());
                    }
                }
            };
            if let Err(e) = copy() {
                let _ = tx.blocking_send(Err(e));
            }
        });
        Some(futures_util::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|chunk| (chunk, rx))
        }))
    }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| Error::Internal(e.into()))?
}
