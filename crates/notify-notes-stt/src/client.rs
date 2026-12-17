use reqwest::Client;
use serde::Deserialize;
use thiserror::Error;
use uuid::Uuid;

pub const KEYRING_STT_API_KEY: &str = "stt_api_key";

#[derive(Debug, Error)]
pub enum SttError {
    #[error("voice typing is disabled in Settings")]
    Disabled,

    #[error("invalid STT endpoint URL '{0}'")]
    InvalidEndpoint(String),

    #[error("no speech detected after silence trimming")]
    EmptyAudio,

    #[error("http request error: {0}")]
    Http(#[from] reqwest::Error),

    #[error("transcription API error ({status}): {body}")]
    ApiError { status: u16, body: String },

    #[error("invalid transcription JSON response: {0}")]
    InvalidResponse(String),
}

#[derive(Debug, Deserialize)]
struct TranscriptionResponse {
    text: String,
}

/// Builds an RFC 7578 `multipart/form-data` body compatible with OpenAI `/v1/audio/transcriptions`.
pub fn build_transcription_multipart(
    boundary: &str,
    wav_bytes: &[u8],
    model: &str,
    language: Option<&str>,
) -> Vec<u8> {
    let mut body = Vec::with_capacity(wav_bytes.len() + 512);

    // file field
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        b"Content-Disposition: form-data; name=\"file\"; filename=\"dictation.wav\"\r\n",
    );
    body.extend_from_slice(b"Content-Type: audio/wav\r\n\r\n");
    body.extend_from_slice(wav_bytes);
    body.extend_from_slice(b"\r\n");

    // model field
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(b"Content-Disposition: form-data; name=\"model\"\r\n\r\n");
    body.extend_from_slice(model.as_bytes());
    body.extend_from_slice(b"\r\n");

    // optional language field
    if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty()) {
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(b"Content-Disposition: form-data; name=\"language\"\r\n\r\n");
        body.extend_from_slice(lang.as_bytes());
        body.extend_from_slice(b"\r\n");
    }

    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    body
}

/// Sends trimmed WAV audio to an OpenAI-compatible `/v1/audio/transcriptions` endpoint.
pub async fn transcribe_wav(
    endpoint_url: &str,
    api_key: Option<&str>,
    model: &str,
    language: Option<&str>,
    wav_bytes: &[u8],
) -> Result<String, SttError> {
    let endpoint = endpoint_url.trim();
    if !(endpoint.starts_with("https://") || endpoint.starts_with("http://")) {
        return Err(SttError::InvalidEndpoint(endpoint.to_string()));
    }
    if wav_bytes.len() <= 44 {
        return Err(SttError::EmptyAudio);
    }

    let boundary = format!("----NotifyNotesBoundary{}", Uuid::new_v4().simple());
    let payload = build_transcription_multipart(&boundary, wav_bytes, model.trim(), language);

    let client = Client::new();
    let mut req = client
        .post(endpoint)
        .header(
            "Content-Type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(payload);

    if let Some(key) = api_key.map(str::trim).filter(|k| !k.is_empty()) {
        req = req.bearer_auth(key);
    }

    let resp = req.send().await?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(SttError::ApiError {
            status: status.as_u16(),
            body: text,
        });
    }

    let parsed: TranscriptionResponse = resp
        .json()
        .await
        .map_err(|e| SttError::InvalidResponse(e.to_string()))?;
    Ok(parsed.text.trim().to_string())
}

