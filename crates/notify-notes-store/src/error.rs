use notify_notes_core::CoreError;
use thiserror::Error;

/// Errors returned by the SQLite persistence layer.
#[derive(Debug, Error)]
pub enum StoreError {
    #[error("database error: {0}")]
    Sqlite(#[from] rusqlite::Error),

    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("core domain error: {0}")]
    Core(#[from] CoreError),

    #[error("database integrity check failed: {0}")]
    IntegrityCheckFailed(String),

    #[error("invalid database timestamp or enum in column '{column}': '{value}'")]
    CorruptRow { column: &'static str, value: String },
}

