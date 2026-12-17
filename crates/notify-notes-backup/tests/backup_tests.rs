use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use chrono::{DateTime, Duration, Utc};
use notify_notes_backup::{
    build_open_archive_bytes, export_to_folder, import_from_folder, open_backup_payload,
    parse_google_oauth_client_json, parse_open_archive_bytes, seal_backup_payload,
    select_backups_to_prune, BackupError, BackupManager, BackupUploader, InMemorySecretStore,
    SecretStore, KEYRING_BACKUP_PASSPHRASE,
};
use notify_notes_core::{
    CreateItemInput, CreateReminderInput, ItemStatus, RecurrenceMode, RemoteBackupEntry,
};
use notify_notes_store::SqliteStore;
use tempfile::tempdir;

fn t(iso: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(iso)
        .unwrap()
        .with_timezone(&Utc)
}

struct MockUploader {
    fail: AtomicBool,
    files: Mutex<HashMap<String, (RemoteBackupEntry, Vec<u8>)>>,
}

impl MockUploader {
    fn new() -> Self {
        Self {
            fail: AtomicBool::new(false),
            files: Mutex::new(HashMap::new()),
        }
    }
}

impl BackupUploader for MockUploader {
    fn folder_name(&self) -> &str {
        "Notes App Backups"
    }

    fn list_backups<'a>(
        &'a self,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<RemoteBackupEntry>, BackupError>> + Send + 'a>>
    {
        Box::pin(async move {
            let map = self.files.lock().unwrap();
            let mut list: Vec<RemoteBackupEntry> =
                map.values().map(|(e, _)| e.clone()).collect();
            list.sort_by(|a, b| b.created_at_utc.cmp(&a.created_at_utc));
            Ok(list)
        })
    }

    fn upload_backup<'a>(
        &'a self,
        filename: &'a str,
        bytes: &'a [u8],
        encrypted: bool,
    ) -> Pin<Box<dyn Future<Output = Result<RemoteBackupEntry, BackupError>> + Send + 'a>> {
        Box::pin(async move {
            if self.fail.load(Ordering::SeqCst) {
                return Err(BackupError::Drive("simulated offline outage".to_string()));
            }
            let id = format!("file-{}", filename);
            let entry = RemoteBackupEntry {
                id: id.clone(),
                name: filename.to_string(),
                size_bytes: bytes.len() as u64,
                created_at_utc: Utc::now(),
                encrypted,
            };
            self.files
                .lock()
                .unwrap()
                .insert(id, (entry.clone(), bytes.to_vec()));
            Ok(entry)
        })
    }

    fn download_backup<'a>(
        &'a self,
        file_id: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, BackupError>> + Send + 'a>> {
        Box::pin(async move {
            self.files
                .lock()
                .unwrap()
                .get(file_id)
                .map(|(_, b)| b.clone())
                .ok_or_else(|| BackupError::Drive(format!("missing file {file_id}")))
        })
    }

    fn delete_backup<'a>(
        &'a self,
        file_id: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), BackupError>> + Send + 'a>> {
        Box::pin(async move {
            self.files.lock().unwrap().remove(file_id);
            Ok(())
        })
    }
}

#[test]
fn encryption_roundtrip_and_tamper_checksum_rejection() {
    let payload = b"sample tar gzip bytes for notify notes";
    let sealed = seal_backup_payload(payload, Some("correct-horse-battery")).unwrap();

    // Wrong passphrase rejected.
    assert!(open_backup_payload(&sealed, Some("wrong-pass")).is_err());

    // Corrupted ciphertext rejected.
    let mut tampered = sealed.clone();
    let last = tampered.len() - 1;
    tampered[last] ^= 0xFF;
    assert!(open_backup_payload(&tampered, Some("correct-horse-battery")).is_err());

    // Valid passphrase succeeds.
    let (hdr, opened) = open_backup_payload(&sealed, Some("correct-horse-battery")).unwrap();
    assert!(hdr.encrypted);
    assert_eq!(opened, payload);

    // Unencrypted checksum tamper detection.
    let plain_sealed = seal_backup_payload(payload, None).unwrap();
    let mut plain_tampered = plain_sealed.clone();
    let idx = plain_tampered.len() - 2;
    plain_tampered[idx] ^= 0x01;
    assert!(matches!(
        open_backup_payload(&plain_tampered, None),
        Err(BackupError::ChecksumMismatch { .. })
    ));
}

#[test]
fn open_archive_and_folder_export_import_roundtrip() {
    let now = t("2026-12-17T10:00:00Z");
    let mut store = SqliteStore::open_in_memory(now).unwrap();
    store
        .create_item(
            CreateItemInput {
                title: "Fedora Upgrade Plan".into(),
                content_md: "- [x] Backup Drive\n- [ ] Reboot".into(),
                status: ItemStatus::Todo,
                is_pinned: true,
                tags: vec!["fedora".into()],
                due_at_utc: Some(now + Duration::days(1)),
            },
            now,
        )
        .unwrap();

    let bundle = store.export_backup_bundle(now).unwrap();
    let tgz = build_open_archive_bytes(&bundle).unwrap();
    let parsed = parse_open_archive_bytes(&tgz).unwrap();
    assert_eq!(parsed.items.len(), 1);
    assert_eq!(parsed.items[0].title, "Fedora Upgrade Plan");

    // Folder export + re-import.
    let dir = tempdir().unwrap();
    let export_dir = dir.path().join("export");
    let count = export_to_folder(&bundle, &export_dir).unwrap();
    assert_eq!(count, 1);
    assert!(export_dir.join("manifest.json").exists());
    assert!(export_dir.join("notes").exists());

    let imported = import_from_folder(&export_dir).unwrap();
    assert_eq!(imported.items.len(), 1);

    // Markdown-only folder fallback (e.g. Obsidian vault without manifest.json).
    std::fs::remove_file(export_dir.join("manifest.json")).unwrap();
    let md_only = import_from_folder(&export_dir).unwrap();
    assert_eq!(md_only.items.len(), 1);
}

#[tokio::test]
async fn wipe_profile_and_restore_with_pre_restore_safety_snapshot_and_backoff() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join("notify_notes.db");
    let snaps_dir = dir.path().join("snapshots");
    let state_path = dir.path().join("backup_state.json");

    let now = t("2026-12-17T12:00:00Z");
    let mut store = SqliteStore::open(&db_path, &snaps_dir, now).unwrap();

    let item = store
        .create_item(
            CreateItemInput {
                title: "Important Tax Docs".into(),
                content_md: "- [ ] File return".into(),
                status: ItemStatus::Todo,
                is_pinned: true,
                tags: vec!["finance".into()],
                due_at_utc: Some(now + Duration::days(2)),
            },
            now,
        )
        .unwrap();
    store
        .add_reminder(
            CreateReminderInput {
                item_id: item.id,
                trigger_at_utc: now + Duration::hours(4),
                timezone: "UTC".into(),
                rrule: Some("FREQ=YEARLY;INTERVAL=1".into()),
                recurrence_mode: RecurrenceMode::FixedSchedule,
                is_critical: true,
            },
            now,
        )
        .unwrap();

    let secrets = Arc::new(InMemorySecretStore::default());
    secrets
        .set_secret(KEYRING_BACKUP_PASSPHRASE, "super-secret-pass")
        .unwrap();
    let uploader = Arc::new(MockUploader::new());
    let mgr = BackupManager::new(&state_path, secrets, uploader.clone());

    let bundle = store.export_backup_bundle(now).unwrap();

    // Simulate offline failure -> exponential backoff queued.
    uploader.fail.store(true, Ordering::SeqCst);
    assert!(mgr.backup_bundle(&bundle, now).await.is_err());
    let st_err = mgr.status().await.unwrap();
    assert_eq!(st_err.consecutive_failures, 1);
    assert!(st_err.next_retry_at_utc.is_some());

    // Recover network -> backup succeeds.
    uploader.fail.store(false, Ordering::SeqCst);
    let entry = mgr.backup_bundle(&bundle, now + Duration::minutes(5)).await.unwrap();
    assert!(entry.encrypted);
    assert_eq!(mgr.status().await.unwrap().consecutive_failures, 0);

    // Wipe local data (simulate fresh or overwritten profile).
    drop(store);
    std::fs::remove_file(&db_path).unwrap();
    let mut wiped_store = SqliteStore::open(&db_path, &snaps_dir, now + Duration::hours(1)).unwrap();
    wiped_store
        .create_item(
            CreateItemInput {
                title: "Temporary Local Note Before Restore".into(),
                content_md: "".into(),
                status: ItemStatus::Note,
                is_pinned: false,
                tags: vec![],
                due_at_utc: None,
            },
            now + Duration::hours(1),
        )
        .unwrap();

    // Restore from encrypted remote backup.
    let verified_bundle = mgr
        .fetch_and_verify_remote_backup(&entry.id, None)
        .await
        .unwrap();
    let restore_res = wiped_store
        .restore_from_bundle(&verified_bundle, now + Duration::hours(1))
        .unwrap();

    assert_eq!(restore_res.restored_items, 1);
    assert_eq!(restore_res.restored_reminders, 1);
    assert!(restore_res
        .safety_snapshot
        .as_ref()
        .unwrap()
        .filename
        .starts_with("snapshot-"));

    // Verify FTS5 search & reminders are intact after restore.
    assert_eq!(wiped_store.search_items("Tax").unwrap().len(), 1);
    assert_eq!(wiped_store.list_item_reminders(item.id).unwrap().len(), 1);
}

#[test]
fn retention_policy_keeps_daily_and_weekly_and_parses_oauth_json() {
    let base = t("2026-12-20T12:00:00Z");
    let entries: Vec<RemoteBackupEntry> = (0..20)
        .map(|d| RemoteBackupEntry {
            id: format!("b{d}"),
            name: format!("backup-{d}.enc.nnbk"),
            size_bytes: 1024,
            created_at_utc: base - Duration::days(d),
            encrypted: true,
        })
        .collect();

    let to_prune = select_backups_to_prune(&entries, 3, 2);
    // Keeps 3 newest daily + 2 distinct weekly -> prunes 15 older snapshots.
    assert_eq!(to_prune.len(), 15);

    let oauth_raw = r#"{
        "installed": {
            "client_id": "12345.apps.googleusercontent.com",
            "client_secret": "secret-abc",
            "auth_uri": "https://accounts.google.com/o/oauth2/auth",
            "token_uri": "https://oauth2.googleapis.com/token"
        }
    }"#;
    let parsed = parse_google_oauth_client_json(oauth_raw).unwrap();
    assert_eq!(parsed.client_id, "12345.apps.googleusercontent.com");
    assert_eq!(parsed.client_secret.as_deref(), Some("secret-abc"));
}

