use std::path::{Path, PathBuf};
use std::sync::Arc;

use chrono::{DateTime, Duration, Utc};
use notify_notes_core::{BackupBundle, BackupStatusInfo, RemoteBackupEntry};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use tracing::{info, warn};

use crate::archive::{build_open_archive_bytes, parse_open_archive_bytes};
use crate::crypto::{open_backup_payload, seal_backup_payload};
use crate::drive::{
    parse_google_oauth_client_json, select_backups_to_prune, BackupUploader,
    KEYRING_BACKUP_PASSPHRASE, KEYRING_OAUTH_CLIENT, KEYRING_REFRESH_TOKEN,
};
use crate::error::BackupError;
use crate::secrets::SecretStore;

const DEFAULT_KEEP_DAILY: usize = 7;
const DEFAULT_KEEP_WEEKLY: usize = 4;

/// Strictly non-secret backup metadata persisted to `$XDG_CONFIG_HOME/notify-notes/backup_state.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupMetadataState {
    #[serde(default = "default_true")]
    pub encryption_enabled: bool,
    pub last_backup_at_utc: Option<DateTime<Utc>>,
    #[serde(default = "default_never")]
    pub last_backup_status: String,
    pub last_backup_error: Option<String>,
    #[serde(default)]
    pub consecutive_failures: u32,
    pub next_retry_at_utc: Option<DateTime<Utc>>,
}

fn default_true() -> bool {
    true
}

fn default_never() -> String {
    "Never backed up".to_string()
}

impl Default for BackupMetadataState {
    fn default() -> Self {
        Self {
            encryption_enabled: true,
            last_backup_at_utc: None,
            last_backup_status: default_never(),
            last_backup_error: None,
            consecutive_failures: 0,
            next_retry_at_utc: None,
        }
    }
}

/// Coordinates secret storage (GNOME Keyring), encryption, retention pruning,
/// offline exponential backoff retries, and pluggable upload/restore.
pub struct BackupManager {
    state_path: PathBuf,
    secrets: Arc<dyn SecretStore>,
    uploader: Arc<dyn BackupUploader>,
    state: Mutex<BackupMetadataState>,
}

impl BackupManager {
    pub fn new(
        state_path: impl AsRef<Path>,
        secrets: Arc<dyn SecretStore>,
        uploader: Arc<dyn BackupUploader>,
    ) -> Self {
        let state_path = state_path.as_ref().to_path_buf();
        let initial = load_state_file(&state_path);
        Self {
            state_path,
            secrets,
            uploader,
            state: Mutex::new(initial),
        }
    }

    pub async fn status(&self) -> Result<BackupStatusInfo, BackupError> {
        let st = self.state.lock().await.clone();
        let has_oauth_client = self.secrets.get_secret(KEYRING_OAUTH_CLIENT)?.is_some();
        let drive_connected = self.secrets.get_secret(KEYRING_REFRESH_TOKEN)?.is_some();
        let has_passphrase = self.secrets.get_secret(KEYRING_BACKUP_PASSPHRASE)?.is_some();

        Ok(BackupStatusInfo {
            drive_connected,
            has_oauth_client,
            encryption_enabled: st.encryption_enabled,
            has_passphrase,
            folder_name: self.uploader.folder_name().to_string(),
            last_backup_at_utc: st.last_backup_at_utc,
            last_backup_status: st.last_backup_status,
            last_backup_error: st.last_backup_error,
            consecutive_failures: st.consecutive_failures,
            next_retry_at_utc: st.next_retry_at_utc,
        })
    }

    pub async fn set_encryption(
        &self,
        enabled: bool,
        passphrase: Option<&str>,
    ) -> Result<BackupStatusInfo, BackupError> {
        if let Some(pass) = passphrase {
            if !pass.is_empty() {
                self.secrets.set_secret(KEYRING_BACKUP_PASSPHRASE, pass)?;
            }
        }
        {
            let mut st = self.state.lock().await;
            st.encryption_enabled = enabled;
            save_state_file(&self.state_path, &st)?;
        }
        self.status().await
    }

    pub async fn import_oauth_client_file(&self, path: &Path) -> Result<BackupStatusInfo, BackupError> {
        let raw = std::fs::read_to_string(path)?;
        let _ = parse_google_oauth_client_json(&raw)?;
        self.secrets.set_secret(KEYRING_OAUTH_CLIENT, &raw)?;
        self.status().await
    }

    pub async fn disconnect_drive(&self) -> Result<BackupStatusInfo, BackupError> {
        self.secrets.delete_secret(KEYRING_REFRESH_TOKEN)?;
        self.status().await
    }

    /// Packages `bundle` into an open `.tar.gz`, optionally encrypts with AES-256-GCM,
    /// uploads to the configured uploader, and applies retention pruning.
    pub async fn backup_bundle(
        &self,
        bundle: &BackupBundle,
        now_utc: DateTime<Utc>,
    ) -> Result<RemoteBackupEntry, BackupError> {
        let encryption_enabled = self.state.lock().await.encryption_enabled;
        let passphrase = if encryption_enabled {
            let pass = self
                .secrets
                .get_secret(KEYRING_BACKUP_PASSPHRASE)?
                .filter(|p| !p.is_empty())
                .ok_or_else(|| {
                    BackupError::Crypto(
                        "encryption is enabled; set a backup passphrase first".to_string(),
                    )
                })?;
            Some(pass)
        } else {
            None
        };

        let tgz = build_open_archive_bytes(bundle)?;
        let envelope = seal_backup_payload(&tgz, passphrase.as_deref())?;
        let ext = if passphrase.is_some() {
            "enc.nnbk"
        } else {
            "nnbk"
        };
        let filename = format!("notify-notes-{}.{ext}", now_utc.format("%Y%m%dT%H%M%SZ"));

        match self
            .uploader
            .upload_backup(&filename, &envelope, passphrase.is_some())
            .await
        {
            Ok(entry) => {
                // Prune older remote backups according to daily/weekly retention.
                if let Ok(all) = self.uploader.list_backups().await {
                    for old_id in select_backups_to_prune(&all, DEFAULT_KEEP_DAILY, DEFAULT_KEEP_WEEKLY)
                    {
                        if let Err(err) = self.uploader.delete_backup(&old_id).await {
                            warn!(%err, file_id = %old_id, "failed pruning old remote backup");
                        }
                    }
                }

                let mut st = self.state.lock().await;
                st.last_backup_at_utc = Some(now_utc);
                st.last_backup_status = "Backup succeeded".to_string();
                st.last_backup_error = None;
                st.consecutive_failures = 0;
                st.next_retry_at_utc = None;
                save_state_file(&self.state_path, &st)?;

                info!(filename = %entry.name, size_bytes = entry.size_bytes, "remote backup uploaded");
                Ok(entry)
            }
            Err(err) => {
                let mut st = self.state.lock().await;
                st.consecutive_failures = st.consecutive_failures.saturating_add(1);
                let backoff_mins = (1i64 << st.consecutive_failures.min(6)).min(60);
                st.next_retry_at_utc = Some(now_utc + Duration::minutes(backoff_mins));
                st.last_backup_status = "Backup failed (retry queued)".to_string();
                st.last_backup_error = Some(err.to_string());
                let _ = save_state_file(&self.state_path, &st);
                Err(err)
            }
        }
    }

    pub async fn list_remote_backups(&self) -> Result<Vec<RemoteBackupEntry>, BackupError> {
        self.uploader.list_backups().await
    }

    /// Downloads, decrypts (if needed), verifies SHA-256 checksum, and parses the remote archive.
    pub async fn fetch_and_verify_remote_backup(
        &self,
        file_id: &str,
        passphrase_override: Option<&str>,
    ) -> Result<BackupBundle, BackupError> {
        let bytes = self.uploader.download_backup(file_id).await?;
        let stored_pass = self.secrets.get_secret(KEYRING_BACKUP_PASSPHRASE)?;
        let effective_pass = passphrase_override
            .filter(|s| !s.is_empty())
            .or(stored_pass.as_deref());

        let (_hdr, tgz) = open_backup_payload(&bytes, effective_pass)?;
        parse_open_archive_bytes(&tgz)
    }
}

fn load_state_file(path: &Path) -> BackupMetadataState {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return BackupMetadataState::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_state_file(path: &Path, state: &BackupMetadataState) -> Result<(), BackupError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(state)?)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

