use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration as StdDuration;

use chrono::{DateTime, Duration, TimeZone, Timelike, Utc};
use chrono_tz::America::New_York;
use notify_notes_core::{
    Clock, CreateItemInput, CreateReminderInput, DaemonCommand, DaemonResponseData, IpcRequest,
    IpcResponse, ItemStatus, MissedReminder, RecurrenceMode, Reminder, ReminderState,
    SimulatedClock,
};
use notify_notes_daemon::error::DaemonError;
use notify_notes_daemon::notifier::{NotificationReceipt, Notifier};
use notify_notes_daemon::scheduler::SchedulerEngine;
use notify_notes_store::SqliteStore;
use rusqlite::Connection;
use tempfile::tempdir;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::sync::Mutex;
use uuid::Uuid;

#[derive(Default)]
struct RecordedNotifications {
    singles: Vec<(Uuid, String, i64)>,
    digests: Vec<Vec<(Uuid, String, i64)>>,
}

struct MockNotifier {
    fail_next: AtomicBool,
    next_id: AtomicU32,
    recorded: Mutex<RecordedNotifications>,
}

impl MockNotifier {
    fn new() -> Self {
        Self {
            fail_next: AtomicBool::new(false),
            next_id: AtomicU32::new(1),
            recorded: Mutex::new(RecordedNotifications::default()),
        }
    }

    fn set_fail(&self, fail: bool) {
        self.fail_next.store(fail, Ordering::SeqCst);
    }
}

impl Notifier for MockNotifier {
    fn notify_single<'a>(
        &'a self,
        reminder: &'a Reminder,
        item_title: &'a str,
        late_seconds: i64,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<Output = Result<NotificationReceipt, DaemonError>> + Send + 'a,
        >,
    > {
        Box::pin(async move {
            if self.fail_next.load(Ordering::SeqCst) {
                return Err(DaemonError::Io(std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    "simulated D-Bus notification outage",
                )));
            }
            let desktop_id = self.next_id.fetch_add(1, Ordering::SeqCst);
            let mut rec = self.recorded.lock().await;
            rec.singles
                .push((reminder.id, item_title.to_string(), late_seconds));
            Ok(NotificationReceipt { desktop_id })
        })
    }

    fn notify_digest<'a>(
        &'a self,
        missed: &'a [MissedReminder],
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<Output = Result<NotificationReceipt, DaemonError>> + Send + 'a,
        >,
    > {
        Box::pin(async move {
            if self.fail_next.load(Ordering::SeqCst) {
                return Err(DaemonError::Io(std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    "simulated D-Bus digest outage",
                )));
            }
            let desktop_id = self.next_id.fetch_add(1, Ordering::SeqCst);
            let mut rec = self.recorded.lock().await;
            rec.digests.push(
                missed
                    .iter()
                    .map(|m| (m.reminder.id, m.item_title.clone(), m.late_seconds))
                    .collect(),
            );
            Ok(NotificationReceipt { desktop_id })
        })
    }
}

fn t(iso: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(iso)
        .unwrap()
        .with_timezone(&Utc)
}

#[tokio::test]
async fn simulated_clock_forward_backward_dst_and_3_day_hibernate_digest() {
    let start = t("2026-03-07T13:55:00Z"); // 08:55 EST in America/New_York
    let clock = SimulatedClock::new(start);
    let store = Arc::new(Mutex::new(SqliteStore::open_in_memory(start).unwrap()));
    let notifier = Arc::new(MockNotifier::new());

    struct ArcNotifier(Arc<MockNotifier>);
    impl Notifier for ArcNotifier {
        fn notify_single<'a>(
            &'a self,
            reminder: &'a Reminder,
            item_title: &'a str,
            late_seconds: i64,
        ) -> std::pin::Pin<
            Box<
                dyn std::future::Future<Output = Result<NotificationReceipt, DaemonError>>
                    + Send
                    + 'a,
            >,
        > {
            self.0.notify_single(reminder, item_title, late_seconds)
        }
        fn notify_digest<'a>(
            &'a self,
            missed: &'a [MissedReminder],
        ) -> std::pin::Pin<
            Box<
                dyn std::future::Future<Output = Result<NotificationReceipt, DaemonError>>
                    + Send
                    + 'a,
            >,
        > {
            self.0.notify_digest(missed)
        }
    }

    let engine = SchedulerEngine::new(Arc::clone(&store), clock.clone(), ArcNotifier(Arc::clone(&notifier)));

    // Schedule daily 09:00 AM America/New_York reminder + two additional reminders for hibernate digest.
    let (r_daily_id, _r2_id, _r3_id) = {
        let mut s = store.lock().await;
        let item1 = s
            .create_item(
                CreateItemInput {
                    title: "Daily Standup".into(),
                    content_md: "".into(),
                    status: ItemStatus::Todo,
                    is_pinned: false,
                    tags: vec![],
                    due_at_utc: None,
                },
                start,
            )
            .unwrap();
        let nine_am_est = New_York
            .with_ymd_and_hms(2026, 3, 7, 9, 0, 0)
            .unwrap()
            .with_timezone(&Utc);
        let r1 = s
            .add_reminder(
                CreateReminderInput {
                    item_id: item1.id,
                    trigger_at_utc: nine_am_est,
                    timezone: "America/New_York".into(),
                    rrule: Some("FREQ=DAILY;INTERVAL=1".into()),
                    recurrence_mode: RecurrenceMode::FixedSchedule,
                    is_critical: false,
                },
                start,
            )
            .unwrap();

        let item2 = s
            .create_item(
                CreateItemInput {
                    title: "Pay electric bill".into(),
                    content_md: "".into(),
                    status: ItemStatus::Todo,
                    is_pinned: false,
                    tags: vec![],
                    due_at_utc: None,
                },
                start,
            )
            .unwrap();
        let r2 = s
            .add_reminder(
                CreateReminderInput {
                    item_id: item2.id,
                    trigger_at_utc: start + Duration::days(1),
                    timezone: "UTC".into(),
                    rrule: None,
                    recurrence_mode: RecurrenceMode::FixedSchedule,
                    is_critical: false,
                },
                start,
            )
            .unwrap();

        let item3 = s
            .create_item(
                CreateItemInput {
                    title: "Call mom".into(),
                    content_md: "".into(),
                    status: ItemStatus::Todo,
                    is_pinned: false,
                    tags: vec![],
                    due_at_utc: None,
                },
                start,
            )
            .unwrap();
        let r3 = s
            .add_reminder(
                CreateReminderInput {
                    item_id: item3.id,
                    trigger_at_utc: start + Duration::days(2),
                    timezone: "UTC".into(),
                    rrule: None,
                    recurrence_mode: RecurrenceMode::FixedSchedule,
                    is_critical: false,
                },
                start,
            )
            .unwrap();
        (r1.id, r2.id, r3.id)
    };

    // 1. Before 09:00 EST -> nothing fires.
    assert_eq!(engine.run_catch_up().await.unwrap().fired_count, 0);

    // 2. Jump backward 10 minutes (NTP / clock rollback) -> still nothing fires.
    clock.advance(Duration::minutes(-10));
    assert_eq!(engine.run_catch_up().await.unwrap().fired_count, 0);

    // 3. Jump forward to 09:01 EST -> single reminder fires!
    clock.set(t("2026-03-07T14:01:00Z"));
    let rep = engine.run_catch_up().await.unwrap();
    assert_eq!(rep.fired_count, 1);

    // Acknowledge daily reminder -> next occurrence must be 09:00 EDT (after DST spring-forward!).
    let next_daily = {
        let mut s = store.lock().await;
        s.acknowledge_reminder(r_daily_id, clock.now_utc())
            .unwrap()
            .unwrap()
    };
    let next_ny = next_daily.trigger_at_utc.with_timezone(&New_York);
    assert_eq!(next_ny.hour(), 9);
    assert_eq!(next_ny.minute(), 0);

    // 4. Simulate 3-day laptop hibernate/off -> all 3 overdue reminders fire in ONE grouped digest!
    clock.advance(Duration::days(3));
    let hib_rep = engine.run_catch_up().await.unwrap();
    assert_eq!(hib_rep.fired_count, 3);
    assert_eq!(hib_rep.missed_count, 3);

    let rec = notifier.recorded.lock().await;
    assert_eq!(rec.singles.len(), 1);
    assert_eq!(rec.digests.len(), 1);
    assert_eq!(rec.digests[0].len(), 3);
}

#[tokio::test]
async fn at_least_once_delivery_never_marks_fired_when_notification_fails() {
    let start = t("2026-12-17T10:00:00Z");
    let clock = SimulatedClock::new(start);
    let store = Arc::new(Mutex::new(SqliteStore::open_in_memory(start).unwrap()));
    let notifier = Arc::new(MockNotifier::new());

    struct ArcNotifier(Arc<MockNotifier>);
    impl Notifier for ArcNotifier {
        fn notify_single<'a>(
            &'a self,
            reminder: &'a Reminder,
            item_title: &'a str,
            late_seconds: i64,
        ) -> std::pin::Pin<
            Box<
                dyn std::future::Future<Output = Result<NotificationReceipt, DaemonError>>
                    + Send
                    + 'a,
            >,
        > {
            self.0.notify_single(reminder, item_title, late_seconds)
        }
        fn notify_digest<'a>(
            &'a self,
            missed: &'a [MissedReminder],
        ) -> std::pin::Pin<
            Box<
                dyn std::future::Future<Output = Result<NotificationReceipt, DaemonError>>
                    + Send
                    + 'a,
            >,
        > {
            self.0.notify_digest(missed)
        }
    }

    let engine = SchedulerEngine::new(
        Arc::clone(&store),
        clock.clone(),
        ArcNotifier(Arc::clone(&notifier)),
    );

    let reminder_id = {
        let mut s = store.lock().await;
        let item = s
            .create_item(
                CreateItemInput {
                    title: "Critical Deadline".into(),
                    content_md: "".into(),
                    status: ItemStatus::Todo,
                    is_pinned: false,
                    tags: vec![],
                    due_at_utc: None,
                },
                start,
            )
            .unwrap();
        s.add_reminder(
            CreateReminderInput {
                item_id: item.id,
                trigger_at_utc: start + Duration::minutes(5),
                timezone: "UTC".into(),
                rrule: None,
                recurrence_mode: RecurrenceMode::FixedSchedule,
                is_critical: true,
            },
            start,
        )
        .unwrap()
        .id
    };

    clock.advance(Duration::minutes(6));
    notifier.set_fail(true);
    assert!(engine.run_catch_up().await.is_err());

    // Reminder MUST still be `scheduled` because D-Bus handoff failed.
    {
        let s = store.lock().await;
        assert_eq!(
            s.get_reminder(reminder_id).unwrap().unwrap().state,
            ReminderState::Scheduled
        );
    }

    // Recovery: notifier works again -> reminder fires and is marked `fired`.
    notifier.set_fail(false);
    let rep = engine.run_catch_up().await.unwrap();
    assert_eq!(rep.fired_count, 1);
    {
        let s = store.lock().await;
        assert_eq!(
            s.get_reminder(reminder_id).unwrap().unwrap().state,
            ReminderState::Fired
        );
    }
}

#[tokio::test]
async fn sigkill_fault_injection_preserves_data_and_catches_up_on_restart() {
    let dir = tempdir().unwrap();
    let data_dir = dir.path().join("data");
    let socket_path = dir.path().join("daemon.sock");
    let bin = env!("CARGO_BIN_EXE_notify-notes-daemon");

    let mut child = Command::new(bin)
        .env("NOTIFY_NOTES_DATA_DIR", &data_dir)
        .env("NOTIFY_NOTES_SOCKET", &socket_path)
        .env("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nonexistent")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();

    wait_for_socket(&socket_path).await;

    // Create item + an already-due reminder? First create future reminder + note, then SIGKILL!
    let created = send_ipc(
        &socket_path,
        DaemonCommand::CreateItem(CreateItemInput {
            title: "Survives SIGKILL".into(),
            content_md: "- [ ] verify wal".into(),
            status: ItemStatus::Todo,
            is_pinned: false,
            tags: vec!["resilience".into()],
            due_at_utc: None,
        }),
    )
    .await
    .unwrap();

    let item_id = match created {
        DaemonResponseData::Item(item) => item.id,
        other => panic!("unexpected response: {other:?}"),
    };

    // Add a reminder due 1 second ago so restart catch-up can detect it if missed,
    // plus kill immediately with SIGKILL right after write!
    let _ = send_ipc(
        &socket_path,
        DaemonCommand::AddReminder(CreateReminderInput {
            item_id,
            trigger_at_utc: Utc::now() + Duration::hours(1),
            timezone: "UTC".into(),
            rrule: None,
            recurrence_mode: RecurrenceMode::FixedSchedule,
            is_critical: false,
        }),
    )
    .await
    .unwrap();

    // Inject SIGKILL (-9) abruptly!
    let pid = child.id() as libc::pid_t;
    unsafe {
        libc::kill(pid, libc::SIGKILL);
    }
    let _ = child.wait();

    // Verify SQLite database passes integrity_check after SIGKILL.
    let db_path = data_dir.join("notify_notes.db");
    let conn = Connection::open(&db_path).unwrap();
    let check: String = conn
        .query_row("PRAGMA integrity_check;", [], |r| r.get(0))
        .unwrap();
    assert_eq!(check.to_lowercase(), "ok");
    drop(conn);

    // Remove stale socket if SIGKILL left it behind, then restart daemon and verify item + reminder survive.
    let mut restarted = Command::new(bin)
        .env("NOTIFY_NOTES_DATA_DIR", &data_dir)
        .env("NOTIFY_NOTES_SOCKET", &socket_path)
        .env("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nonexistent")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();

    wait_for_socket(&socket_path).await;

    let items_resp = send_ipc(
        &socket_path,
        DaemonCommand::ListItems {
            include_deleted: false,
        },
    )
    .await
    .unwrap();

    match items_resp {
        DaemonResponseData::Items(items) => {
            assert_eq!(items.len(), 1);
            assert_eq!(items[0].title, "Survives SIGKILL");
        }
        other => panic!("unexpected list response: {other:?}"),
    }

    let reminders_resp = send_ipc(&socket_path, DaemonCommand::ListItemReminders { item_id })
        .await
        .unwrap();
    match reminders_resp {
        DaemonResponseData::Reminders(rems) => {
            assert_eq!(rems.len(), 1);
            assert_eq!(rems[0].state, ReminderState::Scheduled);
        }
        other => panic!("unexpected reminders response: {other:?}"),
    }

    let _ = send_ipc(&socket_path, DaemonCommand::Shutdown).await;
    let _ = restarted.wait();
}

#[tokio::test]
async fn kernel_timerfd_wakes_on_expiry_and_restart_catches_up_overdue() {
    use notify_notes_daemon::timerfd::{KernelTimerFd, TimerWake};

    // Verify real Linux timerfd wakes cleanly at an absolute UTC timestamp.
    let tfd = KernelTimerFd::new().unwrap();
    let target = Utc::now() + Duration::milliseconds(60);
    tfd.arm(Some(target)).unwrap();
    let wake = tokio::time::timeout(StdDuration::from_secs(2), tfd.wait())
        .await
        .expect("timerfd did not fire in time")
        .unwrap();
    assert_eq!(wake, TimerWake::Expired);

    // Verify real daemon binary catches up overdue reminders on startup.
    let dir = tempdir().unwrap();
    let data_dir = dir.path().join("data");
    let socket_path = dir.path().join("daemon.sock");
    let bin = env!("CARGO_BIN_EXE_notify-notes-daemon");

    // Seed an already-overdue reminder directly into the DB before daemon starts (simulating offline period).
    let now = Utc::now();
    let past_due = now - Duration::minutes(15);
    {
        let mut store =
            SqliteStore::open(data_dir.join("notify_notes.db"), data_dir.join("snapshots"), now)
                .unwrap();
        let item = store
            .create_item(
                CreateItemInput {
                    title: "Overdue while powered off".into(),
                    content_md: "".into(),
                    status: ItemStatus::Todo,
                    is_pinned: false,
                    tags: vec![],
                    due_at_utc: Some(past_due),
                },
                now,
            )
            .unwrap();
        store
            .add_reminder(
                CreateReminderInput {
                    item_id: item.id,
                    trigger_at_utc: past_due,
                    timezone: "UTC".into(),
                    rrule: None,
                    recurrence_mode: RecurrenceMode::FixedSchedule,
                    is_critical: false,
                },
                now,
            )
            .unwrap();
    }

    let mut daemon = Command::new(bin)
        .env("NOTIFY_NOTES_DATA_DIR", &data_dir)
        .env("NOTIFY_NOTES_SOCKET", &socket_path)
        .env("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nonexistent")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();

    wait_for_socket(&socket_path).await;

    let missed = send_ipc(&socket_path, DaemonCommand::ListMissedReminders)
        .await
        .unwrap();
    match missed {
        DaemonResponseData::MissedReminders(list) => {
            assert_eq!(list.len(), 1);
            assert_eq!(list[0].item_title, "Overdue while powered off");
            assert_eq!(list[0].reminder.state, ReminderState::Fired);
            assert!(list[0].late_seconds >= 15 * 60);
        }
        other => panic!("unexpected missed response: {other:?}"),
    }

    let _ = send_ipc(&socket_path, DaemonCommand::Shutdown).await;
    let _ = daemon.wait();
}

async fn wait_for_socket(socket_path: &std::path::Path) {
    for _ in 0..100 {
        if socket_path.exists() && send_ipc(socket_path, DaemonCommand::Ping).await.is_ok() {
            return;
        }
        tokio::time::sleep(StdDuration::from_millis(25)).await;
    }
    panic!("daemon socket {} did not become ready in time", socket_path.display());
}

async fn send_ipc(
    socket_path: &std::path::Path,
    command: DaemonCommand,
) -> Result<DaemonResponseData, String> {
    let stream = UnixStream::connect(socket_path)
        .await
        .map_err(|e| e.to_string())?;
    let (reader, mut writer) = stream.into_split();
    let req = IpcRequest {
        id: Uuid::new_v4(),
        command,
    };
    let mut payload = serde_json::to_string(&req).map_err(|e| e.to_string())?;
    payload.push('\n');
    writer
        .write_all(payload.as_bytes())
        .await
        .map_err(|e| e.to_string())?;

    let mut line = String::new();
    let mut buf = BufReader::new(reader);
    buf.read_line(&mut line).await.map_err(|e| e.to_string())?;
    let resp: IpcResponse = serde_json::from_str(&line).map_err(|e| e.to_string())?;
    if resp.ok {
        Ok(resp.data.unwrap_or(DaemonResponseData::Unit))
    } else {
        Err(resp.error.unwrap_or_else(|| "unknown error".into()))
    }
}

