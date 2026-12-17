use chrono::{DateTime, Duration, Utc};
use notify_notes_core::{
    CreateItemInput, CreateReminderInput, ItemStatus, RecurrenceMode, ReminderState,
    UpdateItemInput,
};
use notify_notes_store::SqliteStore;
use rusqlite::Connection;
use tempfile::tempdir;

fn t(iso: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(iso)
        .unwrap()
        .with_timezone(&Utc)
}

#[test]
fn autosave_fts5_search_and_checklist_counts() {
    let now = t("2026-12-17T10:00:00Z");
    let mut store = SqliteStore::open_in_memory(now).unwrap();

    let item = store
        .create_item(
            CreateItemInput {
                title: "Fedora Release Checklist".into(),
                content_md: "- [x] Build daemon\n- [ ] Test reminders".into(),
                status: ItemStatus::Todo,
                is_pinned: true,
                tags: vec!["#Fedora".into(), "work".into()],
                due_at_utc: Some(now + Duration::hours(2)),
            },
            now,
        )
        .unwrap();

    assert_eq!(item.checklist.done, 1);
    assert_eq!(item.checklist.total, 2);
    assert_eq!(item.tags, vec!["fedora", "work"]);

    let autosaved = store
        .autosave_content(
            item.id,
            None,
            "- [x] Build daemon\n- [x] Test reminders\n- [ ] Package RPM".into(),
            now + Duration::seconds(30),
        )
        .unwrap();
    assert_eq!(autosaved.checklist.done, 2);
    assert_eq!(autosaved.checklist.total, 3);

    let hits = store.search_items("Package").unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].id, item.id);

    let tag_hits = store.search_items("fedora").unwrap();
    assert_eq!(tag_hits.len(), 1);
}

#[test]
fn soft_delete_restore_and_30_day_trash_purge() {
    let now = t("2026-12-01T10:00:00Z");
    let mut store = SqliteStore::open_in_memory(now).unwrap();

    let item = store
        .create_item(
            CreateItemInput {
                title: "Old Note".into(),
                content_md: "Temporary content".into(),
                status: ItemStatus::Note,
                is_pinned: false,
                tags: vec![],
                due_at_utc: None,
            },
            now,
        )
        .unwrap();

    // Soft-deleted items leave active lists and FTS search, and reminders won't fire.
    store
        .add_reminder(
            CreateReminderInput {
                item_id: item.id,
                trigger_at_utc: now + Duration::minutes(5),
                timezone: "UTC".into(),
                rrule: None,
                recurrence_mode: RecurrenceMode::FixedSchedule,
                is_critical: false,
            },
            now,
        )
        .unwrap();

    store.soft_delete_item(item.id, now).unwrap();
    assert!(store.list_items(false).unwrap().is_empty());
    assert!(store.search_items("Temporary").unwrap().is_empty());
    assert!(store.due_reminders(now + Duration::hours(1)).unwrap().is_empty());

    // Restore brings item and reminder back.
    store
        .restore_item(item.id, now + Duration::days(1))
        .unwrap();
    assert_eq!(store.list_items(false).unwrap().len(), 1);
    assert_eq!(
        store.due_reminders(now + Duration::days(2)).unwrap().len(),
        1
    );

    // Delete again and purge after 30 days.
    let del_time = now + Duration::days(2);
    store.soft_delete_item(item.id, del_time).unwrap();
    assert_eq!(
        store
            .purge_expired_trash(del_time + Duration::days(29))
            .unwrap(),
        0
    );
    assert_eq!(
        store
            .purge_expired_trash(del_time + Duration::days(30))
            .unwrap(),
        1
    );
    assert!(store.get_item(item.id).unwrap().is_none());
}

#[test]
fn rolling_snapshots_are_valid_sqlite_databases_and_pruned() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join("notify_notes.db");
    let snaps_dir = dir.path().join("snapshots");

    let base = t("2026-12-17T08:00:00Z");
    let mut store = SqliteStore::open(&db_path, &snaps_dir, base).unwrap();
    store.set_max_rolling_snapshots(3);

    store
        .create_item(
            CreateItemInput {
                title: "Snapshot Note".into(),
                content_md: "Persisted safely".into(),
                status: ItemStatus::Note,
                is_pinned: false,
                tags: vec![],
                due_at_utc: None,
            },
            base,
        )
        .unwrap();

    for idx in 0..5 {
        store
            .create_snapshot(Some(&format!("s{idx}")), base + Duration::minutes(idx))
            .unwrap();
    }

    let snaps = store.list_snapshots().unwrap();
    assert_eq!(snaps.len(), 3);

    let snap_conn = Connection::open(&snaps[0].path).unwrap();
    let check: String = snap_conn
        .query_row("PRAGMA integrity_check;", [], |r| r.get(0))
        .unwrap();
    assert_eq!(check.to_lowercase(), "ok");

    let title: String = snap_conn
        .query_row("SELECT title FROM items LIMIT 1", [], |r| r.get(0))
        .unwrap();
    assert_eq!(title, "Snapshot Note");
}

#[test]
fn multiple_reminders_snooze_and_recurrence_history() {
    let now = t("2026-12-17T09:00:00Z");
    let mut store = SqliteStore::open_in_memory(now).unwrap();

    let item = store
        .create_item(
            CreateItemInput {
                title: "Take medicine".into(),
                content_md: "".into(),
                status: ItemStatus::Todo,
                is_pinned: false,
                tags: vec!["health".into()],
                due_at_utc: Some(now + Duration::hours(1)),
            },
            now,
        )
        .unwrap();

    let r1 = store
        .add_reminder(
            CreateReminderInput {
                item_id: item.id,
                trigger_at_utc: now + Duration::minutes(30),
                timezone: "UTC".into(),
                rrule: Some("FREQ=DAILY;INTERVAL=1".into()),
                recurrence_mode: RecurrenceMode::FixedSchedule,
                is_critical: false,
            },
            now,
        )
        .unwrap();

    let r2 = store
        .add_reminder(
            CreateReminderInput {
                item_id: item.id,
                trigger_at_utc: now + Duration::hours(1),
                timezone: "UTC".into(),
                rrule: None,
                recurrence_mode: RecurrenceMode::FixedSchedule,
                is_critical: true,
            },
            now,
        )
        .unwrap();

    assert_eq!(store.list_item_reminders(item.id).unwrap().len(), 2);

    // Snooze r2 for 15 min after it fires.
    let snoozed = store
        .snooze_reminder(r2.id, 15, now + Duration::hours(1))
        .unwrap();
    assert_eq!(snoozed.state, ReminderState::Snoozed);
    assert_eq!(
        snoozed.snoozed_until_utc,
        Some(now + Duration::hours(1) + Duration::minutes(15))
    );

    // Acknowledge recurring r1 -> keeps r1 in history & schedules next day.
    let next = store
        .acknowledge_reminder(r1.id, now + Duration::minutes(35))
        .unwrap()
        .unwrap();
    assert_eq!(next.state, ReminderState::Scheduled);
    assert_eq!(next.trigger_at_utc, now + Duration::minutes(30) + Duration::days(1));
    assert_eq!(
        store.get_reminder(r1.id).unwrap().unwrap().state,
        ReminderState::Acknowledged
    );

    let _ = store.update_item(
        item.id,
        UpdateItemInput {
            status: Some(ItemStatus::Done),
            ..Default::default()
        },
        now + Duration::minutes(35),
    );
}

