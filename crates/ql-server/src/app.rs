//! Application state and the top-level router.

use std::sync::Arc;

use axum::Router;
use axum::routing::any;
use tokio::sync::Semaphore;
use tower_http::compression::CompressionLayer;
use tower_http::trace::TraceLayer;

use crate::config::Config;
use crate::error::{Error, Result};
use crate::repo::Data;
use crate::{api, session, spa};

#[derive(Clone)]
pub struct AppState(Arc<Inner>);

pub struct Inner {
    pub data: Data,
    pub config: Config,
    /// A valid Argon2 hash used to equalize login timing for unknown usernames.
    pub dummy_hash: String,
    /// Argon2 takes 19 MiB and a CPU core per run: limits how many run at once, so a flood of
    /// logins can't exhaust the machine.
    hashing: Semaphore,
}

impl std::ops::Deref for AppState {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.0
    }
}

impl AppState {
    pub fn new(data: Data, config: Config) -> anyhow::Result<Self> {
        let dummy_hash = session::hash_password("dummy password for timing")?;
        Ok(Self(Arc::new(Inner {
            data,
            config,
            dummy_hash,
            hashing: Semaphore::new(2),
        })))
    }

    /// Runs password hashing work off the async threads, a few at a time.
    pub async fn hashing<T: Send + 'static>(
        &self,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> Result<T> {
        let _permit = self.hashing.acquire().await.expect("never closed");
        tokio::task::spawn_blocking(work)
            .await
            .map_err(|e| Error::Internal(e.into()))
    }
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .nest("/api/v1", api::router())
        .fallback_service(any(spa::serve).layer(CompressionLayer::new()))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}
