use notify_notes_core::CoreError;
use notify_notes_store::StoreError;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum BackupError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("store error: {0}")]
    Store(#[from] StoreError),

    #[error("core error: {0}")]
    Core(#[from] CoreError),

    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("http error: {0}")]
    Http(#[from] reqwest::Error),

    #[error("encryption/decryption error: {0}")]
    Crypto(String),

    #[error("checksum verification failed: expected {expected}, got {actual}")]
    ChecksumMismatch { expected: String, actual: String },

    #[error("invalid backup archive format: {0}")]
    InvalidArchive(String),

    #[error("secret keyring error: {0}")]
    Keyring(String),

    #[error("oauth/drive error: {0}")]
    Drive(String),
}

