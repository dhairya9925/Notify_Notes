use std::path::Path;

use chrono::{DateTime, Utc};
use rusqlite::{backup::Backup, params, Connection};
use tracing::info;

use crate::error::StoreError;

struct Migration {
    version: i64,
    name: &'static str,
    sql: &'static str,
}

const MIGRATIONS: &[Migration] = &[Migration {
    version: 1,
    name: "initial_schema",
    sql: r#"
CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    content_md TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK(status IN ('note', 'todo', 'done')),
    is_pinned INTEGER NOT NULL DEFAULT 0,
    tags_json TEXT NOT NULL DEFAULT '[]',
    tags_text TEXT NOT NULL DEFAULT '',
    due_at_utc TEXT,
    checklist_done INTEGER NOT NULL DEFAULT 0,
    checklist_total INTEGER NOT NULL DEFAULT 0,
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL,
    completed_at_utc TEXT,
    deleted_at_utc TEXT
);

CREATE INDEX IF NOT EXISTS idx_items_deleted ON items(deleted_at_utc);
CREATE INDEX IF NOT EXISTS idx_items_updated ON items(updated_at_utc);
CREATE INDEX IF NOT EXISTS idx_items_due ON items(due_at_utc);

CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
    title,
    content_md,
    tags_text,
    content='items',
    content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS items_fts_ai AFTER INSERT ON items BEGIN
    INSERT INTO items_fts(rowid, title, content_md, tags_text)
    VALUES (new.rowid, new.title, new.content_md, new.tags_text);
END;

CREATE TRIGGER IF NOT EXISTS items_fts_ad AFTER DELETE ON items BEGIN
    INSERT INTO items_fts(items_fts, rowid, title, content_md, tags_text)
    VALUES ('delete', old.rowid, old.title, old.content_md, old.tags_text);
END;

CREATE TRIGGER IF NOT EXISTS items_fts_au AFTER UPDATE ON items BEGIN
    INSERT INTO items_fts(items_fts, rowid, title, content_md, tags_text)
    VALUES ('delete', old.rowid, old.title, old.content_md, old.tags_text);
    INSERT INTO items_fts(rowid, title, content_md, tags_text)
    VALUES (new.rowid, new.title, new.content_md, new.tags_text);
END;

CREATE TABLE IF NOT EXISTS reminders (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    trigger_at_utc TEXT NOT NULL,
    timezone TEXT NOT NULL,
    rrule TEXT,
    recurrence_mode TEXT NOT NULL CHECK(recurrence_mode IN ('fixed_schedule', 'after_completion')),
    state TEXT NOT NULL CHECK(state IN ('scheduled', 'fired', 'snoozed', 'acknowledged', 'skipped')),
    fired_at_utc TEXT,
    snoozed_until_utc TEXT,
    acknowledged_at_utc TEXT,
    is_critical INTEGER NOT NULL DEFAULT 0,
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reminders_item ON reminders(item_id);
CREATE INDEX IF NOT EXISTS idx_reminders_state_trigger ON reminders(state, trigger_at_utc);
CREATE INDEX IF NOT EXISTS idx_reminders_snooze ON reminders(state, snoozed_until_utc);

CREATE TABLE IF NOT EXISTS reminder_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reminder_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    detail TEXT,
    occurred_at_utc TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reminder_events_item ON reminder_events(item_id, occurred_at_utc);
"#,
},
Migration {
    version: 2,
    name: "drawings_and_blobs",
    sql: r#"
CREATE TABLE IF NOT EXISTS item_drawings (
    item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    scene_json TEXT NOT NULL,
    svg_preview TEXT NOT NULL DEFAULT '',
    updated_at_utc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drawing_blobs (
    blob_id TEXT NOT NULL,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    mime_type TEXT NOT NULL,
    data BLOB NOT NULL,
    byte_size INTEGER NOT NULL,
    created_at_utc TEXT NOT NULL,
    PRIMARY KEY (item_id, blob_id)
);

CREATE INDEX IF NOT EXISTS idx_drawing_blobs_item ON drawing_blobs(item_id);
"#,
}];

/// Runs pending versioned migrations inside transactions.
/// If existing user data is present and migrations are pending, creates an automatic
/// pre-migration SQLite online backup before modifying the schema.
pub fn run_migrations(
    conn: &mut Connection,
    snapshots_dir: Option<&Path>,
    now_utc: DateTime<Utc>,
) -> Result<(), StoreError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at_utc TEXT NOT NULL
        );",
    )?;

    let current_version: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
        [],
        |row| row.get(0),
    )?;

    let pending: Vec<&Migration> = MIGRATIONS
        .iter()
        .filter(|m| m.version > current_version)
        .collect();

    if pending.is_empty() {
        return Ok(());
    }

    if current_version > 0 {
        if let Some(dir) = snapshots_dir {
            std::fs::create_dir_all(dir)?;
            let target_version = pending.last().map(|m| m.version).unwrap_or(current_version);
            let filename = format!(
                "pre-migration-v{}-to-v{}-{}.db",
                current_version,
                target_version,
                now_utc.format("%Y%m%dT%H%M%SZ")
            );
            let backup_path = dir.join(filename);
            create_sqlite_backup(conn, &backup_path)?;
            info!(
                path = %backup_path.display(),
                from_version = current_version,
                to_version = target_version,
                "created automatic pre-migration backup"
            );
        }
    }

    for migration in pending {
        let tx = conn.transaction()?;
        tx.execute_batch(migration.sql)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, applied_at_utc) VALUES (?1, ?2, ?3)",
            params![migration.version, migration.name, now_utc.to_rfc3339()],
        )?;
        tx.commit()?;
        info!(
            version = migration.version,
            name = migration.name,
            "applied database migration"
        );
    }

    Ok(())
}

/// Safely copies the live SQLite database using SQLite's online Backup API,
/// writing first to a temporary file and atomically renaming into place.
pub fn create_sqlite_backup(src_conn: &Connection, dest_path: &Path) -> Result<(), StoreError> {
    if let Some(parent) = dest_path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let tmp_path = dest_path.with_extension("db.tmp");
    if tmp_path.exists() {
        std::fs::remove_file(&tmp_path)?;
    }

    {
        let mut dst_conn = Connection::open(&tmp_path)?;
        {
            let backup = Backup::new(src_conn, &mut dst_conn)?;
            backup.run_to_completion(100, std::time::Duration::from_millis(5), None)?;
        }
        dst_conn.execute_batch("PRAGMA synchronous = FULL;")?;
    }

    std::fs::rename(&tmp_path, dest_path)?;
    Ok(())
}

