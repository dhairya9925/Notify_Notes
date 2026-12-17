use std::os::unix::net::UnixDatagram;
use std::time::Duration;

use tracing::debug;

/// Sends a systemd `sd_notify` datagram if `$NOTIFY_SOCKET` is present.
pub fn notify_systemd(state: &str) {
    let Ok(addr) = std::env::var("NOTIFY_SOCKET") else {
        return;
    };
    if addr.is_empty() {
        return;
    }

    // Abstract sockets start with '@' in systemd convention.
    let target = if let Some(rest) = addr.strip_prefix('@') {
        format!("\0{rest}")
    } else {
        addr
    };

    if let Ok(sock) = UnixDatagram::unbound() {
        if let Err(err) = sock.send_to(state.as_bytes(), &target) {
            debug!(%err, state, "failed sending sd_notify datagram");
        }
    }
}

/// Returns half the configured `WATCHDOG_USEC` interval if systemd watchdog is active.
pub fn watchdog_interval() -> Option<Duration> {
    let usec: u64 = std::env::var("WATCHDOG_USEC").ok()?.parse().ok()?;
    if usec == 0 {
        return None;
    }
    Some(Duration::from_micros((usec / 2).max(1_000_000)))
}

