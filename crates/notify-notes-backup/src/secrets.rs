use std::collections::HashMap;
use std::sync::RwLock;

use crate::error::BackupError;

const SERVICE_NAME: &str = "io.github.dhairya9925.notifynotes";

/// Secret storage abstraction (backed by GNOME Keyring / Secret Service in production).
pub trait SecretStore: Send + Sync {
    fn get_secret(&self, key: &str) -> Result<Option<String>, BackupError>;
    fn set_secret(&self, key: &str, value: &str) -> Result<(), BackupError>;
    fn delete_secret(&self, key: &str) -> Result<(), BackupError>;
}

/// System keyring adapter talking to GNOME Keyring / freedesktop Secret Service.
/// Runs each D-Bus Secret Service operation on a dedicated OS thread so it never
/// conflicts with an outer single-threaded Tokio runtime.
#[derive(Debug, Default)]
pub struct KeyringSecretStore;

impl SecretStore for KeyringSecretStore {
    fn get_secret(&self, key: &str) -> Result<Option<String>, BackupError> {
        let key = key.to_string();
        std::thread::spawn(move || {
            let entry = keyring::Entry::new(SERVICE_NAME, &key)
                .map_err(|e| BackupError::Keyring(e.to_string()))?;
            match entry.get_password() {
                Ok(val) => Ok(Some(val)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(err) => Err(BackupError::Keyring(err.to_string())),
            }
        })
        .join()
        .map_err(|_| BackupError::Keyring("keyring thread panicked".to_string()))?
    }

    fn set_secret(&self, key: &str, value: &str) -> Result<(), BackupError> {
        let key = key.to_string();
        let value = value.to_string();
        std::thread::spawn(move || {
            let entry = keyring::Entry::new(SERVICE_NAME, &key)
                .map_err(|e| BackupError::Keyring(e.to_string()))?;
            entry
                .set_password(&value)
                .map_err(|e| BackupError::Keyring(e.to_string()))
        })
        .join()
        .map_err(|_| BackupError::Keyring("keyring thread panicked".to_string()))?
    }

    fn delete_secret(&self, key: &str) -> Result<(), BackupError> {
        let key = key.to_string();
        std::thread::spawn(move || {
            let entry = keyring::Entry::new(SERVICE_NAME, &key)
                .map_err(|e| BackupError::Keyring(e.to_string()))?;
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(err) => Err(BackupError::Keyring(err.to_string())),
            }
        })
        .join()
        .map_err(|_| BackupError::Keyring("keyring thread panicked".to_string()))?
    }
}

/// In-memory secret store for deterministic offline tests.
#[derive(Debug, Default)]
pub struct InMemorySecretStore {
    secrets: RwLock<HashMap<String, String>>,
}

impl SecretStore for InMemorySecretStore {
    fn get_secret(&self, key: &str) -> Result<Option<String>, BackupError> {
        Ok(self
            .secrets
            .read()
            .map_err(|_| BackupError::Keyring("lock poisoned".to_string()))?
            .get(key)
            .cloned())
    }

    fn set_secret(&self, key: &str, value: &str) -> Result<(), BackupError> {
        self.secrets
            .write()
            .map_err(|_| BackupError::Keyring("lock poisoned".to_string()))?
            .insert(key.to_string(), value.to_string());
        Ok(())
    }

    fn delete_secret(&self, key: &str) -> Result<(), BackupError> {
        self.secrets
            .write()
            .map_err(|_| BackupError::Keyring("lock poisoned".to_string()))?
            .remove(key);
        Ok(())
    }
}
