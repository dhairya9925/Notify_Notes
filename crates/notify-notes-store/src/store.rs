use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use notify_notes_core::{
    count_checklist, next_occurrence_utc, parse_timezone, validate_rrule, BackupBundle,
    ChecklistProgress, CoreError, CreateItemInput, CreateReminderInput, DrawingBlob, Item,
    ItemDrawing, ItemStatus, MissedReminder, RecurrenceMode, Reminder, ReminderEvent,
    ReminderState, RestoreResult, SnapshotInfo, UpdateItemInput,
};
use rusqlite::{params, Connection, OptionalExtension, Row};
use tracing::info;
use uuid::Uuid;

use crate::error::StoreError;
use crate::migrations::{create_sqlite_backup, run_migrations};

const DEFAULT_MAX_ROLLING_SNAPSHOTS: usize = 15;
const TRASH_RETENTION_DAYS: i64 = 30;
const MAX_DRAWING_BLOB_BYTES: usize = 5 * 1024 * 1024;

/// Single-writer SQLite persistence engine for Notify Notes.
pub struct SqliteStore {
    conn: Connection,
    db_path: PathBuf,
    snapshots_dir: Option<PathBuf>,
    max_rolling_snapshots: usize,
}

impl SqliteStore {
    /// Opens or creates a persistent SQLite store with WAL, FULL synchronous mode,
    /// integrity check on startup, and transactional versioned migrations.
    pub fn open(
        db_path: impl AsRef<Path>,
        snapshots_dir: impl AsRef<Path>,
        now_utc: DateTime<Utc>,
    ) -> Result<Self, StoreError> {
        let db_path = db_path.as_ref().to_path_buf();
        let snapshots_dir = snapshots_dir.as_ref().to_path_buf();

        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::create_dir_all(&snapshots_dir)?;

        let mut conn = Connection::open(&db_path)?;
        configure_connection(&conn)?;
        verify_integrity(&conn)?;
        run_migrations(&mut conn, Some(&snapshots_dir), now_utc)?;

        Ok(Self {
            conn,
            db_path,
            snapshots_dir: Some(snapshots_dir),
            max_rolling_snapshots: DEFAULT_MAX_ROLLING_SNAPSHOTS,
        })
    }

    /// Opens an in-memory SQLite store for unit and simulated-clock tests.
    pub fn open_in_memory(now_utc: DateTime<Utc>) -> Result<Self, StoreError> {
        let mut conn = Connection::open_in_memory()?;
        configure_connection(&conn)?;
        verify_integrity(&conn)?;
        run_migrations(&mut conn, None, now_utc)?;

        Ok(Self {
            conn,
            db_path: PathBuf::from(":memory:"),
            snapshots_dir: None,
            max_rolling_snapshots: DEFAULT_MAX_ROLLING_SNAPSHOTS,
        })
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    pub fn set_max_rolling_snapshots(&mut self, max: usize) {
        self.max_rolling_snapshots = max.max(1);
    }

    // -------------------------------------------------------------------------
    // Items (Unified Notes & Tasks)
    // -------------------------------------------------------------------------

    pub fn create_item(
        &mut self,
        input: CreateItemInput,
        now_utc: DateTime<Utc>,
    ) -> Result<Item, StoreError> {
        let title = input.title.trim().to_string();
        if title.is_empty() {
            return Err(CoreError::Validation("item title cannot be empty".to_string()).into());
        }

        let id = Uuid::new_v4();
        let tags = normalize_tags(&input.tags);
        let tags_json = serde_json::to_string(&tags).map_err(CoreError::from)?;
        let tags_text = tags.join(" ");
        let checklist = count_checklist(&input.content_md);
        let completed_at_utc = if input.status == ItemStatus::Done {
            Some(now_utc)
        } else {
            None
        };

        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO items (
                id, title, content_md, status, is_pinned, tags_json, tags_text,
                due_at_utc, checklist_done, checklist_total,
                created_at_utc, updated_at_utc, completed_at_utc, deleted_at_utc
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, NULL)",
            params![
                id.to_string(),
                title,
                input.content_md,
                input.status.as_str(),
                bool_to_i64(input.is_pinned),
                tags_json,
                tags_text,
                input.due_at_utc.map(|d| d.to_rfc3339()),
                checklist.done as i64,
                checklist.total as i64,
                now_utc.to_rfc3339(),
                now_utc.to_rfc3339(),
                completed_at_utc.map(|d| d.to_rfc3339()),
            ],
        )?;
        tx.commit()?;

        self.get_item(id)?
            .ok_or_else(|| StoreError::Core(CoreError::NotFound(id.to_string())))
    }

    pub fn get_item(&self, id: Uuid) -> Result<Option<Item>, StoreError> {
        self.conn
            .query_row(
                "SELECT id, title, content_md, status, is_pinned, tags_json,
                        due_at_utc, checklist_done, checklist_total,
                        created_at_utc, updated_at_utc, completed_at_utc, deleted_at_utc
                 FROM items WHERE id = ?1",
                params![id.to_string()],
                row_to_item,
            )
            .optional()
            .map_err(StoreError::from)
    }

    pub fn list_items(&self, include_deleted: bool) -> Result<Vec<Item>, StoreError> {
        let sql = if include_deleted {
            "SELECT id, title, content_md, status, is_pinned, tags_json,
                    due_at_utc, checklist_done, checklist_total,
                    created_at_utc, updated_at_utc, completed_at_utc, deleted_at_utc
             FROM items
             ORDER BY is_pinned DESC, updated_at_utc DESC"
        } else {
            "SELECT id, title, content_md, status, is_pinned, tags_json,
                    due_at_utc, checklist_done, checklist_total,
                    created_at_utc, updated_at_utc, completed_at_utc, deleted_at_utc
             FROM items
             WHERE deleted_at_utc IS NULL
             ORDER BY is_pinned DESC, updated_at_utc DESC"
        };

        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map([], row_to_item)?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        Ok(items)
    }

    pub fn update_item(
        &mut self,
        id: Uuid,
        patch: UpdateItemInput,
        now_utc: DateTime<Utc>,
    ) -> Result<Item, StoreError> {
        let existing = self
            .get_item(id)?
            .ok_or_else(|| StoreError::Core(CoreError::NotFound(format!("item {id}"))))?;

        let title = match patch.title {
            Some(t) => {
                let trimmed = t.trim().to_string();
                if trimmed.is_empty() {
                    return Err(
                        CoreError::Validation("item title cannot be empty".to_string()).into(),
                    );
                }
                trimmed
            }
            None => existing.title,
        };

        let content_md = patch.content_md.unwrap_or(existing.content_md);
        let checklist = count_checklist(&content_md);
        let status = patch.status.unwrap_or(existing.status);
        let is_pinned = patch.is_pinned.unwrap_or(existing.is_pinned);
        let tags = match patch.tags {
            Some(t) => normalize_tags(&t),
            None => existing.tags,
        };
        let tags_json = serde_json::to_string(&tags).map_err(CoreError::from)?;
        let tags_text = tags.join(" ");
        let due_at_utc = match patch.due_at_utc {
            Some(maybe_due) => maybe_due,
            None => existing.due_at_utc,
        };

        let completed_at_utc = match (existing.status, status) {
            (_, ItemStatus::Done) if existing.completed_at_utc.is_none() => Some(now_utc),
            (_, ItemStatus::Done) => existing.completed_at_utc,
            (_, ItemStatus::Note | ItemStatus::Todo) => None,
        };

        let tx = self.conn.transaction()?;
        tx.execute(
            "UPDATE items
             SET title = ?2,
                 content_md = ?3,
                 status = ?4,
                 is_pinned = ?5,
                 tags_json = ?6,
                 tags_text = ?7,
                 due_at_utc = ?8,
                 checklist_done = ?9,
                 checklist_total = ?10,
                 updated_at_utc = ?11,
                 completed_at_utc = ?12
             WHERE id = ?1",
            params![
                id.to_string(),
                title,
                content_md,
                status.as_str(),
                bool_to_i64(is_pinned),
                tags_json,
                tags_text,
                due_at_utc.map(|d| d.to_rfc3339()),
                checklist.done as i64,
                checklist.total as i64,
                now_utc.to_rfc3339(),
                completed_at_utc.map(|d| d.to_rfc3339()),
            ],
        )?;
        tx.commit()?;

        self.get_item(id)?
            .ok_or_else(|| StoreError::Core(CoreError::NotFound(format!("item {id}"))))
    }

    pub fn autosave_content(
        &mut self,
        id: Uuid,
        title: Option<String>,
        content_md: String,
        now_utc: DateTime<Utc>,
    ) -> Result<Item, StoreError> {
        self.update_item(
            id,
            UpdateItemInput {
                title,
                content_md: Some(content_md),
                ..Default::default()
            },
            now_utc,
        )
    }

    pub fn soft_delete_item(
        &mut self,
        id: Uuid,
        now_utc: DateTime<Utc>,
    ) -> Result<Item, StoreError> {
        let tx = self.conn.transaction()?;
        let affected = tx.execute(
            "UPDATE items SET deleted_at_utc = ?2, updated_at_utc = ?2 WHERE id = ?1 AND deleted_at_utc IS NULL",
            params![id.to_string(), now_utc.to_rfc3339()],
        )?;
        if affected == 0 {
            let exists: Option<String> = tx
                .query_row(
                    "SELECT id FROM items WHERE id = ?1",
                    params![id.to_string()],
                    |r| r.get(0),
                )
                .optional()?;
            if exists.is_none() {
                return Err(CoreError::NotFound(format!("item {id}")).into());
            }
        }
        tx.commit()?;
        self.get_item(id)?
            .ok_or_else(|| StoreError::Core(CoreError::NotFound(format!("item {id}"))))
    }

    pub fn restore_item(&mut self, id: Uuid, now_utc: DateTime<Utc>) -> Result<Item, StoreError> {
        let tx = self.conn.transaction()?;
        let affected = tx.execute(
            "UPDATE items SET deleted_at_utc = NULL, updated_at_utc = ?2 WHERE id = ?1",
            params![id.to_string(), now_utc.to_rfc3339()],
        )?;
        if affected == 0 {
            return Err(CoreError::NotFound(format!("item {id}")).into());
        }
        tx.commit()?;
        self.get_item(id)?
            .ok_or_else(|| StoreError::Core(CoreError::NotFound(format!("item {id}"))))
    }

    pub fn purge_expired_trash(&mut self, now_utc: DateTime<Utc>) -> Result<usize, StoreError> {
        let cutoff = (now_utc - Duration::days(TRASH_RETENTION_DAYS)).to_rfc3339();
        let tx = self.conn.transaction()?;
        let count = tx.execute(
            "DELETE FROM items WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc <= ?1",
            params![cutoff],
        )?;
        tx.commit()?;
        Ok(count)
    }

    pub fn search_items(&self, query: &str) -> Result<Vec<Item>, StoreError> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return self.list_items(false);
        }

        let fts_query = build_fts_query(trimmed);
        if fts_query.is_empty() {
            return self.list_items(false);
        }

        let mut stmt = self.conn.prepare(
            "SELECT i.id, i.title, i.content_md, i.status, i.is_pinned, i.tags_json,
                    i.due_at_utc, i.checklist_done, i.checklist_total,
                    i.created_at_utc, i.updated_at_utc, i.completed_at_utc, i.deleted_at_utc
             FROM items_fts f
             JOIN items i ON i.rowid = f.rowid
             WHERE items_fts MATCH ?1 AND i.deleted_at_utc IS NULL
             ORDER BY bm25(items_fts), i.is_pinned DESC, i.updated_at_utc DESC",
        )?;

        let rows = stmt.query_map(params![fts_query], row_to_item)?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        Ok(items)
    }

    pub fn counts(&self) -> Result<(usize, usize), StoreError> {
        let active: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM items WHERE deleted_at_utc IS NULL",
            [],
            |r| r.get(0),
        )?;
        let trash: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM items WHERE deleted_at_utc IS NOT NULL",
            [],
            |r| r.get(0),
        )?;
        Ok((active.max(0) as usize, trash.max(0) as usize))
    }

    // -------------------------------------------------------------------------
    // Reminders & Recurrence
    // -------------------------------------------------------------------------

    pub fn add_reminder(
        &mut self,
        input: CreateReminderInput,
        now_utc: DateTime<Utc>,
    ) -> Result<Reminder, StoreError> {
        let _ = parse_timezone(&input.timezone)?;
        if let Some(ref rule) = input.rrule {
            validate_rrule(rule, &input.timezone, input.trigger_at_utc)?;
        }

        let item_exists: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM items WHERE id = ?1 AND deleted_at_utc IS NULL",
                params![input.item_id.to_string()],
                |r| r.get(0),
            )
            .optional()?;
        if item_exists.is_none() {
            return Err(CoreError::NotFound(format!("active item {}", input.item_id)).into());
        }

        let id = Uuid::new_v4();
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO reminders (
                id, item_id, trigger_at_utc, timezone, rrule, recurrence_mode,
                state, fired_at_utc, snoozed_until_utc, acknowledged_at_utc,
                is_critical, created_at_utc, updated_at_utc
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'scheduled', NULL, NULL, NULL, ?7, ?8, ?9)",
            params![
                id.to_string(),
                input.item_id.to_string(),
                input.trigger_at_utc.to_rfc3339(),
                input.timezone,
                input.rrule,
                input.recurrence_mode.as_str(),
                bool_to_i64(input.is_critical),
                now_utc.to_rfc3339(),
                now_utc.to_rfc3339(),
            ],
        )?;
        insert_reminder_event(
            &tx,
            id,
            input.item_id,
            "scheduled",
            Some(&input.trigger_at_utc.to_rfc3339()),
            now_utc,
        )?;
        tx.commit()?;

        self.get_reminder(id)?
            .ok_or_else(|| StoreError::Core(CoreError::NotFound(id.to_string())))
    }

    pub fn get_reminder(&self, id: Uuid) -> Result<Option<Reminder>, StoreError> {
        self.conn
            .query_row(
                "SELECT id, item_id, trigger_at_utc, timezone, rrule, recurrence_mode,
                        state, fired_at_utc, snoozed_until_utc, acknowledged_at_utc,
                        is_critical, created_at_utc, updated_at_utc
                 FROM reminders WHERE id = ?1",
                params![id.to_string()],
                row_to_reminder,
            )
            .optional()
            .map_err(StoreError::from)
    }

    pub fn list_item_reminders(&self, item_id: Uuid) -> Result<Vec<Reminder>, StoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, item_id, trigger_at_utc, timezone, rrule, recurrence_mode,
                    state, fired_at_utc, snoozed_until_utc, acknowledged_at_utc,
                    is_critical, created_at_utc, updated_at_utc
             FROM reminders
             WHERE item_id = ?1
             ORDER BY trigger_at_utc ASC",
        )?;
        let rows = stmt.query_map(params![item_id.to_string()], row_to_reminder)?;
        let mut reminders = Vec::new();
        for row in rows {
            reminders.push(row?);
        }
        Ok(reminders)
    }

    pub fn delete_reminder(&mut self, reminder_id: Uuid) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        let affected = tx.execute(
            "DELETE FROM reminders WHERE id = ?1",
            params![reminder_id.to_string()],
        )?;
        if affected == 0 {
            return Err(CoreError::NotFound(format!("reminder {reminder_id}")).into());
        }
        tx.commit()?;
        Ok(())
    }

    /// Returns the earliest UTC timestamp when any active reminder on a non-deleted item is due.
    pub fn next_due_utc(&self) -> Result<Option<DateTime<Utc>>, StoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT r.id, r.item_id, r.trigger_at_utc, r.timezone, r.rrule, r.recurrence_mode,
                    r.state, r.fired_at_utc, r.snoozed_until_utc, r.acknowledged_at_utc,
                    r.is_critical, r.created_at_utc, r.updated_at_utc
             FROM reminders r
             JOIN items i ON i.id = r.item_id
             WHERE i.deleted_at_utc IS NULL
               AND r.state IN ('scheduled', 'snoozed')",
        )?;

        let rows = stmt.query_map([], row_to_reminder)?;
        let mut earliest: Option<DateTime<Utc>> = None;
        for row in rows {
            let reminder = row?;
            if let Some(ts) = reminder.effective_trigger_utc() {
                earliest = Some(match earliest {
                    Some(prev) => prev.min(ts),
                    None => ts,
                });
            }
        }
        Ok(earliest)
    }

    /// Returns all active (`scheduled` or `snoozed`) reminders on non-deleted items due at or before `now_utc`.
    pub fn due_reminders(
        &self,
        now_utc: DateTime<Utc>,
    ) -> Result<Vec<(Reminder, String)>, StoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT r.id, r.item_id, r.trigger_at_utc, r.timezone, r.rrule, r.recurrence_mode,
                    r.state, r.fired_at_utc, r.snoozed_until_utc, r.acknowledged_at_utc,
                    r.is_critical, r.created_at_utc, r.updated_at_utc,
                    i.title
             FROM reminders r
             JOIN items i ON i.id = r.item_id
             WHERE i.deleted_at_utc IS NULL
               AND r.state IN ('scheduled', 'snoozed')
             ORDER BY r.trigger_at_utc ASC",
        )?;

        let rows = stmt.query_map([], |row| {
            let reminder = row_to_reminder(row)?;
            let title: String = row.get(13)?;
            Ok((reminder, title))
        })?;

        let mut due = Vec::new();
        for row in rows {
            let (reminder, title) = row?;
            if let Some(effective) = reminder.effective_trigger_utc() {
                if effective <= now_utc {
                    due.push((reminder, title));
                }
            }
        }
        due.sort_by_key(|(r, _)| r.effective_trigger_utc().unwrap_or(r.trigger_at_utc));
        Ok(due)
    }

    /// Marks reminders as `fired` inside one transaction.
    /// Must only be called AFTER notification handoff succeeds (at-least-once guarantee).
    pub fn mark_reminders_fired(
        &mut self,
        reminder_ids: &[Uuid],
        now_utc: DateTime<Utc>,
    ) -> Result<usize, StoreError> {
        if reminder_ids.is_empty() {
            return Ok(0);
        }

        let tx = self.conn.transaction()?;
        let mut updated = 0usize;
        let now_str = now_utc.to_rfc3339();

        for id in reminder_ids {
            let item_id: Option<String> = tx
                .query_row(
                    "SELECT item_id FROM reminders WHERE id = ?1 AND state IN ('scheduled', 'snoozed')",
                    params![id.to_string()],
                    |r| r.get(0),
                )
                .optional()?;

            if let Some(item_id_str) = item_id {
                tx.execute(
                    "UPDATE reminders
                     SET state = 'fired',
                         fired_at_utc = ?2,
                         updated_at_utc = ?2
                     WHERE id = ?1",
                    params![id.to_string(), now_str],
                )?;
                let item_uuid = parse_uuid("item_id", &item_id_str)?;
                insert_reminder_event(&tx, *id, item_uuid, "fired", None, now_utc)?;
                updated += 1;
            }
        }

        tx.commit()?;
        Ok(updated)
    }

    /// Lists unacknowledged reminders that are either already `fired` or overdue (`effective <= now_utc`).
    pub fn list_missed_reminders(
        &self,
        now_utc: DateTime<Utc>,
    ) -> Result<Vec<MissedReminder>, StoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT r.id, r.item_id, r.trigger_at_utc, r.timezone, r.rrule, r.recurrence_mode,
                    r.state, r.fired_at_utc, r.snoozed_until_utc, r.acknowledged_at_utc,
                    r.is_critical, r.created_at_utc, r.updated_at_utc,
                    i.title
             FROM reminders r
             JOIN items i ON i.id = r.item_id
             WHERE i.deleted_at_utc IS NULL
               AND r.state IN ('fired', 'scheduled', 'snoozed')
             ORDER BY r.trigger_at_utc ASC",
        )?;

        let rows = stmt.query_map([], |row| {
            let reminder = row_to_reminder(row)?;
            let title: String = row.get(13)?;
            Ok((reminder, title))
        })?;

        let mut missed = Vec::new();
        for row in rows {
            let (reminder, item_title) = row?;
            let due_ts = match reminder.state {
                ReminderState::Fired => reminder.snoozed_until_utc.unwrap_or(reminder.trigger_at_utc),
                ReminderState::Scheduled => reminder.trigger_at_utc,
                ReminderState::Snoozed => reminder
                    .snoozed_until_utc
                    .unwrap_or(reminder.trigger_at_utc),
                ReminderState::Acknowledged | ReminderState::Skipped => continue,
            };

            if reminder.state == ReminderState::Fired || due_ts < now_utc {
                let late_seconds = (now_utc - due_ts).num_seconds().max(0);
                missed.push(MissedReminder {
                    reminder,
                    item_title,
                    late_seconds,
                });
            }
        }
        Ok(missed)
    }

    /// Marks a reminder acknowledged ("Done"). If recurring, schedules the next single occurrence
    /// without pile-ups and keeps the acknowledged occurrence in history.
    pub fn acknowledge_reminder(
        &mut self,
        reminder_id: Uuid,
        now_utc: DateTime<Utc>,
    ) -> Result<Option<Reminder>, StoreError> {
        let existing = self
            .get_reminder(reminder_id)?
            .ok_or_else(|| StoreError::Core(CoreError::NotFound(format!("reminder {reminder_id}"))))?;

        // Idempotent if already acknowledged or skipped.
        if matches!(
            existing.state,
            ReminderState::Acknowledged | ReminderState::Skipped
        ) {
            return Ok(None);
        }

        let next_trigger = if let Some(ref rule) = existing.rrule {
            next_occurrence_utc(
                rule,
                &existing.timezone,
                existing.recurrence_mode,
                existing.trigger_at_utc,
                now_utc,
            )?
        } else {
            None
        };

        let tx = self.conn.transaction()?;
        tx.execute(
            "UPDATE reminders
             SET state = 'acknowledged',
                 acknowledged_at_utc = ?2,
                 updated_at_utc = ?2
             WHERE id = ?1",
            params![reminder_id.to_string(), now_utc.to_rfc3339()],
        )?;
        insert_reminder_event(
            &tx,
            reminder_id,
            existing.item_id,
            "acknowledged",
            None,
            now_utc,
        )?;

        let next_id = if let Some(next_utc) = next_trigger {
            let new_id = Uuid::new_v4();
            tx.execute(
                "INSERT INTO reminders (
                    id, item_id, trigger_at_utc, timezone, rrule, recurrence_mode,
                    state, fired_at_utc, snoozed_until_utc, acknowledged_at_utc,
                    is_critical, created_at_utc, updated_at_utc
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'scheduled', NULL, NULL, NULL, ?7, ?8, ?9)",
                params![
                    new_id.to_string(),
                    existing.item_id.to_string(),
                    next_utc.to_rfc3339(),
                    existing.timezone,
                    existing.rrule,
                    existing.recurrence_mode.as_str(),
                    bool_to_i64(existing.is_critical),
                    now_utc.to_rfc3339(),
                    now_utc.to_rfc3339(),
                ],
            )?;
            insert_reminder_event(
                &tx,
                new_id,
                existing.item_id,
                "scheduled_recurrence",
                Some(&next_utc.to_rfc3339()),
                now_utc,
            )?;
            Some(new_id)
        } else {
            None
        };

        tx.commit()?;

        match next_id {
            Some(id) => self.get_reminder(id),
            None => Ok(None),
        }
    }

    /// Snoozes a reminder for `minutes` from `now_utc`.
    pub fn snooze_reminder(
        &mut self,
        reminder_id: Uuid,
        minutes: i64,
        now_utc: DateTime<Utc>,
    ) -> Result<Reminder, StoreError> {
        if minutes <= 0 {
            return Err(CoreError::Validation("snooze minutes must be positive".to_string()).into());
        }
        let existing = self
            .get_reminder(reminder_id)?
            .ok_or_else(|| StoreError::Core(CoreError::NotFound(format!("reminder {reminder_id}"))))?;

        let snoozed_until = now_utc + Duration::minutes(minutes);
        let tx = self.conn.transaction()?;
        tx.execute(
            "UPDATE reminders
             SET state = 'snoozed',
                 snoozed_until_utc = ?2,
                 updated_at_utc = ?3
             WHERE id = ?1",
            params![
                reminder_id.to_string(),
                snoozed_until.to_rfc3339(),
                now_utc.to_rfc3339()
            ],
        )?;
        insert_reminder_event(
            &tx,
            reminder_id,
            existing.item_id,
            "snoozed",
            Some(&format!("{minutes}m")),
            now_utc,
        )?;
        tx.commit()?;

        self.get_reminder(reminder_id)?
            .ok_or_else(|| StoreError::Core(CoreError::NotFound(format!("reminder {reminder_id}"))))
    }

    /// Skips an overdue recurring occurrence and schedules the next future occurrence (no pile-ups).
    pub fn skip_recurrence(
        &mut self,
        reminder_id: Uuid,
        now_utc: DateTime<Utc>,
    ) -> Result<Option<Reminder>, StoreError> {
        let existing = self
            .get_reminder(reminder_id)?
            .ok_or_else(|| StoreError::Core(CoreError::NotFound(format!("reminder {reminder_id}"))))?;

        if matches!(
            existing.state,
            ReminderState::Acknowledged | ReminderState::Skipped
        ) {
            return Ok(None);
        }

        let next_trigger = if let Some(ref rule) = existing.rrule {
            next_occurrence_utc(
                rule,
                &existing.timezone,
                RecurrenceMode::FixedSchedule,
                existing.trigger_at_utc,
                now_utc,
            )?
        } else {
            None
        };

        let tx = self.conn.transaction()?;
        tx.execute(
            "UPDATE reminders
             SET state = 'skipped',
                 acknowledged_at_utc = ?2,
                 updated_at_utc = ?2
             WHERE id = ?1",
            params![reminder_id.to_string(), now_utc.to_rfc3339()],
        )?;
        insert_reminder_event(&tx, reminder_id, existing.item_id, "skipped", None, now_utc)?;

        let next_id = if let Some(next_utc) = next_trigger {
            let new_id = Uuid::new_v4();
            tx.execute(
                "INSERT INTO reminders (
                    id, item_id, trigger_at_utc, timezone, rrule, recurrence_mode,
                    state, fired_at_utc, snoozed_until_utc, acknowledged_at_utc,
                    is_critical, created_at_utc, updated_at_utc
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'scheduled', NULL, NULL, NULL, ?7, ?8, ?9)",
                params![
                    new_id.to_string(),
                    existing.item_id.to_string(),
                    next_utc.to_rfc3339(),
                    existing.timezone,
                    existing.rrule,
                    existing.recurrence_mode.as_str(),
                    bool_to_i64(existing.is_critical),
                    now_utc.to_rfc3339(),
                    now_utc.to_rfc3339(),
                ],
            )?;
            Some(new_id)
        } else {
            None
        };

        tx.commit()?;

        match next_id {
            Some(id) => self.get_reminder(id),
            None => Ok(None),
        }
    }

    pub fn list_item_events(&self, item_id: Uuid) -> Result<Vec<ReminderEvent>, StoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, reminder_id, item_id, event_type, detail, occurred_at_utc
             FROM reminder_events
             WHERE item_id = ?1
             ORDER BY occurred_at_utc DESC, id DESC",
        )?;
        let rows = stmt.query_map(params![item_id.to_string()], |row| {
            let id: i64 = row.get(0)?;
            let reminder_id_str: String = row.get(1)?;
            let item_id_str: String = row.get(2)?;
            let event_type: String = row.get(3)?;
            let detail: Option<String> = row.get(4)?;
            let occurred_str: String = row.get(5)?;
            Ok((
                id,
                reminder_id_str,
                item_id_str,
                event_type,
                detail,
                occurred_str,
            ))
        })?;

        let mut events = Vec::new();
        for row in rows {
            let (id, reminder_id_str, item_id_str, event_type, detail, occurred_str) = row?;
            events.push(ReminderEvent {
                id,
                reminder_id: parse_uuid("reminder_id", &reminder_id_str)?,
                item_id: parse_uuid("item_id", &item_id_str)?,
                event_type,
                detail,
                occurred_at_utc: parse_dt("occurred_at_utc", &occurred_str)?,
            });
        }
        Ok(events)
    }

    // -------------------------------------------------------------------------
    // Local Rolling Snapshots
    // -------------------------------------------------------------------------

    pub fn create_snapshot(
        &self,
        label: Option<&str>,
        now_utc: DateTime<Utc>,
    ) -> Result<SnapshotInfo, StoreError> {
        let dir = self.snapshots_dir.as_ref().ok_or_else(|| {
            StoreError::Core(CoreError::Validation(
                "snapshots directory is not configured for in-memory store".to_string(),
            ))
        })?;
        std::fs::create_dir_all(dir)?;

        let suffix = label
            .map(sanitize_label)
            .filter(|s| !s.is_empty())
            .map(|s| format!("-{s}"))
            .unwrap_or_default();
        let filename = format!(
            "snapshot-{}{}.db",
            now_utc.format("%Y%m%dT%H%M%SZ"),
            suffix
        );
        let dest = dir.join(&filename);
        create_sqlite_backup(&self.conn, &dest)?;

        let metadata = std::fs::metadata(&dest)?;
        let info = SnapshotInfo {
            filename,
            path: dest.display().to_string(),
            size_bytes: metadata.len(),
            created_at_utc: now_utc,
        };

        self.prune_rolling_snapshots(dir)?;
        info!(path = %info.path, size_bytes = info.size_bytes, "created local rolling snapshot");
        Ok(info)
    }

    pub fn list_snapshots(&self) -> Result<Vec<SnapshotInfo>, StoreError> {
        let Some(ref dir) = self.snapshots_dir else {
            return Ok(Vec::new());
        };
        if !dir.exists() {
            return Ok(Vec::new());
        }

        let mut list = Vec::new();
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("db") {
                continue;
            }
            let Some(filename) = path.file_name().and_then(|n| n.to_str()).map(str::to_string)
            else {
                continue;
            };
            let metadata = entry.metadata()?;
            let modified = metadata
                .modified()
                .map(DateTime::<Utc>::from)
                .unwrap_or_else(|_| Utc::now());
            list.push(SnapshotInfo {
                filename,
                path: path.display().to_string(),
                size_bytes: metadata.len(),
                created_at_utc: modified,
            });
        }
        list.sort_by(|a, b| b.filename.cmp(&a.filename));
        Ok(list)
    }

    fn prune_rolling_snapshots(&self, dir: &Path) -> Result<(), StoreError> {
        let mut rolling: Vec<(String, PathBuf)> = Vec::new();
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("db") {
                continue;
            }
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.starts_with("snapshot-") {
                    rolling.push((name.to_string(), path));
                }
            }
        }
        rolling.sort_by(|a, b| b.0.cmp(&a.0));
        for (_, old_path) in rolling.into_iter().skip(self.max_rolling_snapshots) {
            let _ = std::fs::remove_file(old_path);
        }
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Consistent Export & Atomic Restore (with Pre-Restore Safety Snapshot)
    // -------------------------------------------------------------------------

    pub fn export_backup_bundle(&self, now_utc: DateTime<Utc>) -> Result<BackupBundle, StoreError> {
        let items = self.list_items(true)?;

        let mut rem_stmt = self.conn.prepare(
            "SELECT id, item_id, trigger_at_utc, timezone, rrule, recurrence_mode,
                    state, fired_at_utc, snoozed_until_utc, acknowledged_at_utc,
                    is_critical, created_at_utc, updated_at_utc
             FROM reminders
             ORDER BY created_at_utc ASC",
        )?;
        let rem_rows = rem_stmt.query_map([], row_to_reminder)?;
        let mut reminders = Vec::new();
        for row in rem_rows {
            reminders.push(row?);
        }

        let mut ev_stmt = self.conn.prepare(
            "SELECT id, reminder_id, item_id, event_type, detail, occurred_at_utc
             FROM reminder_events
             ORDER BY id ASC",
        )?;
        let ev_rows = ev_stmt.query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, String>(5)?,
            ))
        })?;
        let mut events = Vec::new();
        for row in ev_rows {
            let (id, r_id, i_id, event_type, detail, occ) = row?;
            events.push(ReminderEvent {
                id,
                reminder_id: parse_uuid("reminder_id", &r_id)?,
                item_id: parse_uuid("item_id", &i_id)?,
                event_type,
                detail,
                occurred_at_utc: parse_dt("occurred_at_utc", &occ)?,
            });
        }

        let mut drawings_stmt = self.conn.prepare(
            "SELECT item_id, scene_json, svg_preview, updated_at_utc FROM item_drawings",
        )?;
        let drawing_rows = drawings_stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })?;
        let mut drawings = Vec::new();
        for row in drawing_rows {
            let (item_id_s, scene_json, svg_preview, updated_s) = row?;
            drawings.push(ItemDrawing {
                item_id: parse_uuid("item_id", &item_id_s)?,
                scene_json,
                svg_preview,
                updated_at_utc: parse_dt("updated_at_utc", &updated_s)?,
            });
        }

        let mut blobs_stmt = self.conn.prepare(
            "SELECT blob_id, item_id, mime_type, data, byte_size FROM drawing_blobs",
        )?;
        let blob_rows = blobs_stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Vec<u8>>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })?;
        let mut drawing_blobs = Vec::new();
        for row in blob_rows {
            let (blob_id, item_id_s, mime_type, bytes, byte_size) = row?;
            drawing_blobs.push(DrawingBlob {
                blob_id,
                item_id: parse_uuid("item_id", &item_id_s)?,
                mime_type,
                data_b64: encode_hex_or_b64(&bytes),
                byte_size: byte_size.max(0) as usize,
            });
        }

        Ok(BackupBundle {
            version: 2,
            exported_at_utc: now_utc,
            items,
            reminders,
            events,
            drawings,
            drawing_blobs,
        })
    }

    pub fn restore_from_bundle(
        &mut self,
        bundle: &BackupBundle,
        now_utc: DateTime<Utc>,
    ) -> Result<RestoreResult, StoreError> {
        let safety_snapshot = if self.snapshots_dir.is_some() {
            Some(self.create_snapshot(Some("pre-restore"), now_utc)?)
        } else {
            None
        };

        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM drawing_blobs", [])?;
        tx.execute("DELETE FROM item_drawings", [])?;
        tx.execute("DELETE FROM reminder_events", [])?;
        tx.execute("DELETE FROM reminders", [])?;
        tx.execute("DELETE FROM items", [])?;

        for item in &bundle.items {
            let tags = normalize_tags(&item.tags);
            let tags_json = serde_json::to_string(&tags).map_err(CoreError::from)?;
            let tags_text = tags.join(" ");
            let checklist = count_checklist(&item.content_md);

            tx.execute(
                "INSERT INTO items (
                    id, title, content_md, status, is_pinned, tags_json, tags_text,
                    due_at_utc, checklist_done, checklist_total,
                    created_at_utc, updated_at_utc, completed_at_utc, deleted_at_utc
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                params![
                    item.id.to_string(),
                    item.title,
                    item.content_md,
                    item.status.as_str(),
                    bool_to_i64(item.is_pinned),
                    tags_json,
                    tags_text,
                    item.due_at_utc.map(|d| d.to_rfc3339()),
                    checklist.done as i64,
                    checklist.total as i64,
                    item.created_at_utc.to_rfc3339(),
                    item.updated_at_utc.to_rfc3339(),
                    item.completed_at_utc.map(|d| d.to_rfc3339()),
                    item.deleted_at_utc.map(|d| d.to_rfc3339()),
                ],
            )?;
        }

        for rem in &bundle.reminders {
            tx.execute(
                "INSERT INTO reminders (
                    id, item_id, trigger_at_utc, timezone, rrule, recurrence_mode,
                    state, fired_at_utc, snoozed_until_utc, acknowledged_at_utc,
                    is_critical, created_at_utc, updated_at_utc
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    rem.id.to_string(),
                    rem.item_id.to_string(),
                    rem.trigger_at_utc.to_rfc3339(),
                    rem.timezone,
                    rem.rrule,
                    rem.recurrence_mode.as_str(),
                    rem.state.as_str(),
                    rem.fired_at_utc.map(|d| d.to_rfc3339()),
                    rem.snoozed_until_utc.map(|d| d.to_rfc3339()),
                    rem.acknowledged_at_utc.map(|d| d.to_rfc3339()),
                    bool_to_i64(rem.is_critical),
                    rem.created_at_utc.to_rfc3339(),
                    rem.updated_at_utc.to_rfc3339(),
                ],
            )?;
        }

        for ev in &bundle.events {
            tx.execute(
                "INSERT INTO reminder_events (reminder_id, item_id, event_type, detail, occurred_at_utc)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    ev.reminder_id.to_string(),
                    ev.item_id.to_string(),
                    ev.event_type,
                    ev.detail,
                    ev.occurred_at_utc.to_rfc3339(),
                ],
            )?;
        }

        for drawing in &bundle.drawings {
            tx.execute(
                "INSERT INTO item_drawings (item_id, scene_json, svg_preview, updated_at_utc)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    drawing.item_id.to_string(),
                    drawing.scene_json,
                    drawing.svg_preview,
                    drawing.updated_at_utc.to_rfc3339(),
                ],
            )?;
        }

        for blob in &bundle.drawing_blobs {
            let decoded = decode_hex_or_b64(&blob.data_b64)?;
            tx.execute(
                "INSERT INTO drawing_blobs (blob_id, item_id, mime_type, data, byte_size, created_at_utc)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    blob.blob_id,
                    blob.item_id.to_string(),
                    blob.mime_type,
                    decoded,
                    blob.byte_size as i64,
                    now_utc.to_rfc3339(),
                ],
            )?;
        }

        tx.execute("INSERT INTO items_fts(items_fts) VALUES ('rebuild')", [])?;
        tx.commit()?;

        Ok(RestoreResult {
            restored_items: bundle.items.len(),
            restored_reminders: bundle.reminders.len(),
            safety_snapshot,
        })
    }

    // -------------------------------------------------------------------------
    // Whiteboard Drawings & Separate Image Blobs (Phase 4)
    // -------------------------------------------------------------------------

    pub fn get_drawing(&self, item_id: Uuid) -> Result<Option<ItemDrawing>, StoreError> {
        let row = self
            .conn
            .query_row(
                "SELECT item_id, scene_json, svg_preview, updated_at_utc
                 FROM item_drawings WHERE item_id = ?1",
                params![item_id.to_string()],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                },
            )
            .optional()?;

        match row {
            Some((id_s, scene_json, svg_preview, upd_s)) => Ok(Some(ItemDrawing {
                item_id: parse_uuid("item_id", &id_s)?,
                scene_json,
                svg_preview,
                updated_at_utc: parse_dt("updated_at_utc", &upd_s)?,
            })),
            None => Ok(None),
        }
    }

    pub fn save_drawing(
        &mut self,
        item_id: Uuid,
        scene_json: String,
        svg_preview: String,
        now_utc: DateTime<Utc>,
    ) -> Result<ItemDrawing, StoreError> {
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO item_drawings (item_id, scene_json, svg_preview, updated_at_utc)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(item_id) DO UPDATE SET
                 scene_json = excluded.scene_json,
                 svg_preview = excluded.svg_preview,
                 updated_at_utc = excluded.updated_at_utc",
            params![
                item_id.to_string(),
                scene_json,
                svg_preview,
                now_utc.to_rfc3339()
            ],
        )?;
        tx.commit()?;

        self.get_drawing(item_id)?
            .ok_or_else(|| StoreError::Core(CoreError::NotFound(format!("drawing {item_id}"))))
    }

    pub fn delete_drawing(&mut self, item_id: Uuid) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        tx.execute(
            "DELETE FROM drawing_blobs WHERE item_id = ?1",
            params![item_id.to_string()],
        )?;
        tx.execute(
            "DELETE FROM item_drawings WHERE item_id = ?1",
            params![item_id.to_string()],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn save_drawing_blob(
        &mut self,
        blob: DrawingBlob,
        now_utc: DateTime<Utc>,
    ) -> Result<(), StoreError> {
        let decoded = decode_hex_or_b64(&blob.data_b64)?;
        if decoded.len() > MAX_DRAWING_BLOB_BYTES {
            return Err(CoreError::Validation(format!(
                "drawing image blob exceeds {} MiB cap ({} bytes)",
                MAX_DRAWING_BLOB_BYTES / (1024 * 1024),
                decoded.len()
            ))
            .into());
        }
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO drawing_blobs (blob_id, item_id, mime_type, data, byte_size, created_at_utc)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(item_id, blob_id) DO UPDATE SET
                 mime_type = excluded.mime_type,
                 data = excluded.data,
                 byte_size = excluded.byte_size",
            params![
                blob.blob_id,
                blob.item_id.to_string(),
                blob.mime_type,
                decoded,
                blob.byte_size as i64,
                now_utc.to_rfc3339()
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn list_drawing_blobs(&self, item_id: Uuid) -> Result<Vec<DrawingBlob>, StoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT blob_id, item_id, mime_type, data, byte_size
             FROM drawing_blobs WHERE item_id = ?1",
        )?;
        let rows = stmt.query_map(params![item_id.to_string()], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Vec<u8>>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (blob_id, item_id_s, mime_type, bytes, byte_size) = row?;
            out.push(DrawingBlob {
                blob_id,
                item_id: parse_uuid("item_id", &item_id_s)?,
                mime_type,
                data_b64: encode_hex_or_b64(&bytes),
                byte_size: byte_size.max(0) as usize,
            });
        }
        Ok(out)
    }
}

fn configure_connection(conn: &Connection) -> Result<(), StoreError> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = FULL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )?;
    Ok(())
}

fn verify_integrity(conn: &Connection) -> Result<(), StoreError> {
    let result: String = conn.query_row("PRAGMA integrity_check;", [], |r| r.get(0))?;
    if result.eq_ignore_ascii_case("ok") {
        Ok(())
    } else {
        Err(StoreError::IntegrityCheckFailed(result))
    }
}

fn insert_reminder_event(
    tx: &rusqlite::Transaction<'_>,
    reminder_id: Uuid,
    item_id: Uuid,
    event_type: &str,
    detail: Option<&str>,
    occurred_at_utc: DateTime<Utc>,
) -> Result<(), StoreError> {
    tx.execute(
        "INSERT INTO reminder_events (reminder_id, item_id, event_type, detail, occurred_at_utc)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            reminder_id.to_string(),
            item_id.to_string(),
            event_type,
            detail,
            occurred_at_utc.to_rfc3339(),
        ],
    )?;
    Ok(())
}

fn row_to_item(row: &Row<'_>) -> Result<Item, rusqlite::Error> {
    let id_str: String = row.get(0)?;
    let title: String = row.get(1)?;
    let content_md: String = row.get(2)?;
    let status_str: String = row.get(3)?;
    let is_pinned_i: i64 = row.get(4)?;
    let tags_json: String = row.get(5)?;
    let due_str: Option<String> = row.get(6)?;
    let checklist_done: i64 = row.get(7)?;
    let checklist_total: i64 = row.get(8)?;
    let created_str: String = row.get(9)?;
    let updated_str: String = row.get(10)?;
    let completed_str: Option<String> = row.get(11)?;
    let deleted_str: Option<String> = row.get(12)?;

    let id = Uuid::parse_str(&id_str).map_err(to_sql_parse_err)?;
    let status = ItemStatus::parse(&status_str).ok_or_else(|| to_sql_msg("invalid item status"))?;
    let tags: Vec<String> = serde_json::from_str(&tags_json).map_err(to_sql_parse_err)?;

    Ok(Item {
        id,
        title,
        content_md,
        status,
        is_pinned: is_pinned_i != 0,
        tags,
        due_at_utc: due_str.as_deref().map(parse_rfc3339_sql).transpose()?,
        checklist: ChecklistProgress {
            done: checklist_done.max(0) as u32,
            total: checklist_total.max(0) as u32,
        },
        created_at_utc: parse_rfc3339_sql(&created_str)?,
        updated_at_utc: parse_rfc3339_sql(&updated_str)?,
        completed_at_utc: completed_str
            .as_deref()
            .map(parse_rfc3339_sql)
            .transpose()?,
        deleted_at_utc: deleted_str.as_deref().map(parse_rfc3339_sql).transpose()?,
    })
}

fn row_to_reminder(row: &Row<'_>) -> Result<Reminder, rusqlite::Error> {
    let id_str: String = row.get(0)?;
    let item_id_str: String = row.get(1)?;
    let trigger_str: String = row.get(2)?;
    let timezone: String = row.get(3)?;
    let rrule: Option<String> = row.get(4)?;
    let mode_str: String = row.get(5)?;
    let state_str: String = row.get(6)?;
    let fired_str: Option<String> = row.get(7)?;
    let snoozed_str: Option<String> = row.get(8)?;
    let ack_str: Option<String> = row.get(9)?;
    let is_critical_i: i64 = row.get(10)?;
    let created_str: String = row.get(11)?;
    let updated_str: String = row.get(12)?;

    let recurrence_mode = RecurrenceMode::parse(&mode_str)
        .ok_or_else(|| to_sql_msg("invalid recurrence_mode"))?;
    let state = ReminderState::parse(&state_str).ok_or_else(|| to_sql_msg("invalid state"))?;

    Ok(Reminder {
        id: Uuid::parse_str(&id_str).map_err(to_sql_parse_err)?,
        item_id: Uuid::parse_str(&item_id_str).map_err(to_sql_parse_err)?,
        trigger_at_utc: parse_rfc3339_sql(&trigger_str)?,
        timezone,
        rrule,
        recurrence_mode,
        state,
        fired_at_utc: fired_str.as_deref().map(parse_rfc3339_sql).transpose()?,
        snoozed_until_utc: snoozed_str.as_deref().map(parse_rfc3339_sql).transpose()?,
        acknowledged_at_utc: ack_str.as_deref().map(parse_rfc3339_sql).transpose()?,
        is_critical: is_critical_i != 0,
        created_at_utc: parse_rfc3339_sql(&created_str)?,
        updated_at_utc: parse_rfc3339_sql(&updated_str)?,
    })
}

fn parse_rfc3339_sql(s: &str) -> Result<DateTime<Utc>, rusqlite::Error> {
    DateTime::parse_from_rfc3339(s)
        .map(|dt| dt.with_timezone(&Utc))
        .map_err(to_sql_parse_err)
}

fn parse_uuid(column: &'static str, s: &str) -> Result<Uuid, StoreError> {
    Uuid::parse_str(s).map_err(|_| StoreError::CorruptRow {
        column,
        value: s.to_string(),
    })
}

fn parse_dt(column: &'static str, s: &str) -> Result<DateTime<Utc>, StoreError> {
    DateTime::parse_from_rfc3339(s)
        .map(|dt| dt.with_timezone(&Utc))
        .map_err(|_| StoreError::CorruptRow {
            column,
            value: s.to_string(),
        })
}

fn to_sql_parse_err<E: std::error::Error + Send + Sync + 'static>(err: E) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(err))
}

fn to_sql_msg(msg: &'static str) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(
        0,
        rusqlite::types::Type::Text,
        Box::new(std::io::Error::new(std::io::ErrorKind::InvalidData, msg)),
    )
}

fn bool_to_i64(b: bool) -> i64 {
    if b {
        1
    } else {
        0
    }
}

fn normalize_tags(tags: &[String]) -> Vec<String> {
    let mut normalized: Vec<String> = tags
        .iter()
        .map(|t| t.trim().trim_start_matches('#').to_lowercase())
        .filter(|t| !t.is_empty())
        .collect();
    normalized.sort();
    normalized.dedup();
    normalized
}

fn build_fts_query(raw: &str) -> String {
    raw.split_whitespace()
        .map(|token| {
            let clean: String = token
                .chars()
                .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
                .collect();
            if clean.is_empty() {
                String::new()
            } else {
                format!("\"{clean}\"*")
            }
        })
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn sanitize_label(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect::<String>()
        .trim_matches('-')
        .to_string()
}

const B64_ALPHA: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn encode_hex_or_b64(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_ALPHA[((triple >> 18) & 0x3F) as usize] as char);
        out.push(B64_ALPHA[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            B64_ALPHA[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            B64_ALPHA[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn decode_hex_or_b64(input: &str) -> Result<Vec<u8>, StoreError> {
    let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if clean.len() % 4 != 0 {
        return Err(CoreError::Validation("invalid base64 blob length".to_string()).into());
    }
    let mut out = Vec::with_capacity((clean.len() / 4) * 3);
    for chunk in clean.chunks(4) {
        let mut vals = [0u32; 4];
        let mut pad = 0usize;
        for (idx, &ch) in chunk.iter().enumerate() {
            if ch == b'=' {
                pad += 1;
                vals[idx] = 0;
            } else if let Some(pos) = B64_ALPHA.iter().position(|&a| a == ch) {
                vals[idx] = pos as u32;
            } else {
                return Err(CoreError::Validation("invalid base64 blob character".to_string()).into());
            }
        }
        let triple = (vals[0] << 18) | (vals[1] << 12) | (vals[2] << 6) | vals[3];
        out.push(((triple >> 16) & 0xFF) as u8);
        if pad < 2 {
            out.push(((triple >> 8) & 0xFF) as u8);
        }
        if pad == 0 {
            out.push((triple & 0xFF) as u8);
        }
    }
    Ok(out)
}

