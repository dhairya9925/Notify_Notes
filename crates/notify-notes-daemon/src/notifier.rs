use std::collections::HashMap;

use notify_notes_core::{MissedReminder, Reminder};
use tokio::sync::mpsc;
use tracing::{info, warn};
use uuid::Uuid;
use zbus::zvariant::Value;
use zbus::{Connection, Proxy};

use crate::error::DaemonError;

/// Notification action invoked by the user from the desktop notification banner/tray.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NotificationAction {
    Done { reminder_id: Uuid },
    Snooze { reminder_id: Uuid, minutes: i64 },
    Open { item_id: Uuid },
    OpenMissed,
}

/// Receipt returned by a notification backend after successful desktop handoff.
#[derive(Debug, Clone)]
pub struct NotificationReceipt {
    pub desktop_id: u32,
}

/// Abstraction over desktop notification delivery so tests can verify at-least-once semantics.
pub trait Notifier: Send + Sync {
    fn notify_single<'a>(
        &'a self,
        reminder: &'a Reminder,
        item_title: &'a str,
        late_seconds: i64,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<NotificationReceipt, DaemonError>> + Send + 'a>,
    >;

    fn notify_digest<'a>(
        &'a self,
        missed: &'a [MissedReminder],
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<NotificationReceipt, DaemonError>> + Send + 'a>,
    >;
}

/// Real `org.freedesktop.Notifications` D-Bus notifier for GNOME / Fedora.
pub struct DbusNotifier {
    conn: Connection,
}

impl DbusNotifier {
    pub async fn connect() -> Result<Self, DaemonError> {
        let conn = Connection::session().await?;
        Ok(Self { conn })
    }

    pub fn spawn_action_listener(
        &self,
        action_tx: mpsc::Sender<DbusActionRaw>,
    ) -> tokio::task::JoinHandle<()> {
        let conn = self.conn.clone();
        tokio::spawn(async move {
            let Ok(proxy) = Proxy::new(
                &conn,
                "org.freedesktop.Notifications",
                "/org/freedesktop/Notifications",
                "org.freedesktop.Notifications",
            )
            .await
            else {
                warn!("could not create org.freedesktop.Notifications proxy for action listener");
                return;
            };

            let Ok(mut stream) = proxy.receive_signal("ActionInvoked").await else {
                warn!("could not subscribe to ActionInvoked signal");
                return;
            };

            use zbus::export::futures_core::Stream;
            while let Some(msg) =
                std::future::poll_fn(|cx| std::pin::Pin::new(&mut stream).poll_next(cx)).await
            {
                if let Ok((id, action_key)) = msg.body().deserialize::<(u32, String)>() {
                    if action_tx
                        .send(DbusActionRaw {
                            desktop_id: id,
                            action_key,
                        })
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
            }
        })
    }
}

#[derive(Debug, Clone)]
pub struct DbusActionRaw {
    pub desktop_id: u32,
    pub action_key: String,
}

impl Notifier for DbusNotifier {
    fn notify_single<'a>(
        &'a self,
        reminder: &'a Reminder,
        item_title: &'a str,
        late_seconds: i64,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<NotificationReceipt, DaemonError>> + Send + 'a>,
    > {
        Box::pin(async move {
            let summary = if late_seconds >= 60 {
                format!("{item_title} (due {} ago)", format_lateness(late_seconds))
            } else {
                item_title.to_string()
            };
            let body = if reminder.is_critical {
                "Critical reminder".to_string()
            } else {
                "Notify Notes reminder".to_string()
            };

            let actions = vec![
                "done",
                "Done",
                "snooze_10m",
                "Snooze 10 min",
                "snooze_1h",
                "Snooze 1 h",
                "open",
                "Open",
            ];

            let mut hints: HashMap<&str, Value<'_>> = HashMap::new();
            hints.insert("resident", Value::from(true));
            hints.insert("desktop-entry", Value::from("notify-notes"));
            hints.insert("urgency", Value::from(if reminder.is_critical { 2u8 } else { 1u8 }));

            let proxy = Proxy::new(
                &self.conn,
                "org.freedesktop.Notifications",
                "/org/freedesktop/Notifications",
                "org.freedesktop.Notifications",
            )
            .await?;

            // expire_timeout = 0 keeps notification in GNOME notification list until handled.
            let desktop_id: u32 = proxy
                .call(
                    "Notify",
                    &(
                        "Notify Notes",
                        0u32,
                        "alarm-symbolic",
                        summary,
                        body,
                        actions,
                        hints,
                        0i32,
                    ),
                )
                .await?;

            info!(desktop_id, reminder_id = %reminder.id, "delivered desktop notification");
            Ok(NotificationReceipt { desktop_id })
        })
    }

    fn notify_digest<'a>(
        &'a self,
        missed: &'a [MissedReminder],
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<NotificationReceipt, DaemonError>> + Send + 'a>,
    > {
        Box::pin(async move {
            let count = missed.len();
            let summary = format!("{count} reminders missed");
            let mut lines: Vec<String> = missed
                .iter()
                .take(4)
                .map(|m| format!("• {} ({} ago)", m.item_title, format_lateness(m.late_seconds)))
                .collect();
            if count > 4 {
                lines.push(format!("• and {} more", count - 4));
            }
            let body = lines.join("\n");

            let actions = vec!["open_missed", "Open Missed"];
            let mut hints: HashMap<&str, Value<'_>> = HashMap::new();
            hints.insert("resident", Value::from(true));
            hints.insert("desktop-entry", Value::from("notify-notes"));
            hints.insert("urgency", Value::from(1u8));

            let proxy = Proxy::new(
                &self.conn,
                "org.freedesktop.Notifications",
                "/org/freedesktop/Notifications",
                "org.freedesktop.Notifications",
            )
            .await?;

            let desktop_id: u32 = proxy
                .call(
                    "Notify",
                    &(
                        "Notify Notes",
                        0u32,
                        "alarm-symbolic",
                        summary,
                        body,
                        actions,
                        hints,
                        0i32,
                    ),
                )
                .await?;

            info!(desktop_id, count, "delivered missed-reminders digest notification");
            Ok(NotificationReceipt { desktop_id })
        })
    }
}

pub fn format_lateness(late_seconds: i64) -> String {
    if late_seconds < 60 {
        format!("{late_seconds}s")
    } else if late_seconds < 3600 {
        format!("{} min", late_seconds / 60)
    } else if late_seconds < 86_400 {
        let hrs = late_seconds / 3600;
        let mins = (late_seconds % 3600) / 60;
        if mins == 0 {
            format!("{hrs} h")
        } else {
            format!("{hrs} h {mins} min")
        }
    } else {
        let days = late_seconds / 86_400;
        let hrs = (late_seconds % 86_400) / 3600;
        if hrs == 0 {
            format!("{days} d")
        } else {
            format!("{days} d {hrs} h")
        }
    }
}

