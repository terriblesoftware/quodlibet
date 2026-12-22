//! Tag names.

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

/// A normalized tag name.
///
/// Invariants (enforced on construction):
/// - 1..=64 characters after normalization
/// - lowercase (input is lowercased)
/// - only letters, digits and `-`, `_`, `.`, `/`, `:`
///
/// The character set deliberately excludes whitespace and the query operators
/// (`&`, `|`, `!`, `(`, `)`), so any valid tag can be written as `#tag` in a query.
#[derive(
    Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, utoipa::ToSchema,
)]
#[serde(try_from = "String", into = "String")]
#[schema(value_type = String, example = "melody")]
pub struct TagName(String);

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum TagNameError {
    #[error("tag name must not be empty")]
    Empty,
    #[error("tag name must be at most {max} characters")]
    TooLong { max: usize },
    #[error("tag name contains invalid character {0:?}")]
    InvalidChar(char),
}

impl TagName {
    pub const MAX_LEN: usize = 64;

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Whether this name means something else in a query (`has:audio`, `is:untagged`), so that
    /// no idea could be found by it. New tags must not be reserved. (Not an invariant of the
    /// type: tags from before these words existed must still load.)
    pub fn is_reserved(&self) -> bool {
        self.0.starts_with("has:") || self.0.starts_with("is:")
    }

    /// Whether `c` may appear in a tag name.
    pub fn is_tag_char(c: char) -> bool {
        c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':')
    }

    pub fn new(raw: &str) -> Result<Self, TagNameError> {
        let normalized = raw.trim().to_lowercase();
        if normalized.is_empty() {
            return Err(TagNameError::Empty);
        }
        if normalized.chars().count() > Self::MAX_LEN {
            return Err(TagNameError::TooLong { max: Self::MAX_LEN });
        }
        if let Some(c) = normalized.chars().find(|&c| !Self::is_tag_char(c)) {
            return Err(TagNameError::InvalidChar(c));
        }
        Ok(Self(normalized))
    }
}

impl FromStr for TagName {
    type Err = TagNameError;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::new(s)
    }
}

impl TryFrom<String> for TagName {
    type Error = TagNameError;
    fn try_from(s: String) -> Result<Self, Self::Error> {
        Self::new(&s)
    }
}

impl From<TagName> for String {
    fn from(t: TagName) -> String {
        t.0
    }
}

impl fmt::Display for TagName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes() {
        assert_eq!(TagName::new("  Melody ").unwrap().as_str(), "melody");
        assert_eq!(TagName::new("Sång/Vers").unwrap().as_str(), "sång/vers");
    }

    #[test]
    fn rejects() {
        assert_eq!(TagName::new("   "), Err(TagNameError::Empty));
        assert_eq!(TagName::new("a b"), Err(TagNameError::InvalidChar(' ')));
        assert_eq!(TagName::new("a&b"), Err(TagNameError::InvalidChar('&')));
        assert!(matches!(
            TagName::new(&"x".repeat(65)),
            Err(TagNameError::TooLong { .. })
        ));
    }
}
