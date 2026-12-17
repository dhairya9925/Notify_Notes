use std::path::PathBuf;
use std::sync::Arc;

use notify_notes_backup::{BackupManager, GoogleDriveUploader, KeyringSecretStore};
use notify_notes_core::{
    default_config_dir, default_data_dir, default_socket_path, Clock, SystemClock,
};
use notify_notes_daemon::error::DaemonError;
use notify_notes_daemon::ipc_server::{bind_ipc_socket, serve_ipc_client, InstanceLock};
use notify_notes_daemon::logind::spawn_logind_listener;
use notify_notes_daemon::notifier::{
    DbusActionRaw, DbusNotifier, NotificationReceipt, Notifier,
};
use notify_notes_daemon::scheduler::SchedulerEngine;
use notify_notes_daemon::systemd::{notify_systemd, watchdog_interval};
use notify_notes_daemon::timerfd::{KernelTimerFd, TimerWake};
use notify_notes_store::SqliteStore;
use tokio::sync::{mpsc, Mutex, Notify};
use tracing::{error, info, warn};
use tracing_subscriber::EnvFilter;

/// Fallback notifier used only when session D-Bus is unavailable (e.g., headless CI).
struct LogOnlyNotifier;

impl Notifier for LogOnlyNotifier {
    fn notify_single<'a>(
        &'a self,
        reminder: &'a notify_notes_core::Reminder,
        item_title: &'a str,
        late_seconds: i64,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<Output = Result<NotificationReceipt, DaemonError>> + Send + 'a,
        >,
    > {
        Box::pin(async move {
            info!(reminder_id = %reminder.id, title = item_title, late_seconds, "notification (log-only fallback)");
            Ok(NotificationReceipt { desktop_id: 0 })
        })
    }

    fn notify_digest<'a>(
        &'a self,
        missed: &'a [notify_notes_core::MissedReminder],
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<Output = Result<NotificationReceipt, DaemonError>> + Send + 'a,
        >,
    > {
        Box::pin(async move {
            info!(count = missed.len(), "missed digest notification (log-only fallback)");
            Ok(NotificationReceipt { desktop_id: 0 })
        })
    }
}

enum ActiveNotifier {
    Dbus(DbusNotifier),
    LogOnly(LogOnlyNotifier),
}

impl Notifier for ActiveNotifier {
    fn notify_single<'a>(
        &'a self,
        reminder: &'a notify_notes_core::Reminder,
        item_title: &'a str,
        late_seconds: i64,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<Output = Result<NotificationReceipt, DaemonError>> + Send + 'a,
        >,
    > {
        match self {
            Self::Dbus(n) => n.notify_single(reminder, item_title, late_seconds),
            Self::LogOnly(n) => n.notify_single(reminder, item_title, late_seconds),
        }
    }

    fn notify_digest<'a>(
        &'a self,
        missed: &'a [notify_notes_core::MissedReminder],
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<Output = Result<NotificationReceipt, DaemonError>> + Send + 'a,
        >,
    > {
        match self {
            Self::Dbus(n) => n.notify_digest(missed),
            Self::LogOnly(n) => n.notify_digest(missed),
        }
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    init_logging();

    if let Err(err) = run_daemon().await {
        error!(%err, "notify-notes-daemon exited with error");
        std::process::exit(1);
    }
}

fn init_logging() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(false)
        .without_time()
        .try_init();
}

async fn run_daemon() -> Result<(), DaemonError> {
    let data_dir = std::env::var_os("NOTIFY_NOTES_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(default_data_dir);
    let socket_path = std::env::var_os("NOTIFY_NOTES_SOCKET")
        .map(PathBuf::from)
        .unwrap_or_else(default_socket_path);

    let lock_path = socket_path.with_extension("lock");
    let _instance_lock = InstanceLock::acquire(&lock_path)?;

    let db_path = data_dir.join("notify_notes.db");
    let snapshots_dir = data_dir.join("snapshots");
    let clock = SystemClock;
    let now_utc = clock.now_utc();

    let mut store = SqliteStore::open(&db_path, &snapshots_dir, now_utc)?;
    let purged = store.purge_expired_trash(now_utc)?;
    if purged > 0 {
        info!(purged, "purged expired trash items (>30 days)");
    }

    let store = Arc::new(Mutex::new(store));
    let (action_tx, mut action_rx) = mpsc::channel::<DbusActionRaw>(64);

    let notifier = match DbusNotifier::connect().await {
        Ok(dbus) => {
            dbus.spawn_action_listener(action_tx);
            ActiveNotifier::Dbus(dbus)
        }
        Err(err) => {
            warn!(%err, "session D-Bus unavailable; using log-only notifier fallback");
            ActiveNotifier::LogOnly(LogOnlyNotifier)
        }
    };

    let secrets = Arc::new(KeyringSecretStore);
    let drive_uploader = Arc::new(GoogleDriveUploader::new(Arc::clone(&secrets) as Arc<dyn notify_notes_backup::SecretStore>));
    let backup_state_path = std::env::var_os("NOTIFY_NOTES_CONFIG_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(default_config_dir)
        .join("backup_state.json");
    let backup_manager = Arc::new(BackupManager::new(
        backup_state_path,
        secrets,
        Arc::clone(&drive_uploader) as Arc<dyn notify_notes_backup::BackupUploader>,
    ));

    let engine = Arc::new(
        SchedulerEngine::new(store, clock, notifier)
            .with_backup(backup_manager, Some(drive_uploader)),
    );
    let listener = bind_ipc_socket(&socket_path)?;

    let timerfd = KernelTimerFd::new()?;
    let reschedule_notify = Arc::new(Notify::new());
    let shutdown_notify = Arc::new(Notify::new());

    let (resume_tx, mut resume_rx) = mpsc::channel::<()>(16);
    spawn_logind_listener(resume_tx);

    // Startup catch-up scan + initial timer arming.
    if let Err(err) = engine.run_catch_up().await {
        warn!(%err, "startup catch-up scan failed; will retry on next wake");
    }
    arm_next_timer(&engine, &timerfd).await?;

    notify_systemd("READY=1");
    info!(db = %db_path.display(), socket = %socket_path.display(), "notify-notes-daemon ready");

    let mut watchdog_tick = watchdog_interval().map(tokio::time::interval);
    let mut sigterm =
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;

    loop {
        tokio::select! {
            wake = timerfd.wait() => {
                match wake {
                    Ok(TimerWake::Expired) => {
                        info!("kernel timerfd expired; checking due reminders");
                    }
                    Ok(TimerWake::ClockChanged) => {
                        info!("system clock jump detected (TFD_TIMER_CANCEL_ON_SET); re-scanning reminders");
                    }
                    Err(err) => {
                        error!(%err, "timerfd wait error");
                    }
                }
                if let Err(err) = engine.run_catch_up().await {
                    warn!(%err, "reminder catch-up failed");
                }
                arm_next_timer(&engine, &timerfd).await?;
            }
            Some(()) = resume_rx.recv() => {
                if let Err(err) = engine.run_catch_up().await {
                    warn!(%err, "resume catch-up failed");
                }
                arm_next_timer(&engine, &timerfd).await?;
            }
            Some(action) = action_rx.recv() => {
                engine.handle_dbus_action(action).await;
                arm_next_timer(&engine, &timerfd).await?;
            }
            _ = reschedule_notify.notified() => {
                if let Err(err) = engine.run_catch_up().await {
                    warn!(%err, "reschedule catch-up failed");
                }
                arm_next_timer(&engine, &timerfd).await?;
            }
            accept_res = listener.accept() => {
                match accept_res {
                    Ok((stream, _addr)) => {
                        let engine_c = Arc::clone(&engine);
                        let resched_c = Arc::clone(&reschedule_notify);
                        let shut_c = Arc::clone(&shutdown_notify);
                        tokio::spawn(serve_ipc_client(stream, engine_c, resched_c, shut_c));
                    }
                    Err(err) => {
                        warn!(%err, "IPC accept error");
                    }
                }
            }
            _ = async {
                if let Some(ref mut ticker) = watchdog_tick {
                    ticker.tick().await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {
                notify_systemd("WATCHDOG=1");
            }
            _ = shutdown_notify.notified() => {
                info!("shutdown requested via IPC");
                break;
            }
            _ = tokio::signal::ctrl_c() => {
                info!("received SIGINT; shutting down");
                break;
            }
            _ = sigterm.recv() => {
                info!("received SIGTERM; shutting down");
                break;
            }
        }
    }

    notify_systemd("STOPPING=1");
    let _ = std::fs::remove_file(&socket_path);
    Ok(())
}

async fn arm_next_timer<C: Clock, N: Notifier>(
    engine: &SchedulerEngine<C, N>,
    timerfd: &KernelTimerFd,
) -> Result<(), DaemonError> {
    let next = engine.next_wakeup_utc().await?;
    timerfd.arm(next)?;
    Ok(())
}

