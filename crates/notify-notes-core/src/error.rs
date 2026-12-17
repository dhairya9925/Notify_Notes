use thiserror::Error;

/// Errors shared across domain logic, storage, IPC, and daemon layers.
#[derive(Debug, Error)]
pub enum CoreError {
    #[error("invalid timezone '{0}'")]
    InvalidTimezone(String),

    #[error("invalid recurrence rule '{0}': {1}")]
    InvalidRrule(String, String),

    #[error("invalid input: {0}")]
    Validation(String),

    #[error("not found: {0}")]
    NotFound(String),

    #[error("serialization error: {0}")]
    Serialization(#[from] serde_json::Error),
}

