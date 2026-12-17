use std::collections::HashMap;
use std::sync::Arc;

use chrono::{DateTime, Utc};
use notify_notes_backup::{BackupManager, GoogleDriveUploader};
use notify_notes_core::{Clock, MissedReminder};
use notify_notes_store::SqliteStore;
use tokio::sync::Mutex;
use tracing::{error, info};
use uuid::Uuid;

use crate::error::DaemonError;
use crate::notifier::{DbusActionRaw, Notifier};

/// Outcome of a reminder catch-up/fire sweep.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CatchUpReport {
    pub fired_count: usize,
    pub missed_count: usize,
}

/// Coordinates single-writer SQLite persistence, deterministic clock queries,
/// at-least-once notification delivery, and optional backup services.
pub struct SchedulerEngine<C: Clock, N: Notifier> {
    store: Arc<Mutex<SqliteStore>>,
    clock: C,
    notifier: N,
    active_notifications: Mutex<HashMap<u32, (Uuid, Uuid)>>,
    backup_manager: Option<Arc<BackupManager>>,
    drive_auth: Option<Arc<GoogleDriveUploader>>,
}

impl<C: Clock, N: Notifier> SchedulerEngine<C, N> {
    pub fn new(store: Arc<Mutex<SqliteStore>>, clock: C, notifier: N) -> Self {
        Self {
            store,
            clock,
            notifier,
            active_notifications: Mutex::new(HashMap::new()),
            backup_manager: None,
            drive_auth: None,
        }
    }

    pub fn with_backup(
        mut self,
        backup_manager: Arc<BackupManager>,
        drive_auth: Option<Arc<GoogleDriveUploader>>,
    ) -> Self {
        self.backup_manager = Some(backup_manager);
        self.drive_auth = drive_auth;
        self
    }

    pub fn backup_manager(&self) -> Option<&Arc<BackupManager>> {
        self.backup_manager.as_ref()
    }

    pub fn drive_auth(&self) -> Option<&Arc<GoogleDriveUploader>> {
        self.drive_auth.as_ref()
    }

    pub fn clock(&self) -> &C {
        &self.clock
    }

    pub fn store(&self) -> &Arc<Mutex<SqliteStore>> {
        &self.store
    }

    /// Scans for all due reminders at `clock.now_utc()`.
    ///
    /// Invariants:
    /// - Marks reminders `fired` ONLY AFTER notification handoff returns `Ok`.
    /// - Groups >1 simultaneous due/overdue reminders into one catch-up digest notification.
    pub async fn run_catch_up(&self) -> Result<CatchUpReport, DaemonError> {
        let now_utc = self.clock.now_utc();
        let due = {
            let store = self.store.lock().await;
            store.due_reminders(now_utc)?
        };

        let mut fired_count = 0usize;

        if due.len() == 1 {
            let (reminder, title) = &due[0];
            let effective = reminder
                .effective_trigger_utc()
                .unwrap_or(reminder.trigger_at_utc);
            let late_seconds = (now_utc - effective).num_seconds().max(0);

            let receipt = self
                .notifier
                .notify_single(reminder, title, late_seconds)
                .await?;

            {
                let mut map = self.active_notifications.lock().await;
                map.insert(receipt.desktop_id, (reminder.id, reminder.item_id));
            }

            let mut store = self.store.lock().await;
            fired_count = store.mark_reminders_fired(&[reminder.id], now_utc)?;
        } else if due.len() > 1 {
            let missed_batch: Vec<MissedReminder> = due
                .iter()
                .map(|(reminder, item_title)| {
                    let effective = reminder
                        .effective_trigger_utc()
                        .unwrap_or(reminder.trigger_at_utc);
                    MissedReminder {
                        reminder: reminder.clone(),
                        item_title: item_title.clone(),
                        late_seconds: (now_utc - effective).num_seconds().max(0),
                    }
                })
                .collect();

            let _receipt = self.notifier.notify_digest(&missed_batch).await?;
            let ids: Vec<Uuid> = due.iter().map(|(r, _)| r.id).collect();
            let mut store = self.store.lock().await;
            fired_count = store.mark_reminders_fired(&ids, now_utc)?;
        }

        let missed_count = {
            let store = self.store.lock().await;
            store.list_missed_reminders(now_utc)?.len()
        };

        if fired_count > 0 {
            info!(fired_count, missed_count, "completed reminder catch-up sweep");
        }

        Ok(CatchUpReport {
            fired_count,
            missed_count,
        })
    }

    /// Returns the next UTC timestamp the kernel `timerfd` should sleep until.
    pub async fn next_wakeup_utc(&self) -> Result<Option<DateTime<Utc>>, DaemonError> {
        let store = self.store.lock().await;
        Ok(store.next_due_utc()?)
    }

    /// Handles a user clicking Done / Snooze 10m / Snooze 1h / Open on a GNOME notification.
    pub async fn handle_dbus_action(&self, raw: DbusActionRaw) {
        let target = {
            let map = self.active_notifications.lock().await;
            map.get(&raw.desktop_id).copied()
        };

        let Some((reminder_id, item_id)) = target else {
            if raw.action_key == "open_missed" {
                let _ = notify_or_launch_ui("open_missed").await;
            }
            return;
        };

        if raw.action_key == "open" {
            let _ = notify_or_launch_ui(&format!("open:{item_id}")).await;
            return;
        }

        let now_utc = self.clock.now_utc();
        let mut store = self.store.lock().await;
        let result = match raw.action_key.as_str() {
            "done" => store
                .acknowledge_reminder(reminder_id, now_utc)
                .map(|_| ()),
            "snooze_10m" => store
                .snooze_reminder(reminder_id, 10, now_utc)
                .map(|_| ()),
            "snooze_1h" => store
                .snooze_reminder(reminder_id, 60, now_utc)
                .map(|_| ()),
            _ => Ok(()),
        };

        if let Err(err) = result {
            error!(%err, action = %raw.action_key, %reminder_id, "failed handling notification action");
        } else {
            info!(action = %raw.action_key, %reminder_id, "handled notification action");
        }
    }
}

async fn notify_or_launch_ui(command: &str) -> std::io::Result<()> {
    use tokio::io::AsyncWriteExt;
    use tokio::net::UnixStream;

    let ui_sock = notify_notes_core::default_ui_socket_path();
    if let Ok(mut stream) = UnixStream::connect(&ui_sock).await {
        let mut msg = command.to_string();
        msg.push('\n');
        let _ = stream.write_all(msg.as_bytes()).await;
        return Ok(());
    }

    // UI is not running (destroyed on close to save memory); launch on demand.
    let ui_bin = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("notify-notes-ui")))
        .filter(|p| p.exists())
        .unwrap_or_else(|| std::path::PathBuf::from("notify-notes-ui"));

    let mut cmd = std::process::Command::new(ui_bin);
    if let Some(id_str) = command.strip_prefix("open:") {
        cmd.arg("--open").arg(id_str);
    } else if command == "open_missed" {
        cmd.arg("--missed");
    }
    let _ = cmd.spawn();
    Ok(())
}

