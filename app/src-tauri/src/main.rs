// Face2Face DJ desktop shell. All logic lives in `face2face-core`; this file only
// exposes it to the UI as Tauri commands (see app/src/tauri.ts).

// No console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use face2face_core::protocol::{DEFAULT_PORT, LINK_PORTS};
use face2face_core::net::addresses::{local_addresses, LocalAddress};
use face2face_core::sender::{Access, Sender, SenderInfo};
use face2face_core::sources::SourceKind;
use tauri::{Manager, State};
use tokio::sync::Mutex;
use tracing_appender::rolling::{RollingFileAppender, Rotation};
use tracing_subscriber::filter::{LevelFilter, Targets};
use tracing_subscriber::fmt;
use tracing_subscriber::prelude::*;

/// Days of log files to keep; older ones are deleted.
const LOG_FILES: usize = 7;

#[derive(Default)]
struct AppState {
    sender: Mutex<Option<Sender>>,
}

/// Starts the Sender reading `source`, or reports the one already running.
/// A Sender running with a different source is stopped first: that is how the
/// UI switches source.
/// `link` is "Link up" (two-way): take whichever of the two link ports is free
/// and tell the UI where a partner on this computer would be. Without it, "Share only".
/// `code` is this laptop's pairing code: the Sender is reachable from the
/// network, by Viewers that present it.
#[tauri::command]
async fn start_sender(
    state: State<'_, AppState>,
    link: bool,
    source: SourceKind,
    code: String,
) -> Result<SenderInfo, String> {
    let mut sender = state.sender.lock().await;
    if let Some(running) = sender.take() {
        let info = running.info();
        if info.source == source {
            *sender = Some(running);
            return Ok(info);
        }
        running.stop().await;
    }
    let access = Access::Paired { code };
    let started = if link {
        Sender::start_link(LINK_PORTS, source, access).await
    } else {
        Sender::start(DEFAULT_PORT, source, access).await
    }
    .map_err(|error| format!("{error:#}"))?;
    let info = started.info();
    *sender = Some(started);
    Ok(info)
}

#[tauri::command]
async fn stop_sender(state: State<'_, AppState>) -> Result<(), String> {
    let running = state.sender.lock().await.take();
    if let Some(running) = running {
        running.stop().await;
    }
    Ok(())
}

#[tauri::command]
async fn sender_status(state: State<'_, AppState>) -> Result<Option<SenderInfo>, String> {
    let sender = state.sender.lock().await;
    Ok(sender.as_ref().map(Sender::info))
}

/// Runs one mock-deck command, e.g. "play 1" (vocabulary in face2face-core's `sources::mock`).
#[tauri::command]
async fn mock_command(state: State<'_, AppState>, command: String) -> Result<(), String> {
    let sender = state.sender.lock().await;
    match sender.as_ref() {
        Some(sender) => sender.command(&command),
        None => Err("The Sender is not running.".to_string()),
    }
}

/// This laptop's addresses, for the partner to type in.
#[tauri::command]
fn network_addresses() -> Vec<LocalAddress> {
    local_addresses()
}

/// Logs to the terminal and to a file a day in the system's log folder for
/// this app (docs/SETUP.md says where), so that a failure at a gig can be
/// looked into afterwards. `RUST_LOG` changes what is logged. Without a
/// writable folder the app runs all the same, and logs to the terminal only.
fn start_logging(app: &tauri::App) {
    let file = app.path().app_log_dir().map_err(|error| error.to_string()).and_then(|folder| {
        RollingFileAppender::builder()
            .rotation(Rotation::DAILY)
            .filename_prefix("face2face-dj")
            .filename_suffix("log")
            .max_log_files(LOG_FILES)
            .build(folder)
            .map_err(|error| error.to_string())
    });
    let (file, problem) = match file {
        Ok(file) => (Some(fmt::layer().with_ansi(false).with_writer(file)), None),
        Err(problem) => (None, Some(problem)),
    };
    let wanted = std::env::var("RUST_LOG").ok().and_then(|wanted| wanted.parse::<Targets>().ok());
    tracing_subscriber::registry()
        .with(wanted.unwrap_or_else(|| Targets::new().with_default(LevelFilter::INFO)))
        .with(fmt::layer())
        .with(file)
        .init();

    // A panic is otherwise printed to stderr, which an installed app does not have.
    let print = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic| {
        tracing::error!("{panic}");
        print(panic);
    }));

    tracing::info!("Face2Face DJ {} on {}", env!("CARGO_PKG_VERSION"), std::env::consts::OS);
    if let Some(problem) = problem {
        tracing::warn!("no log file: {problem}");
    }
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            start_logging(app);
            Ok(())
        })
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![start_sender, stop_sender, sender_status, mock_command, network_addresses])
        .run(tauri::generate_context!())
        .expect("error while running Face2Face DJ");
}
