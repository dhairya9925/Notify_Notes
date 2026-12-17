use std::path::PathBuf;

use chrono::{DateTime, Utc};
use clap::{Parser, Subcommand};
use notify_notes_core::{
    default_socket_path, CreateItemInput, CreateReminderInput, DaemonCommand, DaemonResponseData,
    IpcRequest, IpcResponse, ItemStatus, RecurrenceMode,
};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use uuid::Uuid;

#[derive(Parser)]
#[command(
    name = "notesapp",
    version,
    about = "Notify Notes CLI & daemon client"
)]
struct Cli {
    #[arg(long, help = "Override daemon Unix socket path")]
    socket: Option<PathBuf>,

    #[arg(long, help = "Toggle main UI window (for global shortcut fallback)")]
    toggle: bool,

    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Subcommand)]
enum Commands {
    /// Show daemon status and next scheduled wakeup
    Status,
    /// Add a note/task item (optionally with a reminder RFC3339 timestamp & RRULE)
    Add {
        title: String,
        #[arg(long, default_value = "")]
        body: String,
        #[arg(long, value_delimiter = ',')]
        tags: Vec<String>,
        #[arg(long, help = "RFC3339 UTC/offset timestamp, e.g. 2026-12-18T09:00:00+05:30")]
        remind_at: Option<String>,
        #[arg(long, default_value = "UTC", help = "IANA timezone, e.g. Asia/Kolkata")]
        timezone: String,
        #[arg(long, help = "Optional iCalendar RRULE, e.g. FREQ=DAILY;INTERVAL=1")]
        rrule: Option<String>,
    },
    /// List active items
    List {
        #[arg(long)]
        include_deleted: bool,
    },
    /// Search items using SQLite FTS5
    Search { query: String },
    /// List overdue / missed reminders
    Missed,
    /// Mark a reminder Done
    Done { reminder_id: Uuid },
    /// Snooze a reminder for N minutes
    Snooze {
        reminder_id: Uuid,
        #[arg(default_value_t = 10)]
        minutes: i64,
    },
    /// Soft-delete an item to 30-day Trash
    Delete { item_id: Uuid },
    /// Restore an item from Trash
    Restore { item_id: Uuid },
    /// Create a local SQLite backup snapshot
    Snapshot { label: Option<String> },
    /// List local rolling snapshots
    Snapshots,
    /// Trigger an immediate catch-up scan on the daemon
    CatchUp,
    /// Show Google Drive / encryption backup status
    BackupStatus,
    /// Run a backup upload to Google Drive
    Backup,
    /// List versioned backups stored in Google Drive ("Notes App Backups")
    RemoteBackups,
    /// Restore from a Google Drive backup file ID (with checksum & pre-restore safety snapshot)
    RestoreRemote {
        file_id: String,
        #[arg(long)]
        passphrase: Option<String>,
    },
    /// Export all notes and metadata to a plain Markdown + JSON folder
    ExportFolder { dest_dir: String },
    /// Import notes and metadata from an exported folder
    ImportFolder { src_dir: String },
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let cli = Cli::parse();
    let socket = cli.socket.unwrap_or_else(default_socket_path);

    if cli.toggle {
        if let Err(err) = toggle_or_launch_ui().await {
            eprintln!("error: {err}");
            std::process::exit(1);
        }
        return;
    }

    let Some(cmd) = cli.command else {
        eprintln!("Run `notesapp --help` for usage.");
        std::process::exit(2);
    };

    if let Err(err) = execute_command(&socket, cmd).await {
        eprintln!("error: {err}");
        std::process::exit(1);
    }
}

async fn execute_command(socket: &PathBuf, cmd: Commands) -> Result<(), String> {
    match cmd {
        Commands::Status => {
            let data = run_single(socket, DaemonCommand::GetStatus).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::Add {
            title,
            body,
            tags,
            remind_at,
            timezone,
            rrule,
        } => {
            let status = if remind_at.is_some() {
                ItemStatus::Todo
            } else {
                ItemStatus::Note
            };
            let due_at_utc = remind_at
                .as_deref()
                .map(parse_timestamp_utc)
                .transpose()?;
            let data = run_single(
                socket,
                DaemonCommand::CreateItem(CreateItemInput {
                    title,
                    content_md: body,
                    status,
                    is_pinned: false,
                    tags,
                    due_at_utc,
                }),
            )
            .await?;

            if let (DaemonResponseData::Item(item), Some(trigger_at_utc)) = (&data, due_at_utc) {
                let rem_data = run_single(
                    socket,
                    DaemonCommand::AddReminder(CreateReminderInput {
                        item_id: item.id,
                        trigger_at_utc,
                        timezone,
                        rrule,
                        recurrence_mode: RecurrenceMode::FixedSchedule,
                        is_critical: false,
                    }),
                )
                .await?;
                println!(
                    "Created item {} with reminder:\n{}",
                    item.id,
                    serde_json::to_string_pretty(&rem_data).map_err(|e| e.to_string())?
                );
            } else {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?
                );
            }
        }
        Commands::List { include_deleted } => {
            let data = run_single(socket, DaemonCommand::ListItems { include_deleted }).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::Search { query } => {
            let data = run_single(socket, DaemonCommand::SearchItems { query }).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::Missed => {
            let data = run_single(socket, DaemonCommand::ListMissedReminders).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::Done { reminder_id } => {
            let data = run_single(socket, DaemonCommand::AcknowledgeReminder { reminder_id }).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::Snooze {
            reminder_id,
            minutes,
        } => {
            let data = run_single(
                socket,
                DaemonCommand::SnoozeReminder {
                    reminder_id,
                    minutes,
                },
            )
            .await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::Delete { item_id } => {
            let data = run_single(socket, DaemonCommand::SoftDeleteItem { id: item_id }).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::Restore { item_id } => {
            let data = run_single(socket, DaemonCommand::RestoreItem { id: item_id }).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::Snapshot { label } => {
            let data = run_single(socket, DaemonCommand::CreateSnapshot { label }).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::Snapshots => {
            let data = run_single(socket, DaemonCommand::ListSnapshots).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::CatchUp => {
            let data = run_single(socket, DaemonCommand::RunCatchUp).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::BackupStatus => {
            let data = run_single(socket, DaemonCommand::GetBackupStatus).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::Backup => {
            let data = run_single(socket, DaemonCommand::BackupNow).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::RemoteBackups => {
            let data = run_single(socket, DaemonCommand::ListRemoteBackups).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::RestoreRemote {
            file_id,
            passphrase,
        } => {
            let data = run_single(
                socket,
                DaemonCommand::RestoreRemoteBackup {
                    file_id,
                    passphrase,
                },
            )
            .await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::ExportFolder { dest_dir } => {
            let data = run_single(socket, DaemonCommand::ExportToFolder { dest_dir }).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
        Commands::ImportFolder { src_dir } => {
            let data = run_single(socket, DaemonCommand::ImportFromFolder { src_dir }).await?;
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        }
    }
    Ok(())
}

fn parse_timestamp_utc(raw: &str) -> Result<DateTime<Utc>, String> {
    DateTime::parse_from_rfc3339(raw)
        .map(|dt| dt.with_timezone(&Utc))
        .map_err(|err| format!("invalid RFC3339 timestamp '{raw}': {err}"))
}

async fn toggle_or_launch_ui() -> Result<(), String> {
    let ui_sock = notify_notes_core::default_ui_socket_path();
    if let Ok(mut stream) = UnixStream::connect(&ui_sock).await {
        stream
            .write_all(b"toggle\n")
            .await
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    let ui_bin = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("notify-notes-ui")))
        .filter(|p| p.exists())
        .unwrap_or_else(|| std::path::PathBuf::from("notify-notes-ui"));

    std::process::Command::new(&ui_bin)
        .spawn()
        .map_err(|e| format!("failed to launch {}: {e}", ui_bin.display()))?;
    Ok(())
}

async fn run_single(
    socket: &PathBuf,
    command: DaemonCommand,
) -> Result<DaemonResponseData, String> {
    let stream = UnixStream::connect(socket).await.map_err(|err| {
        format!(
            "cannot connect to notify-notes-daemon at {}: {err}",
            socket.display()
        )
    })?;

    let (reader, mut writer) = stream.into_split();
    let req = IpcRequest {
        id: Uuid::new_v4(),
        command,
    };
    let mut payload = serde_json::to_string(&req).map_err(|e| e.to_string())?;
    payload.push('\n');
    writer
        .write_all(payload.as_bytes())
        .await
        .map_err(|e| e.to_string())?;

    let mut line = String::new();
    let mut buf = BufReader::new(reader);
    buf.read_line(&mut line).await.map_err(|e| e.to_string())?;
    let resp: IpcResponse = serde_json::from_str(&line).map_err(|e| e.to_string())?;
    if resp.ok {
        Ok(resp.data.unwrap_or(DaemonResponseData::Unit))
    } else {
        Err(resp.error.unwrap_or_else(|| "unknown daemon error".to_string()))
    }
}

