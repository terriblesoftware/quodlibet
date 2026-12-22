use std::io::{IsTerminal, Read};
use std::path::PathBuf;

use anyhow::{Context, bail};
use clap::{Parser, Subcommand};
use ql_server::app::{self, AppState};
use ql_server::config::Config;
use ql_server::repo::{Data, blobs, ideas, users};
use ql_server::{blobstore::BlobStore, db, session};
use tracing_subscriber::EnvFilter;
use utoipa::OpenApi;

#[derive(Parser)]
#[command(
    name = "quodlibet",
    version,
    about = "A private vault for multimodal creative ideas"
)]
struct Cli {
    /// Path to a TOML config file (default: ./quodlibet.toml if present). `QL_*` env vars override it.
    #[arg(long, short, env = "QL_CONFIG", global = true)]
    config: Option<PathBuf>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Run the web server.
    Serve,
    /// Manage user accounts.
    User {
        #[command(subcommand)]
        command: UserCommand,
    },
    /// Delete expired trash, unreferenced blobs and stale temp files.
    Gc,
    /// Print the OpenAPI document as JSON.
    Openapi,
}

#[derive(Subcommand)]
enum UserCommand {
    /// Create a user together with their own vault.
    Add {
        username: String,
        #[command(flatten)]
        password: PasswordSource,
        /// Succeed without changes when the user already exists (for provisioning).
        #[arg(long)]
        if_missing: bool,
    },
    /// Change a user's password (signs out all their sessions).
    Passwd {
        username: String,
        #[command(flatten)]
        password: PasswordSource,
    },
}

#[derive(clap::Args)]
struct PasswordSource {
    /// Read the password from stdin instead of prompting.
    #[arg(long, conflicts_with = "password_file")]
    password_stdin: bool,
    /// Read the password from a file (its first line), e.g. a systemd credential or a secret
    /// managed by agenix/sops.
    #[arg(long, value_name = "PATH")]
    password_file: Option<PathBuf>,
}

fn read_password(source: &PasswordSource) -> anyhow::Result<String> {
    if let Some(path) = &source.password_file {
        let s = std::fs::read_to_string(path)
            .with_context(|| format!("reading the password from {}", path.display()))?;
        return Ok(s.lines().next().unwrap_or_default().to_owned());
    }
    if source.password_stdin || !std::io::stdin().is_terminal() {
        let mut s = String::new();
        std::io::stdin().read_to_string(&mut s)?;
        return Ok(s.trim_end_matches(['\n', '\r']).to_owned());
    }
    let a = rpassword::prompt_password("Password: ")?;
    let b = rpassword::prompt_password("Repeat password: ")?;
    if a != b {
        bail!("passwords do not match");
    }
    Ok(a)
}

async fn open_data(config: &Config) -> anyhow::Result<Data> {
    tokio::fs::create_dir_all(&config.data_dir).await?;
    let db = db::open(&config.db_path()).await.map_err(|e| {
        // The embedded database allows one process at a time.
        if format!("{e:#}").contains("already locked") {
            anyhow::anyhow!(
                "the database in {} is in use by another process, most likely the running \
                 server. Stop it first (e.g. `systemctl stop quodlibet`), then try again.",
                config.data_dir.display()
            )
        } else {
            e
        }
    })?;
    Ok(Data {
        db,
        blobs: BlobStore::open(&config.data_dir).await?,
    })
}

/// How often the server sweeps old trash, unreferenced blobs and expired sessions.
const MAINTENANCE_EVERY: std::time::Duration = std::time::Duration::from_secs(6 * 60 * 60);

/// Periodic garbage collection inside the server (`quodlibet gc` can't run next to it: the
/// database allows one process at a time).
async fn maintenance(state: AppState) {
    let data = &state.data;
    let mut every = tokio::time::interval(MAINTENANCE_EVERY);
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        every.tick().await;
        if let Err(e) = session::purge_expired(&data.db).await {
            tracing::warn!("purging expired sessions failed: {e:#}");
        }
        // Before the sweep, which collects the blobs these ideas used.
        if let Err(e) = ideas::purge_old_trash(data).await {
            tracing::warn!("emptying old trash failed: {e:#}");
        }
        match blobs::sweep(&data.db, &data.blobs).await {
            Ok(r) if r.records + r.files + r.tmp_files > 0 => tracing::info!(
                "gc: removed {} blob records, {} blob files, {} temp files",
                r.records,
                r.files,
                r.tmp_files
            ),
            Ok(_) => {}
            Err(e) => tracing::warn!("gc failed: {e:#}"),
        }
    }
}

fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,surrealdb=warn")),
        )
        .init();
    let cli = Cli::parse();

    // SurrealDB recommends a generous stack for its query executor.
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_stack_size(10 * 1024 * 1024)
        .build()?
        .block_on(run(cli))
}

async fn run(cli: Cli) -> anyhow::Result<()> {
    if let Command::Openapi = cli.command {
        println!("{}", ql_server::api::ApiDoc::openapi().to_pretty_json()?);
        return Ok(());
    }

    let config = Config::load(cli.config.as_deref())?;
    match cli.command {
        Command::Openapi => unreachable!(),
        Command::Serve => {
            let bind = config.bind;
            let data = open_data(&config).await?;
            let state = AppState::new(data, config)?;
            tokio::spawn(maintenance(state.clone()));
            let listener = tokio::net::TcpListener::bind(bind)
                .await
                .with_context(|| format!("binding {bind}"))?;
            tracing::info!("listening on http://{bind}");
            axum::serve(listener, app::router(state))
                .with_graceful_shutdown(shutdown_signal())
                .await?;
        }
        Command::User { command } => {
            let data = open_data(&config).await?;
            match command {
                UserCommand::Add {
                    username,
                    password,
                    if_missing,
                } => {
                    users::validate_username(&username)?;
                    if if_missing && users::credentials(&data.db, &username).await?.is_some() {
                        println!("user {username} exists; nothing to do");
                        return Ok(());
                    }
                    let password = read_password(&password)?;
                    users::validate_password(&password)?;
                    let hash = session::hash_password(&password)?;
                    let (user, vault) =
                        users::create_with_vault(&data.db, &username, &hash).await?;
                    println!("created user {username} ({user}) with vault {vault}");
                }
                UserCommand::Passwd { username, password } => {
                    let creds = users::credentials(&data.db, &username)
                        .await?
                        .context("no such user")?;
                    let password = read_password(&password)?;
                    users::validate_password(&password)?;
                    let hash = session::hash_password(&password)?;
                    users::set_password_hash(&data.db, &creds.id, &hash).await?;
                    session::delete_all_for_user(&data.db, &creds.id).await?;
                    println!("password changed; all sessions of {username} were signed out");
                }
            }
        }
        Command::Gc => {
            let data = open_data(&config).await?;
            session::purge_expired(&data.db).await?;
            ideas::purge_old_trash(&data).await?;
            let report = blobs::sweep(&data.db, &data.blobs).await?;
            println!(
                "removed {} blob records, {} blob files, {} temp files",
                report.records, report.files, report.tmp_files
            );
        }
    }
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! { () = ctrl_c => {}, () = term => {} }
    tracing::info!("shutting down");
}
