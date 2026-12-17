use std::fs::{File, OpenOptions};
use std::os::fd::AsRawFd;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use notify_notes_core::{
    Clock, DaemonCommand, DaemonResponseData, DaemonStatus, IpcRequest, IpcResponse,
};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::Notify;
use tracing::{error, info, warn};

use crate::error::DaemonError;
use crate::notifier::Notifier;
use crate::scheduler::SchedulerEngine;

/// Advisory `flock` guard guaranteeing only one daemon writes to the database at a time.
pub struct InstanceLock {
    _file: File,
    path: PathBuf,
}

impl InstanceLock {
    pub fn acquire(lock_path: impl AsRef<Path>) -> Result<Self, DaemonError> {
        let path = lock_path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }

        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(&path)?;

        let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
        if rc != 0 {
            return Err(DaemonError::AlreadyRunning(path.display().to_string()));
        }

        Ok(Self { _file: file, path })
    }
}

impl Drop for InstanceLock {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

pub fn bind_ipc_socket(socket_path: &Path) -> Result<UnixListener, DaemonError> {
    if let Some(parent) = socket_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if socket_path.exists() {
        std::fs::remove_file(socket_path)?;
    }

    let listener = UnixListener::bind(socket_path)?;
    std::fs::set_permissions(socket_path, std::fs::Permissions::from_mode(0o600))?;
    info!(path = %socket_path.display(), "IPC Unix socket listening");
    Ok(listener)
}

pub async fn serve_ipc_client<C: Clock + 'static, N: Notifier + 'static>(
    stream: UnixStream,
    engine: Arc<SchedulerEngine<C, N>>,
    reschedule_notify: Arc<Notify>,
    shutdown_notify: Arc<Notify>,
) {
    let (reader, mut writer) = stream.into_split();
    let mut lines = BufReader::new(reader).lines();

    while let Ok(Some(line)) = lines.next_line().await {
        if line.trim().is_empty() {
            continue;
        }
        let response = match serde_json::from_str::<IpcRequest>(&line) {
            Ok(req) => {
                dispatch_command(req, &engine, &reschedule_notify, &shutdown_notify).await
            }
            Err(err) => IpcResponse::failure(
                uuid::Uuid::nil(),
                format!("invalid IPC request JSON: {err}"),
            ),
        };

        let mut payload = match serde_json::to_string(&response) {
            Ok(json) => json,
            Err(err) => {
                error!(%err, "failed serializing IPC response");
                break;
            }
        };
        payload.push('\n');

        if let Err(err) = writer.write_all(payload.as_bytes()).await {
            warn!(%err, "failed writing IPC response");
            break;
        }
    }
}

async fn dispatch_command<C: Clock, N: Notifier>(
    req: IpcRequest,
    engine: &SchedulerEngine<C, N>,
    reschedule_notify: &Notify,
    shutdown_notify: &Notify,
) -> IpcResponse {
    let id = req.id;
    let now_utc = engine.clock().now_utc();

    let result: Result<(DaemonResponseData, bool), DaemonError> = match req.command {
        DaemonCommand::Ping => Ok((DaemonResponseData::Pong { now_utc }, false)),
        DaemonCommand::GetStatus => {
            let store = engine.store().lock().await;
            match (
                store.next_due_utc(),
                store.list_missed_reminders(now_utc),
                store.counts(),
            ) {
                (Ok(next_reminder_utc), Ok(missed), Ok((active_items_count, trash_count))) => {
                    Ok((
                        DaemonResponseData::Status(DaemonStatus {
                            version: env!("CARGO_PKG_VERSION").to_string(),
                            pid: std::process::id(),
                            now_utc,
                            next_reminder_utc,
                            missed_count: missed.len(),
                            active_items_count,
                            trash_count,
                            db_path: store.db_path().display().to_string(),
                        }),
                        false,
                    ))
                }
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => Err(e.into()),
            }
        }
        DaemonCommand::ListItems { include_deleted } => {
            let store = engine.store().lock().await;
            store
                .list_items(include_deleted)
                .map(|items| (DaemonResponseData::Items(items), false))
                .map_err(Into::into)
        }
        DaemonCommand::GetItem { id: item_id } => {
            let store = engine.store().lock().await;
            match store.get_item(item_id) {
                Ok(Some(item)) => Ok((DaemonResponseData::Item(item), false)),
                Ok(None) => Err(notify_notes_core::CoreError::NotFound(format!(
                    "item {item_id}"
                ))
                .into()),
                Err(e) => Err(e.into()),
            }
        }
        DaemonCommand::CreateItem(input) => {
            let mut store = engine.store().lock().await;
            store
                .create_item(input, now_utc)
                .map(|item| (DaemonResponseData::Item(item), false))
                .map_err(Into::into)
        }
        DaemonCommand::UpdateItem { id: item_id, patch } => {
            let mut store = engine.store().lock().await;
            store
                .update_item(item_id, patch, now_utc)
                .map(|item| (DaemonResponseData::Item(item), false))
                .map_err(Into::into)
        }
        DaemonCommand::AutosaveContent {
            id: item_id,
            title,
            content_md,
        } => {
            let mut store = engine.store().lock().await;
            store
                .autosave_content(item_id, title, content_md, now_utc)
                .map(|item| (DaemonResponseData::Item(item), false))
                .map_err(Into::into)
        }
        DaemonCommand::SoftDeleteItem { id: item_id } => {
            let mut store = engine.store().lock().await;
            store
                .soft_delete_item(item_id, now_utc)
                .map(|item| (DaemonResponseData::Item(item), true))
                .map_err(Into::into)
        }
        DaemonCommand::RestoreItem { id: item_id } => {
            let mut store = engine.store().lock().await;
            store
                .restore_item(item_id, now_utc)
                .map(|item| (DaemonResponseData::Item(item), true))
                .map_err(Into::into)
        }
        DaemonCommand::PurgeExpiredTrash => {
            let mut store = engine.store().lock().await;
            store
                .purge_expired_trash(now_utc)
                .map(|count| (DaemonResponseData::PurgedCount(count), false))
                .map_err(Into::into)
        }
        DaemonCommand::SearchItems { query } => {
            let store = engine.store().lock().await;
            store
                .search_items(&query)
                .map(|items| (DaemonResponseData::Items(items), false))
                .map_err(Into::into)
        }
        DaemonCommand::AddReminder(input) => {
            let mut store = engine.store().lock().await;
            store
                .add_reminder(input, now_utc)
                .map(|reminder| (DaemonResponseData::Reminder(Some(reminder)), true))
                .map_err(Into::into)
        }
        DaemonCommand::ListItemReminders { item_id } => {
            let store = engine.store().lock().await;
            store
                .list_item_reminders(item_id)
                .map(|reminders| (DaemonResponseData::Reminders(reminders), false))
                .map_err(Into::into)
        }
        DaemonCommand::ListItemEvents { item_id } => {
            let store = engine.store().lock().await;
            store
                .list_item_events(item_id)
                .map(|events| (DaemonResponseData::ReminderEvents(events), false))
                .map_err(Into::into)
        }
        DaemonCommand::DeleteReminder { reminder_id } => {
            let mut store = engine.store().lock().await;
            store
                .delete_reminder(reminder_id)
                .map(|()| (DaemonResponseData::Unit, true))
                .map_err(Into::into)
        }
        DaemonCommand::AcknowledgeReminder { reminder_id } => {
            let mut store = engine.store().lock().await;
            store
                .acknowledge_reminder(reminder_id, now_utc)
                .map(|next| (DaemonResponseData::Reminder(next), true))
                .map_err(Into::into)
        }
        DaemonCommand::SnoozeReminder {
            reminder_id,
            minutes,
        } => {
            let mut store = engine.store().lock().await;
            store
                .snooze_reminder(reminder_id, minutes, now_utc)
                .map(|r| (DaemonResponseData::Reminder(Some(r)), true))
                .map_err(Into::into)
        }
        DaemonCommand::SkipRecurrence { reminder_id } => {
            let mut store = engine.store().lock().await;
            store
                .skip_recurrence(reminder_id, now_utc)
                .map(|next| (DaemonResponseData::Reminder(next), true))
                .map_err(Into::into)
        }
        DaemonCommand::ListMissedReminders => {
            let store = engine.store().lock().await;
            store
                .list_missed_reminders(now_utc)
                .map(|missed| (DaemonResponseData::MissedReminders(missed), false))
                .map_err(Into::into)
        }
        DaemonCommand::RunCatchUp => {
            engine
                .run_catch_up()
                .await
                .map(|report| {
                    (
                        DaemonResponseData::CatchUpResult {
                            fired_count: report.fired_count,
                            missed_count: report.missed_count,
                        },
                        true,
                    )
                })
        }
        DaemonCommand::CreateSnapshot { label } => {
            let store = engine.store().lock().await;
            store
                .create_snapshot(label.as_deref(), now_utc)
                .map(|snap| (DaemonResponseData::Snapshot(snap), false))
                .map_err(Into::into)
        }
        DaemonCommand::ListSnapshots => {
            let store = engine.store().lock().await;
            store
                .list_snapshots()
                .map(|snaps| (DaemonResponseData::Snapshots(snaps), false))
                .map_err(Into::into)
        }
        DaemonCommand::TriggerToggleUi => {
            info!("received UI toggle signal (UI process integration arrives in Phase 2)");
            Ok((DaemonResponseData::Unit, false))
        }
        DaemonCommand::Shutdown => {
            shutdown_notify.notify_one();
            Ok((DaemonResponseData::Unit, false))
        }
    };

    match result {
        Ok((data, should_reschedule)) => {
            if should_reschedule {
                reschedule_notify.notify_one();
            }
            IpcResponse::success(id, data)
        }
        Err(err) => IpcResponse::failure(id, err.to_string()),
    }
}

