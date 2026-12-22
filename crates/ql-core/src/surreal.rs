//! `SurrealValue` impls for the string-backed newtypes, so domain types can be bound to and
//! read from SurrealDB queries directly while keeping their invariants (reads re-validate).

use surrealdb_types::{ConversionError, Error, Kind, SurrealValue, Value};

use crate::ids::{BlobHash, BlockId, IdeaId, UserId, VaultId};
use crate::tag::TagName;

macro_rules! string_backed {
    ($($ty:ty),* $(,)?) => {$(
        impl SurrealValue for $ty {
            fn kind_of() -> Kind {
                Kind::String
            }

            fn is_value(value: &Value) -> bool {
                matches!(value, Value::String(s) if s.parse::<$ty>().is_ok())
            }

            fn into_value(self) -> Value {
                Value::String(String::from(self))
            }

            fn from_value(value: Value) -> Result<Self, Error> {
                let Value::String(s) = &value else {
                    return Err(ConversionError::from_value(Self::kind_of(), &value).into());
                };
                s.parse::<$ty>().map_err(|e| Error::internal(format!("invalid {}: {e}", stringify!($ty))))
            }
        }
    )*};
}

string_backed!(UserId, VaultId, IdeaId, BlockId, BlobHash, TagName);
