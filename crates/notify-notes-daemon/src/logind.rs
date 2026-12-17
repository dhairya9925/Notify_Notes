use tokio::sync::mpsc;
use tracing::{info, warn};
use zbus::{Connection, Proxy};

/// Subscribes to `org.freedesktop.login1.Manager.PrepareForSleep` on the system D-Bus
/// and notifies `resume_tx` immediately whenever `start == false` (wake from suspend/hibernate).
pub fn spawn_logind_listener(resume_tx: mpsc::Sender<()>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let Ok(conn) = Connection::system().await else {
            warn!("system D-Bus unavailable; logind PrepareForSleep listener disabled");
            return;
        };

        let Ok(proxy) = Proxy::new(
            &conn,
            "org.freedesktop.login1",
            "/org/freedesktop/login1",
            "org.freedesktop.login1.Manager",
        )
        .await
        else {
            warn!("org.freedesktop.login1.Manager proxy unavailable; PrepareForSleep disabled");
            return;
        };

        let Ok(mut stream) = proxy.receive_signal("PrepareForSleep").await else {
            warn!("failed subscribing to PrepareForSleep signal");
            return;
        };

        info!("listening for systemd-logind PrepareForSleep resume events");
        use zbus::export::futures_core::Stream;
        while let Some(msg) =
            std::future::poll_fn(|cx| std::pin::Pin::new(&mut stream).poll_next(cx)).await
        {
            if let Ok(going_to_sleep) = msg.body().deserialize::<bool>() {
                if !going_to_sleep {
                    info!("system resumed from sleep/hibernate; triggering reminder catch-up scan");
                    if resume_tx.send(()).await.is_err() {
                        break;
                    }
                }
            }
        }
    })
}

