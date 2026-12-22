//! Configuration: defaults, overridden by an optional TOML file, overridden by `QL_*` env vars.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use figment::Figment;
use figment::providers::{Env, Format, Serialized, Toml};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    /// Holds the database (`db/`), blob files (`blobs/`) and upload scratch space (`tmp/`).
    pub data_dir: PathBuf,
    pub bind: SocketAddr,
    pub max_upload_bytes: u64,
    /// Mark the session cookie `Secure`. Browsers accept secure cookies on `http://localhost`,
    /// so this only needs disabling when serving plain HTTP on another host.
    pub secure_cookies: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            data_dir: PathBuf::from("data"),
            bind: SocketAddr::from(([127, 0, 0, 1], 7878)),
            max_upload_bytes: 2 * 1024 * 1024 * 1024,
            secure_cookies: true,
        }
    }
}

impl Config {
    pub fn load(file: Option<&Path>) -> anyhow::Result<Self> {
        let mut figment = Figment::from(Serialized::defaults(Config::default()));
        match file {
            Some(path) => figment = figment.merge(Toml::file_exact(path)),
            None => figment = figment.merge(Toml::file("quodlibet.toml")),
        }
        // QL_CONFIG names the file itself; it is not a setting.
        Ok(figment
            .merge(Env::prefixed("QL_").ignore(&["config"]))
            .extract()?)
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("db")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[allow(clippy::result_large_err)] // figment's own error type
    fn environment_overrides_the_file() {
        figment::Jail::expect_with(|jail| {
            jail.create_file("custom.toml", "bind = \"127.0.0.1:1\"\ndata_dir = \"a\"")?;
            jail.set_env("QL_DATA_DIR", "b");
            // Read by the CLI to find the file; not a setting itself.
            jail.set_env("QL_CONFIG", "custom.toml");
            let config = Config::load(Some(Path::new("custom.toml"))).unwrap();
            assert_eq!(config.bind.port(), 1);
            assert_eq!(config.data_dir, Path::new("b"));
            jail.set_env("QL_TYPO", "x");
            assert!(Config::load(None).is_err());
            Ok(())
        });
    }
}
