//! Quodlibet's pure domain layer: identifiers, block content, idea layout and the query
//! language. No IO lives here.

pub mod block;
pub mod ids;
pub mod layout;
pub mod query;
pub mod tag;

#[cfg(feature = "surreal")]
mod surreal;
