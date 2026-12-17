use std::collections::HashSet;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use argon2::password_hash::rand_core::RngCore;
use aes_gcm::aead::OsRng;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{DateTime, Datelike, Utc};
use notify_notes_core::RemoteBackupEntry;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

use crate::error::BackupError;
use crate::secrets::SecretStore;

pub const DRIVE_BACKUP_FOLDER_NAME: &str = "Notes App Backups";
pub const DRIVE_FILE_SCOPE: &str = "https://www.googleapis.com/auth/drive.file";

pub const KEYRING_OAUTH_CLIENT: &str = "google_oauth_client_json";
pub const KEYRING_REFRESH_TOKEN: &str = "google_drive_refresh_token";
pub const KEYRING_BACKUP_PASSPHRASE: &str = "backup_passphrase";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GoogleOAuthClientConfig {
    pub client_id: String,
    #[serde(default)]
    pub client_secret: Option<String>,
    #[serde(default = "default_auth_uri")]
    pub auth_uri: String,
    #[serde(default = "default_token_uri")]
    pub token_uri: String,
}

fn default_auth_uri() -> String {
    "https://accounts.google.com/o/oauth2/v2/auth".to_string()
}

fn default_token_uri() -> String {
    "https://oauth2.googleapis.com/token".to_string()
}

#[derive(Debug, Deserialize)]
struct GoogleClientFileWrapper {
    installed: Option<GoogleOAuthClientConfig>,
    web: Option<GoogleOAuthClientConfig>,
}

/// Parses Google Cloud Console Desktop OAuth client JSON (`{"installed": {...}}`).
pub fn parse_google_oauth_client_json(raw: &str) -> Result<GoogleOAuthClientConfig, BackupError> {
    if let Ok(wrapped) = serde_json::from_str::<GoogleClientFileWrapper>(raw) {
        if let Some(cfg) = wrapped.installed.or(wrapped.web) {
            if !cfg.client_id.trim().is_empty() {
                return Ok(cfg);
            }
        }
    }
    if let Ok(direct) = serde_json::from_str::<GoogleOAuthClientConfig>(raw) {
        if !direct.client_id.trim().is_empty() {
            return Ok(direct);
        }
    }
    Err(BackupError::Drive(
        "invalid Google OAuth client JSON (expected Desktop app JSON with installed.client_id)"
            .to_string(),
    ))
}

/// Pluggable backup destination abstraction (Google Drive, local/WebDAV, or mock).
pub trait BackupUploader: Send + Sync {
    fn folder_name(&self) -> &str;

    fn list_backups<'a>(
        &'a self,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<RemoteBackupEntry>, BackupError>> + Send + 'a>>;

    fn upload_backup<'a>(
        &'a self,
        filename: &'a str,
        bytes: &'a [u8],
        encrypted: bool,
    ) -> Pin<Box<dyn Future<Output = Result<RemoteBackupEntry, BackupError>> + Send + 'a>>;

    fn download_backup<'a>(
        &'a self,
        file_id: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, BackupError>> + Send + 'a>>;

    fn delete_backup<'a>(
        &'a self,
        file_id: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), BackupError>> + Send + 'a>>;
}

/// Google Drive uploader using `drive.file` scope, PKCE loopback OAuth, and resumable upload.
pub struct GoogleDriveUploader {
    http: Client,
    secrets: Arc<dyn SecretStore>,
}

impl GoogleDriveUploader {
    pub fn new(secrets: Arc<dyn SecretStore>) -> Self {
        Self {
            http: Client::new(),
            secrets,
        }
    }

    /// Runs the standard desktop PKCE loopback OAuth flow in the user's browser
    /// and saves the long-lived refresh token into GNOME Keyring.
    pub async fn authorize_interactive(&self) -> Result<(), BackupError> {
        let client_raw = self
            .secrets
            .get_secret(KEYRING_OAUTH_CLIENT)?
            .ok_or_else(|| {
                BackupError::Drive(
                    "Google OAuth client JSON not imported yet; import it in Backup settings first"
                        .to_string(),
                )
            })?;
        let client = parse_google_oauth_client_json(&client_raw)?;

        let verifier = random_urlsafe_token(48);
        let challenge = pkce_s256_challenge(&verifier);
        let csrf_state = random_urlsafe_token(24);

        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        let redirect_uri = format!("http://127.0.0.1:{port}/callback");

        let auth_url = format!(
            "{}?client_id={}&redirect_uri={}&response_type=code&scope={}&access_type=offline&prompt=consent&code_challenge={}&code_challenge_method=S256&state={}",
            client.auth_uri,
            url_encode(&client.client_id),
            url_encode(&redirect_uri),
            url_encode(DRIVE_FILE_SCOPE),
            url_encode(&challenge),
            url_encode(&csrf_state),
        );

        let _ = std::process::Command::new("xdg-open").arg(&auth_url).spawn();

        let code = tokio::time::timeout(
            std::time::Duration::from_secs(180),
            wait_for_oauth_callback(&listener, &csrf_state),
        )
        .await
        .map_err(|_| BackupError::Drive("OAuth sign-in timed out after 180 seconds".to_string()))??;

        let mut form = vec![
            ("code", code),
            ("client_id", client.client_id.clone()),
            ("redirect_uri", redirect_uri),
            ("grant_type", "authorization_code".to_string()),
            ("code_verifier", verifier),
        ];
        if let Some(ref secret) = client.client_secret {
            form.push(("client_secret", secret.clone()));
        }

        let resp = self
            .http
            .post(&client.token_uri)
            .form(&form)
            .send()
            .await?;

        if !resp.status().is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(BackupError::Drive(format!("token exchange failed: {body}")));
        }

        #[derive(Deserialize)]
        struct TokenResponse {
            refresh_token: Option<String>,
        }
        let tokens: TokenResponse = resp.json().await?;
        let refresh = tokens.refresh_token.ok_or_else(|| {
            BackupError::Drive(
                "Google did not return a refresh_token (ensure prompt=consent & Production mode)"
                    .to_string(),
            )
        })?;

        self.secrets.set_secret(KEYRING_REFRESH_TOKEN, &refresh)?;
        Ok(())
    }

    async fn fetch_access_token(&self) -> Result<String, BackupError> {
        let client_raw = self
            .secrets
            .get_secret(KEYRING_OAUTH_CLIENT)?
            .ok_or_else(|| BackupError::Drive("Google OAuth client not configured".to_string()))?;
        let refresh_token = self
            .secrets
            .get_secret(KEYRING_REFRESH_TOKEN)?
            .ok_or_else(|| BackupError::Drive("Google Drive is not signed in".to_string()))?;

        let client = parse_google_oauth_client_json(&client_raw)?;
        let mut form = vec![
            ("client_id", client.client_id),
            ("refresh_token", refresh_token),
            ("grant_type", "refresh_token".to_string()),
        ];
        if let Some(secret) = client.client_secret {
            form.push(("client_secret", secret));
        }

        let resp = self.http.post(&client.token_uri).form(&form).send().await?;
        if !resp.status().is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(BackupError::Drive(format!("access token refresh failed: {body}")));
        }

        #[derive(Deserialize)]
        struct RefreshResp {
            access_token: String,
        }
        let parsed: RefreshResp = resp.json().await?;
        Ok(parsed.access_token)
    }

    async fn ensure_backup_folder(&self, access_token: &str) -> Result<String, BackupError> {
        let query = format!(
            "name='{}' and mimeType='application/vnd.google-apps.folder' and trashed=false",
            DRIVE_BACKUP_FOLDER_NAME
        );
        let url = format!(
            "https://www.googleapis.com/drive/v3/files?q={}&fields=files(id,name)&spaces=drive",
            url_encode(&query)
        );
        let resp = self
            .http
            .get(&url)
            .bearer_auth(access_token)
            .send()
            .await?;
        if !resp.status().is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(BackupError::Drive(format!("Drive folder lookup failed: {body}")));
        }

        #[derive(Deserialize)]
        struct FolderList {
            files: Vec<FolderItem>,
        }
        #[derive(Deserialize)]
        struct FolderItem {
            id: String,
        }
        let list: FolderList = resp.json().await?;
        if let Some(first) = list.files.into_iter().next() {
            return Ok(first.id);
        }

        // Create visible "Notes App Backups" folder.
        let create_resp = self
            .http
            .post("https://www.googleapis.com/drive/v3/files?fields=id")
            .bearer_auth(access_token)
            .json(&serde_json::json!({
                "name": DRIVE_BACKUP_FOLDER_NAME,
                "mimeType": "application/vnd.google-apps.folder"
            }))
            .send()
            .await?;
        if !create_resp.status().is_success() {
            let body = create_resp.text().await.unwrap_or_default();
            return Err(BackupError::Drive(format!("Drive folder creation failed: {body}")));
        }
        let created: FolderItem = create_resp.json().await?;
        Ok(created.id)
    }
}

impl BackupUploader for GoogleDriveUploader {
    fn folder_name(&self) -> &str {
        DRIVE_BACKUP_FOLDER_NAME
    }

    fn list_backups<'a>(
        &'a self,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<RemoteBackupEntry>, BackupError>> + Send + 'a>>
    {
        Box::pin(async move {
            let token = self.fetch_access_token().await?;
            let folder_id = self.ensure_backup_folder(&token).await?;
            let q = format!("'{folder_id}' in parents and trashed=false");
            let url = format!(
                "https://www.googleapis.com/drive/v3/files?q={}&orderBy=createdTime desc&fields=files(id,name,size,createdTime,appProperties)",
                url_encode(&q)
            );
            let resp = self.http.get(&url).bearer_auth(&token).send().await?;
            if !resp.status().is_success() {
                let body = resp.text().await.unwrap_or_default();
                return Err(BackupError::Drive(format!("Drive list failed: {body}")));
            }

            #[derive(Deserialize)]
            struct DriveFile {
                id: String,
                name: String,
                size: Option<String>,
                #[serde(rename = "createdTime")]
                created_time: Option<String>,
                #[serde(rename = "appProperties")]
                app_properties: Option<std::collections::HashMap<String, String>>,
            }
            #[derive(Deserialize)]
            struct DriveList {
                files: Vec<DriveFile>,
            }

            let list: DriveList = resp.json().await?;
            let mut entries = Vec::new();
            for f in list.files {
                let size_bytes = f
                    .size
                    .as_deref()
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(0);
                let created_at_utc = f
                    .created_time
                    .as_deref()
                    .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                    .map(|d| d.with_timezone(&Utc))
                    .unwrap_or_else(Utc::now);
                let encrypted = f
                    .app_properties
                    .as_ref()
                    .and_then(|m| m.get("encrypted"))
                    .map(|v| v == "true")
                    .unwrap_or_else(|| f.name.contains(".enc."));

                entries.push(RemoteBackupEntry {
                    id: f.id,
                    name: f.name,
                    size_bytes,
                    created_at_utc,
                    encrypted,
                });
            }
            Ok(entries)
        })
    }

    fn upload_backup<'a>(
        &'a self,
        filename: &'a str,
        bytes: &'a [u8],
        encrypted: bool,
    ) -> Pin<Box<dyn Future<Output = Result<RemoteBackupEntry, BackupError>> + Send + 'a>> {
        Box::pin(async move {
            let token = self.fetch_access_token().await?;
            let folder_id = self.ensure_backup_folder(&token).await?;

            // Step 1: initiate resumable upload session.
            let init_resp = self
                .http
                .post("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size,createdTime")
                .bearer_auth(&token)
                .header("X-Upload-Content-Type", "application/octet-stream")
                .header("X-Upload-Content-Length", bytes.len().to_string())
                .json(&serde_json::json!({
                    "name": filename,
                    "parents": [folder_id],
                    "appProperties": {
                        "encrypted": if encrypted { "true" } else { "false" },
                        "format": "nnbk1"
                    }
                }))
                .send()
                .await?;

            if !init_resp.status().is_success() {
                let body = init_resp.text().await.unwrap_or_default();
                return Err(BackupError::Drive(format!(
                    "resumable upload init failed: {body}"
                )));
            }

            let session_uri = init_resp
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| {
                    BackupError::Drive("Drive resumable response missing Location header".to_string())
                })?
                .to_string();

            // Step 2: upload payload bytes to resumable session URI.
            let put_resp = self
                .http
                .put(&session_uri)
                .header("Content-Type", "application/octet-stream")
                .body(bytes.to_vec())
                .send()
                .await?;

            if !put_resp.status().is_success() {
                let body = put_resp.text().await.unwrap_or_default();
                return Err(BackupError::Drive(format!(
                    "resumable upload PUT failed: {body}"
                )));
            }

            #[derive(Deserialize)]
            struct UploadedFile {
                id: String,
                name: String,
                size: Option<String>,
                #[serde(rename = "createdTime")]
                created_time: Option<String>,
            }
            let uploaded: UploadedFile = put_resp.json().await?;
            Ok(RemoteBackupEntry {
                id: uploaded.id,
                name: uploaded.name,
                size_bytes: uploaded
                    .size
                    .as_deref()
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(bytes.len() as u64),
                created_at_utc: uploaded
                    .created_time
                    .as_deref()
                    .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                    .map(|d| d.with_timezone(&Utc))
                    .unwrap_or_else(Utc::now),
                encrypted,
            })
        })
    }

    fn download_backup<'a>(
        &'a self,
        file_id: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, BackupError>> + Send + 'a>> {
        Box::pin(async move {
            let token = self.fetch_access_token().await?;
            let url = format!("https://www.googleapis.com/drive/v3/files/{file_id}?alt=media");
            let resp = self.http.get(&url).bearer_auth(&token).send().await?;
            if !resp.status().is_success() {
                let body = resp.text().await.unwrap_or_default();
                return Err(BackupError::Drive(format!("Drive download failed: {body}")));
            }
            Ok(resp.bytes().await?.to_vec())
        })
    }

    fn delete_backup<'a>(
        &'a self,
        file_id: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), BackupError>> + Send + 'a>> {
        Box::pin(async move {
            let token = self.fetch_access_token().await?;
            let url = format!("https://www.googleapis.com/drive/v3/files/{file_id}");
            let resp = self.http.delete(&url).bearer_auth(&token).send().await?;
            if !resp.status().is_success() {
                let body = resp.text().await.unwrap_or_default();
                return Err(BackupError::Drive(format!("Drive delete failed: {body}")));
            }
            Ok(())
        })
    }
}

/// Computes which backup file IDs should be deleted to retain the newest
/// `keep_daily` daily backups plus `keep_weekly` distinct ISO-week backups.
pub fn select_backups_to_prune(
    entries: &[RemoteBackupEntry],
    keep_daily: usize,
    keep_weekly: usize,
) -> Vec<String> {
    let mut sorted = entries.to_vec();
    sorted.sort_by(|a, b| b.created_at_utc.cmp(&a.created_at_utc));

    let mut kept_ids = HashSet::new();
    let mut seen_days = HashSet::new();
    let mut seen_weeks = HashSet::new();

    for entry in &sorted {
        let day_key = entry.created_at_utc.format("%Y-%m-%d").to_string();
        if seen_days.len() < keep_daily && seen_days.insert(day_key) {
            kept_ids.insert(entry.id.clone());
            continue;
        }
        let iso_week = entry.created_at_utc.iso_week();
        let week_key = format!("{}-W{:02}", iso_week.year(), iso_week.week());
        if seen_weeks.len() < keep_weekly && seen_weeks.insert(week_key) {
            kept_ids.insert(entry.id.clone());
        }
    }

    sorted
        .into_iter()
        .filter(|e| !kept_ids.contains(&e.id))
        .map(|e| e.id)
        .collect()
}

async fn wait_for_oauth_callback(
    listener: &TcpListener,
    expected_state: &str,
) -> Result<String, BackupError> {
    let (mut stream, _) = listener.accept().await?;
    let mut reader = BufReader::new(&mut stream);
    let mut request_line = String::new();
    reader.read_line(&mut request_line).await?;

    let path_query = request_line
        .split_whitespace()
        .nth(1)
        .unwrap_or("/");
    let query = path_query.split_once('?').map(|(_, q)| q).unwrap_or("");

    let mut code: Option<String> = None;
    let mut state: Option<String> = None;
    let mut error: Option<String> = None;

    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            let decoded = url_decode(v);
            match k {
                "code" => code = Some(decoded),
                "state" => state = Some(decoded),
                "error" => error = Some(decoded),
                _ => {}
            }
        }
    }

    let (status, html) = if let Some(err) = error {
        (
            "400 Bad Request",
            format!("<html><body><h2>Authorization failed</h2><p>{err}</p></body></html>"),
        )
    } else if state.as_deref() != Some(expected_state) || code.is_none() {
        (
            "400 Bad Request",
            "<html><body><h2>Invalid OAuth state or missing code</h2></body></html>".to_string(),
        )
    } else {
        (
            "200 OK",
            "<html><body style='font-family:sans-serif;padding:32px'><h2>Notify Notes connected to Google Drive</h2><p>You can close this browser tab and return to Notify Notes.</p></body></html>".to_string(),
        )
    };

    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
        html.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;

    if state.as_deref() != Some(expected_state) {
        return Err(BackupError::Drive("OAuth CSRF state mismatch".to_string()));
    }
    code.ok_or_else(|| BackupError::Drive("OAuth callback missing code".to_string()))
}

fn random_urlsafe_token(len_bytes: usize) -> String {
    let mut buf = vec![0u8; len_bytes];
    OsRng.fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(&buf)
}

fn pkce_s256_challenge(verifier: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(hasher.finalize())
}

fn url_encode(raw: &str) -> String {
    let mut out = String::new();
    for b in raw.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn url_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(val) = u8::from_str_radix(
                std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or(""),
                16,
            ) {
                out.push(val);
                i += 3;
                continue;
            }
            out.push(bytes[i]);
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

