//! Content-addressed blob files on disk.
//!
//! Layout: `<root>/blobs/<h[0..2]>/<h[2..4]>/<h>` where `h` is the BLAKE3 hex digest.
//! Uploads stream into `<root>/tmp` while being hashed, then are atomically renamed into
//! place (deduplicating on hash). The store knows nothing about vaults; the `blob` table
//! does, and [`BlobStore::lock`] serializes "file + record" changes between ingestion and GC.

use std::path::{Path, PathBuf};

use axum::body::Bytes;
use futures_util::{Stream, StreamExt};
use ql_core::block::MediaClass;
use ql_core::ids::BlobHash;
use tokio::io::AsyncWriteExt;
use tokio::sync::{Mutex, MutexGuard};

use crate::error::{Error, Result};

/// How many leading bytes are kept for magic-number sniffing.
const SNIFF_LEN: usize = 8192;

pub struct BlobStore {
    blobs: PathBuf,
    tmp: PathBuf,
    lock: Mutex<()>,
}

/// A fully received, hashed upload that is not yet in the store.
pub struct Ingested {
    pub hash: BlobHash,
    pub size: u64,
    pub mime: String,
    file: tempfile::TempPath,
}

impl BlobStore {
    pub async fn open(data_dir: &Path) -> Result<Self> {
        let blobs = data_dir.join("blobs");
        let tmp = data_dir.join("tmp");
        tokio::fs::create_dir_all(&blobs).await?;
        tokio::fs::create_dir_all(&tmp).await?;
        Ok(Self {
            blobs,
            tmp,
            lock: Mutex::new(()),
        })
    }

    pub fn blobs_root(&self) -> &Path {
        &self.blobs
    }

    pub fn path_of(&self, hash: &BlobHash) -> PathBuf {
        let h = hash.as_str();
        self.blobs.join(&h[0..2]).join(&h[2..4]).join(h)
    }

    /// Serializes record/file mutations between uploads and garbage collection.
    pub async fn lock(&self) -> MutexGuard<'_, ()> {
        self.lock.lock().await
    }

    /// Streams `body` to a temp file, hashing it, enforcing `max_bytes`, and checking that the
    /// bytes plausibly are what `declared_mime` claims.
    pub async fn ingest<S, E>(
        &self,
        declared_mime: &str,
        max_bytes: u64,
        mut body: S,
    ) -> Result<Ingested>
    where
        S: Stream<Item = Result<Bytes, E>> + Unpin,
        E: std::error::Error + Send + Sync + 'static,
    {
        let mime = normalize_mime(declared_mime)?;
        let named = tempfile::NamedTempFile::new_in(&self.tmp)?;
        let (std_file, path) = named.into_parts();
        let mut file = tokio::fs::File::from_std(std_file);
        let mut hasher = blake3::Hasher::new();
        let mut head = Vec::with_capacity(SNIFF_LEN);
        let mut size: u64 = 0;

        while let Some(chunk) = body.next().await {
            // The client went away or sent garbage; nothing is wrong on our side.
            let chunk = chunk.map_err(|e| Error::invalid(format!("incomplete data: {e}")))?;
            size += chunk.len() as u64;
            if size > max_bytes {
                return Err(Error::PayloadTooLarge);
            }
            if head.len() < SNIFF_LEN {
                let take = (SNIFF_LEN - head.len()).min(chunk.len());
                head.extend_from_slice(&chunk[..take]);
            }
            hasher.update(&chunk);
            file.write_all(&chunk).await?;
        }
        file.flush().await?;
        file.sync_all().await?;
        drop(file);

        if size == 0 {
            return Err(Error::invalid("empty upload"));
        }
        check_magic(&mime, &head)?;

        Ok(Ingested {
            hash: BlobHash::from_bytes(*hasher.finalize().as_bytes()),
            size,
            mime,
            file: path,
        })
    }

    /// Streams `body` to a temp file, which is deleted when dropped.
    pub async fn receive<S, E>(&self, mut body: S) -> Result<tempfile::TempPath>
    where
        S: Stream<Item = Result<Bytes, E>> + Unpin,
        E: std::error::Error,
    {
        let (file, path) = tempfile::NamedTempFile::new_in(&self.tmp)?.into_parts();
        let mut file = tokio::fs::File::from_std(file);
        while let Some(chunk) = body.next().await {
            let chunk = chunk.map_err(|e| Error::invalid(format!("incomplete data: {e}")))?;
            file.write_all(&chunk).await?;
        }
        file.flush().await?;
        Ok(path)
    }

    /// Moves an ingested upload into place. Idempotent: if the hash already exists the temp
    /// file is simply discarded. Call while holding [`BlobStore::lock`].
    pub async fn commit(&self, ingested: Ingested) -> Result<()> {
        let dest = self.path_of(&ingested.hash);
        if tokio::fs::try_exists(&dest).await? {
            return Ok(()); // the TempPath is deleted on drop
        }
        if let Some(parent) = dest.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        let tmp = ingested.file;
        tokio::task::spawn_blocking(move || tmp.persist(dest))
            .await
            .map_err(|e| Error::Internal(e.into()))?
            .map_err(|e| Error::Internal(anyhow::Error::new(e.error).context("persisting blob")))?;
        Ok(())
    }

    /// Removes a blob file. Call while holding [`BlobStore::lock`], after verifying that no
    /// `blob` record references the hash.
    pub async fn remove(&self, hash: &BlobHash) -> Result<()> {
        match tokio::fs::remove_file(self.path_of(hash)).await {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    /// Deletes leftover temp files older than `max_age` (from crashed or aborted uploads).
    pub async fn sweep_tmp(&self, max_age: std::time::Duration) -> Result<usize> {
        let mut removed = 0;
        let mut dir = tokio::fs::read_dir(&self.tmp).await?;
        while let Some(entry) = dir.next_entry().await? {
            let meta = entry.metadata().await?;
            let old = meta
                .modified()
                .ok()
                .and_then(|m| m.elapsed().ok())
                .is_some_and(|age| age > max_age);
            if meta.is_file() && old {
                tokio::fs::remove_file(entry.path()).await?;
                removed += 1;
            }
        }
        Ok(removed)
    }
}

/// Reduces a Content-Type to its lowercase essence (`type/subtype`) and rejects types that
/// are never stored.
fn normalize_mime(raw: &str) -> Result<String> {
    let parsed: mime::Mime = raw
        .parse()
        .map_err(|_| Error::UnsupportedMediaType(format!("invalid content type {raw:?}")))?;
    let essence = parsed.essence_str().to_ascii_lowercase();
    // SVG and HTML can carry scripts; there is no reason to store them as media.
    if essence == "image/svg+xml" || essence.starts_with("text/html") {
        return Err(Error::UnsupportedMediaType(format!(
            "{essence} is not allowed"
        )));
    }
    Ok(essence)
}

/// Verifies that the leading bytes are consistent with the declared media class.
///
/// See [`MediaClass::accepts`] for what counts as consistent. `Data` is not sniffed.
fn check_magic(declared: &str, head: &[u8]) -> Result<()> {
    let declared_class = MediaClass::of_mime(declared);
    if declared_class == MediaClass::Data {
        return Ok(());
    }
    let Some(detected) = infer::get(head) else {
        return Err(Error::UnsupportedMediaType(format!(
            "content does not look like {declared}"
        )));
    };
    let detected_class = MediaClass::of_mime(detected.mime_type());
    if !declared_class.accepts(detected_class) {
        return Err(Error::UnsupportedMediaType(format!(
            "declared {declared} but content looks like {}",
            detected.mime_type()
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG_HEAD: &[u8] = &[
        0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D, b'I', b'H', b'D', b'R',
    ];

    fn body(
        chunks: Vec<&'static [u8]>,
    ) -> impl Stream<Item = Result<Bytes, std::io::Error>> + Unpin {
        futures_util::stream::iter(chunks.into_iter().map(|c| Ok(Bytes::from_static(c))))
    }

    #[tokio::test]
    async fn ingest_commit_dedup() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).await.unwrap();
        let a = store
            .ingest("image/png", 1 << 20, body(vec![PNG_HEAD, b"rest"]))
            .await
            .unwrap();
        let b = store
            .ingest("image/png; foo=bar", 1 << 20, body(vec![PNG_HEAD, b"rest"]))
            .await
            .unwrap();
        assert_eq!(a.hash, b.hash);
        assert_eq!(a.mime, "image/png");
        let hash = a.hash.clone();
        store.commit(a).await.unwrap();
        store.commit(b).await.unwrap();
        let bytes = tokio::fs::read(store.path_of(&hash)).await.unwrap();
        assert_eq!(bytes.len(), PNG_HEAD.len() + 4);
        // Both temp files are gone.
        assert_eq!(
            std::fs::read_dir(dir.path().join("tmp")).unwrap().count(),
            0
        );
    }

    #[tokio::test]
    async fn rejects_mismatched_and_oversized() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).await.unwrap();
        assert!(matches!(
            store
                .ingest("audio/mpeg", 1 << 20, body(vec![PNG_HEAD]))
                .await,
            Err(Error::UnsupportedMediaType(_))
        ));
        assert!(matches!(
            store
                .ingest("image/png", 1 << 20, body(vec![b"plain text"]))
                .await,
            Err(Error::UnsupportedMediaType(_))
        ));
        assert!(matches!(
            store
                .ingest("image/svg+xml", 1 << 20, body(vec![b"<svg/>"]))
                .await,
            Err(Error::UnsupportedMediaType(_))
        ));
        assert!(matches!(
            store.ingest("image/png", 8, body(vec![PNG_HEAD])).await,
            Err(Error::PayloadTooLarge)
        ));
        assert!(
            store
                .ingest("application/octet-stream", 1 << 20, body(vec![b"\x00\x01"]))
                .await
                .is_ok()
        );
    }
}
