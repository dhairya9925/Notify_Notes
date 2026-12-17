use std::path::PathBuf;
use std::time::Duration;

use notify_notes_core::{
    default_socket_path, DaemonCommand, DaemonResponseData, IpcRequest, IpcResponse,
};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use uuid::Uuid;

/// Sends a command to `notify-notes-daemon` over the local Unix socket,
/// auto-starting the daemon process on demand if it is not yet running.
pub async fn send_daemon_command(command: DaemonCommand) -> Result<DaemonResponseData, String> {
    let socket_path = default_socket_path();
    let stream = match UnixStream::connect(&socket_path).await {
        Ok(s) => s,
        Err(_) => {
            spawn_daemon_if_needed(&socket_path).await?;
            UnixStream::connect(&socket_path)
                .await
                .map_err(|e| format!("failed connecting to daemon socket {}: {e}", socket_path.display()))?
        }
    };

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
        .map_err(|e| format!("IPC write error: {e}"))?;

    let mut line = String::new();
    let mut buf = BufReader::new(reader);
    buf.read_line(&mut line)
        .await
        .map_err(|e| format!("IPC read error: {e}"))?;

    let resp: IpcResponse =
        serde_json::from_str(&line).map_err(|e| format!("invalid daemon response: {e}"))?;
    if resp.ok {
        Ok(resp.data.unwrap_or(DaemonResponseData::Unit))
    } else {
        Err(resp.error.unwrap_or_else(|| "daemon returned error".to_string()))
    }
}

async fn spawn_daemon_if_needed(socket_path: &PathBuf) -> Result<(), String> {
    let daemon_bin = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("notify-notes-daemon")))
        .filter(|p| p.exists())
        .unwrap_or_else(|| PathBuf::from("notify-notes-daemon"));

    std::process::Command::new(&daemon_bin)
        .spawn()
        .map_err(|e| format!("failed starting {}: {e}", daemon_bin.display()))?;

    for _ in 0..40 {
        if socket_path.exists() && UnixStream::connect(socket_path).await.is_ok() {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    Err(format!(
        "daemon started but socket {} did not become ready",
        socket_path.display()
    ))
}

