//! Data access. Everything vault-scoped takes a [`crate::access::VaultAccess`].

pub mod blobs;
pub mod export;
pub mod ideas;
pub mod import;
pub mod tags;
pub mod users;

use std::fmt::Debug;
use std::str::FromStr;

/// Generates a fresh ULID-keyed id of any of the `ql_core::ids` types.
pub fn new_id<T>() -> T
where
    T: FromStr,
    T::Err: Debug,
{
    ulid::Ulid::new()
        .to_string()
        .parse()
        .expect("a fresh ULID is always a valid id")
}

/// The persistent state: database plus blob files.
pub struct Data {
    pub db: crate::db::Db,
    pub blobs: crate::blobstore::BlobStore,
}
