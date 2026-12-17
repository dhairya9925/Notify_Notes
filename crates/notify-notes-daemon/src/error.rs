use notify_notes_backup::BackupError;
use notify_notes_core::CoreError;
use notify_notes_store::StoreError;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum DaemonError {
    #[error("store error: {0}")]
    Store(#[from] StoreError),

    #[error("core error: {0}")]
    Core(#[from] CoreError),

    #[error("backup error: {0}")]
    Backup(#[from] BackupError),

    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("dbus error: {0}")]
    Dbus(#[from] zbus::Error),

    #[error("another daemon instance is already running (lock held on {0})")]
    AlreadyRunning(String),
}

