//! How an idea's blocks are arranged.
//!
//! Today the only layout is a linear [`Layout::Sequence`]. The enum is tagged (`kind`) both
//! on the wire and in the database, so adding e.g. a graph layout later is additive. Block
//! identity is independent of position: the block table records which idea a block belongs
//! to, and the layout only arranges those blocks.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::ids::BlockId;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
#[serde(try_from = "RawLayout")]
#[cfg_attr(
    feature = "surreal",
    derive(surrealdb_types::SurrealValue),
    surreal(crate = "surrealdb_types", tag = "kind", rename_all = "snake_case")
)]
pub enum Layout {
    /// Blocks shown top to bottom. Invariant: `order` contains no duplicates.
    Sequence { order: Vec<BlockId> },
}

/// Unvalidated mirror of [`Layout`], used only so deserialization can enforce invariants.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum RawLayout {
    Sequence { order: Vec<BlockId> },
}

impl TryFrom<RawLayout> for Layout {
    type Error = LayoutError;
    fn try_from(raw: RawLayout) -> Result<Self, Self::Error> {
        match raw {
            RawLayout::Sequence { order } => Layout::sequence(order),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum LayoutError {
    #[error("block {0} appears more than once")]
    Duplicate(BlockId),
}

impl Default for Layout {
    fn default() -> Self {
        Layout::Sequence { order: Vec::new() }
    }
}

impl Layout {
    pub fn sequence(order: Vec<BlockId>) -> Result<Self, LayoutError> {
        let mut seen = HashSet::with_capacity(order.len());
        for id in &order {
            if !seen.insert(id) {
                return Err(LayoutError::Duplicate(id.clone()));
            }
        }
        Ok(Layout::Sequence { order })
    }

    /// The blocks placed by this layout, in display order.
    pub fn blocks(&self) -> &[BlockId] {
        match self {
            Layout::Sequence { order } => order,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(n: u8) -> BlockId {
        format!("01JF8ZQ3V7K2M4N6P8R0S2T4{n:02}").parse().unwrap()
    }

    #[test]
    fn rejects_duplicates_on_deserialize() {
        let json = format!(r#"{{"kind":"sequence","order":["{0}","{0}"]}}"#, id(1));
        assert!(serde_json::from_str::<Layout>(&json).is_err());
        let json = format!(r#"{{"kind":"sequence","order":["{}","{}"]}}"#, id(1), id(2));
        assert!(serde_json::from_str::<Layout>(&json).is_ok());
    }
}
