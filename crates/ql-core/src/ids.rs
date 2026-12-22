//! Strongly typed identifiers.
//!
//! Every identifier is a validated newtype, so an `IdeaId` can never be passed where a
//! `BlockId` is expected, and a malformed value is rejected at the boundary (serde
//! deserialization goes through the same validation as [`std::str::FromStr`]).

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum IdError {
    #[error("invalid {kind}: {reason}")]
    Invalid {
        kind: &'static str,
        reason: &'static str,
    },
}

/// Record keys are ULIDs: 26 chars of Crockford base32. They are lexicographically sortable
/// by creation time, which makes cursor pagination trivial.
fn validate_ulid(kind: &'static str, s: &str) -> Result<(), IdError> {
    const ALPHABET: &str = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    if s.len() != 26 {
        return Err(IdError::Invalid {
            kind,
            reason: "must be 26 characters",
        });
    }
    if !s.chars().all(|c| ALPHABET.contains(c)) {
        return Err(IdError::Invalid {
            kind,
            reason: "must be Crockford base32 (uppercase)",
        });
    }
    // The first char encodes the top 3 bits of a 48-bit timestamp; anything above '7' overflows.
    if s.as_bytes()[0] > b'7' {
        return Err(IdError::Invalid {
            kind,
            reason: "timestamp overflow",
        });
    }
    Ok(())
}

macro_rules! ulid_id {
    ($(#[$meta:meta])* $name:ident, $table:literal) => {
        $(#[$meta])*
        #[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, utoipa::ToSchema)]
        #[serde(try_from = "String", into = "String")]
        #[schema(value_type = String, example = "01JF8ZQ3V7K2M4N6P8R0S2T4W6")]
        pub struct $name(String);

        impl $name {
            /// The SurrealDB table holding records with this id.
            pub const TABLE: &'static str = $table;

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl FromStr for $name {
            type Err = IdError;
            fn from_str(s: &str) -> Result<Self, Self::Err> {
                validate_ulid(stringify!($name), s)?;
                Ok(Self(s.to_owned()))
            }
        }

        impl TryFrom<String> for $name {
            type Error = IdError;
            fn try_from(s: String) -> Result<Self, Self::Error> {
                validate_ulid(stringify!($name), &s)?;
                Ok(Self(s))
            }
        }

        impl From<$name> for String {
            fn from(id: $name) -> String {
                id.0
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }
    };
}

ulid_id!(
    /// A user account.
    UserId, "user"
);
ulid_id!(
    /// A vault: the unit of data ownership. Users access vaults through memberships.
    VaultId, "vault"
);
ulid_id!(
    /// An idea: an ordered (for now) collection of blocks plus tags.
    IdeaId, "idea"
);
ulid_id!(
    /// A single piece of content inside an idea.
    BlockId, "block"
);

/// A lowercase hex BLAKE3 digest (64 chars) identifying an immutable blob of bytes.
#[derive(
    Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, utoipa::ToSchema,
)]
#[serde(try_from = "String", into = "String")]
#[schema(value_type = String, example = "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262")]
pub struct BlobHash(String);

impl BlobHash {
    pub const LEN: usize = 64;

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Builds a hash from raw digest bytes.
    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        use fmt::Write;
        let mut s = String::with_capacity(Self::LEN);
        for b in bytes {
            let _ = write!(s, "{b:02x}");
        }
        Self(s)
    }

    fn validate(s: &str) -> Result<(), IdError> {
        if s.len() != Self::LEN {
            return Err(IdError::Invalid {
                kind: "BlobHash",
                reason: "must be 64 characters",
            });
        }
        if !s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
            return Err(IdError::Invalid {
                kind: "BlobHash",
                reason: "must be lowercase hex",
            });
        }
        Ok(())
    }
}

impl FromStr for BlobHash {
    type Err = IdError;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::validate(s)?;
        Ok(Self(s.to_owned()))
    }
}

impl TryFrom<String> for BlobHash {
    type Error = IdError;
    fn try_from(s: String) -> Result<Self, Self::Error> {
        Self::validate(&s)?;
        Ok(Self(s))
    }
}

impl From<BlobHash> for String {
    fn from(h: BlobHash) -> String {
        h.0
    }
}

impl fmt::Display for BlobHash {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ulid_validation() {
        assert!("01JF8ZQ3V7K2M4N6P8R0S2T4W6".parse::<IdeaId>().is_ok());
        assert!("01jf8zq3v7k2m4n6p8r0s2t4w6".parse::<IdeaId>().is_err());
        assert!("01JF8ZQ3V7K2M4N6P8R0S2T4W".parse::<IdeaId>().is_err());
        assert!("81JF8ZQ3V7K2M4N6P8R0S2T4W6".parse::<IdeaId>().is_err());
        assert!("01JF8ZQ3V7K2M4N6P8R0S2T4WU".parse::<IdeaId>().is_err()); // U is excluded
    }

    #[test]
    fn serde_rejects_invalid_ids() {
        let ok: Result<BlockId, _> = serde_json::from_str("\"01JF8ZQ3V7K2M4N6P8R0S2T4W6\"");
        assert!(ok.is_ok());
        let bad: Result<BlockId, _> = serde_json::from_str("\"nope\"");
        assert!(bad.is_err());
    }

    #[test]
    fn blob_hash() {
        let h = BlobHash::from_bytes([0xab; 32]);
        assert_eq!(h.as_str().len(), 64);
        assert!(h.as_str().parse::<BlobHash>().is_ok());
        assert!("AB".repeat(32).parse::<BlobHash>().is_err());
    }
}
