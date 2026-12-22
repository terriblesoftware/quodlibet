//! The whole vault as a ZIP of plain files, for backups and for leaving: one Markdown file per
//! idea (tags and dates in its front matter) that links to its media in `files/`. The Markdown
//! is for people and other programs; [`import`](super::import) reads the [`Manifest`] instead,
//! which has everything exactly.

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::io::{BufWriter, Write};
use std::path::PathBuf;

use axum::body::Bytes;
use futures_util::Stream;
use ql_core::block::BlockContent;
use ql_core::ids::BlobHash;
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::access::VaultAccess;
use crate::error::Result;
use crate::model::{Idea, ListIdeasQuery};
use crate::repo::ideas::{self, NewIdea};
use crate::repo::{Data, blobs};

/// Where the [`Manifest`] is in the archive.
pub const MANIFEST: &str = "quodlibet.json";
/// Change this when older versions couldn't read a new manifest correctly.
pub const FORMAT_VERSION: u32 = 1;

#[derive(Serialize, Deserialize)]
pub struct Manifest {
    pub version: u32,
    pub ideas: Vec<NewIdea>,
    /// The MIME type of every blob, previews included. Blob `h` is the file in `files/` whose
    /// name starts with [`file_key`]`(h)`.
    pub blobs: BTreeMap<BlobHash, String>,
}

/// Names a blob in the archive: short enough to read, long enough to be unique.
pub fn file_key(hash: &BlobHash) -> &str {
    &hash.as_str()[..16]
}

type Chunk = std::io::Result<Bytes>;

/// A file of the archive: where it goes, and the blob it comes from.
type Files = HashMap<String, PathBuf>;

/// Streams the archive while it is being written, so it is never held in memory or on disk.
/// If something fails halfway, the stream ends with an error and the download fails.
pub async fn stream(
    data: &Data,
    access: &VaultAccess,
) -> Result<impl Stream<Item = Chunk> + use<>> {
    let mut documents: Vec<(String, String)> = vec![];
    let mut manifest = Manifest {
        version: FORMAT_VERSION,
        ideas: vec![],
        blobs: BTreeMap::new(),
    };
    let mut files = Files::new();
    let mut query = ListIdeasQuery {
        q: String::new(),
        cursor: None,
        limit: Some(200),
    };
    loop {
        let page = ideas::list_full(data, access, &query).await?;
        for idea in page.items {
            for blob in idea.blocks.iter().flat_map(|b| b.content.blob_refs()) {
                let hash = blob.hash;
                if !manifest.blobs.contains_key(hash) {
                    let record = blobs::get(&data.db, access, hash).await?;
                    let mime = record.map(|b| b.mime).unwrap_or_default();
                    manifest.blobs.insert(hash.clone(), mime);
                }
            }
            documents.push(document(data, &idea, &manifest.blobs, &mut files));
            manifest.ideas.push(NewIdea {
                id: idea.id,
                created_at: idea.created_at,
                updated_at: idea.updated_at,
                tags: idea.tags,
                blocks: idea.blocks.into_iter().map(|b| b.content).collect(),
            });
        }
        query.cursor = page.next_cursor;
        if query.cursor.is_none() {
            break;
        }
    }

    let (tx, rx) = mpsc::channel::<Chunk>(4);
    tokio::task::spawn_blocking(move || {
        let out = BufWriter::with_capacity(256 << 10, ChannelWriter(tx.clone()));
        if let Err(e) = write_archive(out, &manifest, documents, files) {
            // A closed channel is just a cancelled download.
            if tx
                .blocking_send(Err(std::io::Error::other(e.to_string())))
                .is_ok()
            {
                tracing::error!("export failed: {e:#}");
            }
        }
    });
    Ok(futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|chunk| (chunk, rx))
    }))
}

struct ChannelWriter(mpsc::Sender<Chunk>);

impl Write for ChannelWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0
            .blocking_send(Ok(Bytes::copy_from_slice(buf)))
            .map_err(|_| std::io::ErrorKind::BrokenPipe)?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn write_archive(
    out: impl Write,
    manifest: &Manifest,
    documents: Vec<(String, String)>,
    files: Files,
) -> anyhow::Result<()> {
    // Stored, not deflated: nearly all of it is media, which is compressed already.
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .large_file(true);
    let mut zip = ZipWriter::new_stream(out);
    zip.start_file(MANIFEST, options)?;
    serde_json::to_writer_pretty(&mut zip, manifest)?;
    for (path, markdown) in documents {
        zip.start_file(path, options)?;
        zip.write_all(markdown.as_bytes())?;
    }
    let mut missing = String::new();
    for (path, source) in files {
        match std::fs::File::open(&source) {
            Ok(mut file) => {
                zip.start_file(path, options)?;
                std::io::copy(&mut file, &mut zip)?;
            }
            // Don't refuse to back up everything else, but don't hide it either.
            Err(e) => {
                tracing::error!("export: {}: {e}", source.display());
                writeln!(missing, "{path}: {e}")?;
            }
        }
    }
    if !missing.is_empty() {
        zip.start_file("MISSING-FILES.txt", options)?;
        zip.write_all(missing.as_bytes())?;
    }
    zip.finish()?.into_inner().flush()?;
    Ok(())
}

/// One idea as `(path, markdown)`; the files it links to are added to `files`.
fn document(
    data: &Data,
    idea: &Idea,
    mimes: &BTreeMap<BlobHash, String>,
    files: &mut Files,
) -> (String, String) {
    let mut parts: Vec<String> = vec![];
    let plain_path = |blob: &BlobHash| {
        let mime = mimes.get(blob).map_or("", String::as_str);
        format!("files/{}.{}", file_key(blob), extension(mime))
    };
    for block in &idea.blocks {
        // Previews (thumbnails, waveforms) aren't linked, but make the import complete.
        for blob in block.content.blob_refs().into_iter().skip(1) {
            files.insert(plain_path(blob.hash), data.blobs.path_of(blob.hash));
        }
        let (blob, name) = match &block.content {
            BlockContent::Text { markdown } => {
                parts.push(markdown.clone());
                continue;
            }
            BlockContent::Image { blob, .. } => (blob, None),
            BlockContent::Audio { blob, .. } => (blob, Some("audio")),
            BlockContent::Video { blob, .. } => (blob, Some("video")),
            BlockContent::File { blob, name, .. } => (blob, Some(name.as_str())),
        };
        let path = match &block.content {
            BlockContent::File { name, .. } => format!("files/{}/{name}", file_key(blob)),
            _ => plain_path(blob),
        };
        let target = link_target(&path);
        parts.push(match name {
            None => format!("![](<../{target}>)"),
            Some(name) => format!("[{}](<../{target}>)", name.replace(['[', ']'], "")),
        });
        files.insert(path, data.blobs.path_of(blob));
    }
    let tags: Vec<&str> = idea.tags.iter().map(|t| t.as_str()).collect();
    let markdown = format!(
        "---\ntags: [{}]\ncreated: {}\nupdated: {}\n---\n\n{}\n",
        tags.join(", "),
        idea.created_at.to_rfc3339(),
        idea.updated_at.to_rfc3339(),
        parts.join("\n\n")
    );
    let path = format!(
        "ideas/{}-{}.md",
        idea.created_at.format("%Y-%m-%d"),
        idea.id
    );
    (path, markdown)
}

/// Escapes what would end a `<…>` link target or be decoded by a Markdown reader.
fn link_target(path: &str) -> String {
    path.replace('%', "%25")
        .replace('<', "%3C")
        .replace('>', "%3E")
}

fn extension(mime: &str) -> &str {
    match mime {
        "image/jpeg" => "jpg",
        "audio/mpeg" => "mp3",
        "audio/mp4" | "audio/x-m4a" => "m4a",
        "audio/webm" => "weba",
        "audio/wav" | "audio/x-wav" | "audio/vnd.wave" => "wav",
        "video/quicktime" => "mov",
        "video/x-matroska" => "mkv",
        _ => mime
            .split_once('/')
            .map(|(_, sub)| sub)
            .filter(|sub| !sub.is_empty() && sub.chars().all(|c| c.is_ascii_alphanumeric()))
            .unwrap_or("bin"),
    }
}
