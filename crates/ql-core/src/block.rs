//! Block content: the typed payload of a single block inside an idea.

use serde::{Deserialize, Serialize};

use crate::ids::BlobHash;

/// The coarse media class of a blob, derived from its MIME type. A block of a given kind
/// may only reference blobs of the matching class.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(
    feature = "surreal",
    derive(surrealdb_types::SurrealValue),
    surreal(crate = "surrealdb_types", rename_all = "snake_case")
)]
pub enum MediaClass {
    Image,
    Audio,
    Video,
    /// Anything else (e.g. waveform peaks data). Never the primary blob of a media block.
    Data,
}

impl MediaClass {
    pub fn of_mime(mime: &str) -> Self {
        let essence = mime.split(';').next().unwrap_or("").trim();
        match essence.split('/').next() {
            Some("image") => Self::Image,
            Some("audio") => Self::Audio,
            Some("video") => Self::Video,
            _ => Self::Data,
        }
    }

    /// Whether content of class `other` can stand in for this class. Audio and video share
    /// containers (WebM, MP4, Ogg), so neither a MIME type nor magic bytes tell them apart
    /// reliably, and `Data` is opaque: anything will do.
    pub fn accepts(self, other: Self) -> bool {
        use MediaClass::{Audio, Data, Video};
        self == other || matches!((self, other), (Data, _) | (Audio, Video) | (Video, Audio))
    }
}

/// What a block contains. Media blocks reference immutable, content-addressed blobs.
///
/// Numeric invariants (non-zero dimensions and durations) are checked by
/// [`BlockContent::validate`], which every write path must call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
#[cfg_attr(
    feature = "surreal",
    derive(surrealdb_types::SurrealValue),
    surreal(crate = "surrealdb_types", tag = "kind", rename_all = "snake_case")
)]
pub enum BlockContent {
    Text {
        markdown: String,
    },
    Image {
        blob: BlobHash,
        #[schema(minimum = 1)]
        width: u32,
        #[schema(minimum = 1)]
        height: u32,
        /// A small version for the board, when the image is much larger than a card.
        thumb: Option<BlobHash>,
    },
    Audio {
        blob: BlobHash,
        #[schema(minimum = 1)]
        duration_ms: u64,
        /// Precomputed waveform peaks (see the web client's `media/peaks.ts` for the format).
        peaks: Option<BlobHash>,
    },
    Video {
        blob: BlobHash,
        #[schema(minimum = 1)]
        duration_ms: u64,
        #[schema(minimum = 1)]
        width: u32,
        #[schema(minimum = 1)]
        height: u32,
        poster: Option<BlobHash>,
    },
    /// Any file, kept as opaque bytes and offered for download (text is previewed by the
    /// client). `name` and `mime` are what the file was called and claimed to be when added;
    /// the server never interprets the bytes.
    File {
        blob: BlobHash,
        name: String,
        mime: String,
        size: u64,
    },
}

/// The kind of a block, without its payload.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum BlockKind {
    Text,
    Image,
    Audio,
    Video,
    File,
}

impl BlockKind {
    pub const ALL: [Self; 5] = [
        Self::Text,
        Self::Image,
        Self::Audio,
        Self::Video,
        Self::File,
    ];

    /// The name used in JSON, in the database and in queries (`has:audio`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Image => "image",
            Self::Audio => "audio",
            Self::Video => "video",
            Self::File => "file",
        }
    }
}

/// A blob referenced by a block, along with the media class it is required to have.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlobRef<'a> {
    pub hash: &'a BlobHash,
    pub required_class: MediaClass,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ContentError {
    #[error("{field} must be greater than zero")]
    Zero { field: &'static str },
    #[error("text block exceeds {max} bytes")]
    TextTooLong { max: usize },
    #[error("file name must be 1 to {max} characters without control characters or slashes")]
    BadFileName { max: usize },
    #[error("file type is too long")]
    BadFileMime,
}

impl BlockContent {
    pub const MAX_TEXT_BYTES: usize = 1 << 20;
    pub const MAX_FILE_NAME_CHARS: usize = 255;

    pub fn kind(&self) -> BlockKind {
        match self {
            Self::Text { .. } => BlockKind::Text,
            Self::Image { .. } => BlockKind::Image,
            Self::Audio { .. } => BlockKind::Audio,
            Self::Video { .. } => BlockKind::Video,
            Self::File { .. } => BlockKind::File,
        }
    }

    pub fn validate(&self) -> Result<(), ContentError> {
        fn nz(v: u64, field: &'static str) -> Result<(), ContentError> {
            if v == 0 {
                Err(ContentError::Zero { field })
            } else {
                Ok(())
            }
        }
        match self {
            Self::Text { markdown } => {
                if markdown.len() > Self::MAX_TEXT_BYTES {
                    return Err(ContentError::TextTooLong {
                        max: Self::MAX_TEXT_BYTES,
                    });
                }
                Ok(())
            }
            Self::Image { width, height, .. } => {
                nz((*width).into(), "width")?;
                nz((*height).into(), "height")
            }
            Self::Audio { duration_ms, .. } => nz(*duration_ms, "duration_ms"),
            Self::Video {
                duration_ms,
                width,
                height,
                ..
            } => {
                nz(*duration_ms, "duration_ms")?;
                nz((*width).into(), "width")?;
                nz((*height).into(), "height")
            }
            Self::File {
                name, mime, size, ..
            } => {
                let chars = name.chars().count();
                let clean = !name
                    .chars()
                    .any(|c| c.is_control() || c == '/' || c == '\\');
                if chars == 0
                    || chars > Self::MAX_FILE_NAME_CHARS
                    || !clean
                    || name.trim().is_empty()
                {
                    return Err(ContentError::BadFileName {
                        max: Self::MAX_FILE_NAME_CHARS,
                    });
                }
                if mime.len() > 255 || mime.chars().any(char::is_control) {
                    return Err(ContentError::BadFileMime);
                }
                nz(*size, "size")
            }
        }
    }

    /// Every blob this content references, with the media class each must have.
    pub fn blob_refs(&self) -> Vec<BlobRef<'_>> {
        fn refs<'a>(
            (blob, class): (&'a BlobHash, MediaClass),
            extra: Option<(&'a BlobHash, MediaClass)>,
        ) -> Vec<BlobRef<'a>> {
            [Some((blob, class)), extra]
                .into_iter()
                .flatten()
                .map(|(hash, required_class)| BlobRef {
                    hash,
                    required_class,
                })
                .collect()
        }
        use MediaClass::{Audio, Data, Image, Video};
        match self {
            Self::Text { .. } => vec![],
            Self::Image { blob, thumb, .. } => {
                refs((blob, Image), thumb.as_ref().map(|t| (t, Image)))
            }
            Self::Audio { blob, peaks, .. } => {
                refs((blob, Audio), peaks.as_ref().map(|p| (p, Data)))
            }
            Self::Video { blob, poster, .. } => {
                refs((blob, Video), poster.as_ref().map(|p| (p, Image)))
            }
            Self::File { blob, .. } => refs((blob, Data), None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_names() {
        let file = |name: &str| BlockContent::File {
            blob: BlobHash::from_bytes([2; 32]),
            name: name.into(),
            mime: "text/plain".into(),
            size: 3,
        };
        assert!(file("setlist v2 (final).txt").validate().is_ok());
        assert!(file("").validate().is_err());
        assert!(file("  ").validate().is_err());
        assert!(file("../etc/passwd").validate().is_err());
        assert!(file("a\nb").validate().is_err());
        assert!(file(&"x".repeat(256)).validate().is_err());
    }

    #[test]
    fn serde_shape() {
        let c: BlockContent = serde_json::from_str(r#"{"kind":"text","markdown":"hi"}"#).unwrap();
        assert_eq!(
            c,
            BlockContent::Text {
                markdown: "hi".into()
            }
        );
        assert!(
            serde_json::from_str::<BlockContent>(r#"{"kind":"text","markdown":"hi","x":1}"#)
                .is_err()
        );
        assert!(serde_json::from_str::<BlockContent>(r#"{"kind":"nope"}"#).is_err());
    }

    #[test]
    fn validation() {
        let h = BlobHash::from_bytes([1; 32]);
        assert!(
            BlockContent::Image {
                blob: h.clone(),
                width: 0,
                height: 1,
                thumb: None
            }
            .validate()
            .is_err()
        );
        assert!(
            BlockContent::Audio {
                blob: h,
                duration_ms: 10,
                peaks: None
            }
            .validate()
            .is_ok()
        );
    }

    #[test]
    fn media_class() {
        assert_eq!(
            MediaClass::of_mime("audio/ogg; codecs=opus"),
            MediaClass::Audio
        );
        assert_eq!(
            MediaClass::of_mime("application/octet-stream"),
            MediaClass::Data
        );
    }
}
