pub mod archive;
pub mod crypto;
pub mod drive;
pub mod error;
pub mod manager;
pub mod secrets;

pub use archive::{
    build_open_archive_bytes, export_to_folder, import_from_folder, parse_open_archive_bytes,
};
pub use crypto::{
    inspect_envelope_header, open_backup_payload, seal_backup_payload, sha256_hex,
    BackupEnvelopeHeader,
};
pub use drive::{
    parse_google_oauth_client_json, select_backups_to_prune, BackupUploader,
    GoogleDriveUploader, GoogleOAuthClientConfig, DRIVE_BACKUP_FOLDER_NAME, DRIVE_FILE_SCOPE,
    KEYRING_BACKUP_PASSPHRASE, KEYRING_OAUTH_CLIENT, KEYRING_REFRESH_TOKEN,
};
pub use error::BackupError;
pub use manager::{BackupManager, BackupMetadataState};
pub use secrets::{InMemorySecretStore, KeyringSecretStore, SecretStore};
