use aes_gcm::aead::{Aead, KeyInit, OsRng};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::password_hash::rand_core::RngCore;
use argon2::Argon2;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::BackupError;

const MAGIC_HEADER: &[u8] = b"NNBK1\n";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupEnvelopeHeader {
    pub version: u32,
    pub encrypted: bool,
    pub sha256_plaintext: String,
    pub kdf_salt_b64: Option<String>,
    pub nonce_b64: Option<String>,
}

/// Computes lowercase hex SHA-256 of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// Seals a plaintext archive (`.tar.gz`) into an `.nnbk` envelope:
/// - Always computes & embeds `sha256_plaintext` for pre-restore verification.
/// - When `passphrase` is `Some`, derives a 256-bit key with Argon2id + random 16-byte salt
///   and encrypts with AES-256-GCM + random 12-byte nonce.
pub fn seal_backup_payload(
    plaintext_tgz: &[u8],
    passphrase: Option<&str>,
) -> Result<Vec<u8>, BackupError> {
    let sha256_plaintext = sha256_hex(plaintext_tgz);

    let (header, payload) = match passphrase {
        Some(pass) => {
            if pass.is_empty() {
                return Err(BackupError::Crypto(
                    "backup passphrase cannot be empty when encryption is enabled".to_string(),
                ));
            }
            let mut salt = [0u8; 16];
            OsRng.fill_bytes(&mut salt);

            let mut nonce_bytes = [0u8; 12];
            OsRng.fill_bytes(&mut nonce_bytes);

            let key = derive_aes256_key(pass, &salt)?;
            let cipher = Aes256Gcm::new_from_slice(&key)
                .map_err(|e| BackupError::Crypto(e.to_string()))?;
            let ciphertext = cipher
                .encrypt(Nonce::from_slice(&nonce_bytes), plaintext_tgz)
                .map_err(|e| BackupError::Crypto(e.to_string()))?;

            let hdr = BackupEnvelopeHeader {
                version: 1,
                encrypted: true,
                sha256_plaintext,
                kdf_salt_b64: Some(B64.encode(salt)),
                nonce_b64: Some(B64.encode(nonce_bytes)),
            };
            (hdr, ciphertext)
        }
        None => {
            let hdr = BackupEnvelopeHeader {
                version: 1,
                encrypted: false,
                sha256_plaintext,
                kdf_salt_b64: None,
                nonce_b64: None,
            };
            (hdr, plaintext_tgz.to_vec())
        }
    };

    let header_json = serde_json::to_vec(&header)?;
    let mut out = Vec::with_capacity(MAGIC_HEADER.len() + header_json.len() + 1 + payload.len());
    out.extend_from_slice(MAGIC_HEADER);
    out.extend_from_slice(&header_json);
    out.push(b'\n');
    out.extend_from_slice(&payload);
    Ok(out)
}

/// Opens and verifies an `.nnbk` backup envelope:
/// - Decrypts with `passphrase` if encrypted.
/// - Verifies SHA-256 checksum against the header before returning plaintext `.tar.gz` bytes.
pub fn open_backup_payload(
    envelope: &[u8],
    passphrase: Option<&str>,
) -> Result<(BackupEnvelopeHeader, Vec<u8>), BackupError> {
    let rest = envelope
        .strip_prefix(MAGIC_HEADER)
        .ok_or_else(|| BackupError::InvalidArchive("missing NNBK1 magic header".to_string()))?;

    let newline_pos = rest
        .iter()
        .position(|&b| b == b'\n')
        .ok_or_else(|| BackupError::InvalidArchive("missing envelope header delimiter".to_string()))?;

    let header: BackupEnvelopeHeader = serde_json::from_slice(&rest[..newline_pos])?;
    let payload = &rest[newline_pos + 1..];

    let plaintext = if header.encrypted {
        let pass = passphrase.ok_or_else(|| {
            BackupError::Crypto("backup is encrypted; passphrase required".to_string())
        })?;
        let salt_b64 = header
            .kdf_salt_b64
            .as_deref()
            .ok_or_else(|| BackupError::InvalidArchive("missing kdf_salt_b64".to_string()))?;
        let nonce_b64 = header
            .nonce_b64
            .as_deref()
            .ok_or_else(|| BackupError::InvalidArchive("missing nonce_b64".to_string()))?;

        let salt = B64
            .decode(salt_b64)
            .map_err(|e| BackupError::InvalidArchive(format!("invalid salt base64: {e}")))?;
        let nonce_bytes = B64
            .decode(nonce_b64)
            .map_err(|e| BackupError::InvalidArchive(format!("invalid nonce base64: {e}")))?;
        if nonce_bytes.len() != 12 {
            return Err(BackupError::InvalidArchive("invalid AES-GCM nonce length".to_string()));
        }

        let key = derive_aes256_key(pass, &salt)?;
        let cipher =
            Aes256Gcm::new_from_slice(&key).map_err(|e| BackupError::Crypto(e.to_string()))?;
        cipher
            .decrypt(Nonce::from_slice(&nonce_bytes), payload)
            .map_err(|_| {
                BackupError::Crypto("decryption failed (wrong passphrase or corrupted file)".to_string())
            })?
    } else {
        payload.to_vec()
    };

    let actual_sha = sha256_hex(&plaintext);
    if actual_sha != header.sha256_plaintext {
        return Err(BackupError::ChecksumMismatch {
            expected: header.sha256_plaintext,
            actual: actual_sha,
        });
    }

    Ok((header, plaintext))
}

/// Peeks at the envelope header without decrypting (to check whether a file is encrypted).
pub fn inspect_envelope_header(envelope: &[u8]) -> Result<BackupEnvelopeHeader, BackupError> {
    let rest = envelope
        .strip_prefix(MAGIC_HEADER)
        .ok_or_else(|| BackupError::InvalidArchive("missing NNBK1 magic header".to_string()))?;
    let newline_pos = rest
        .iter()
        .position(|&b| b == b'\n')
        .ok_or_else(|| BackupError::InvalidArchive("missing envelope header delimiter".to_string()))?;
    Ok(serde_json::from_slice(&rest[..newline_pos])?)
}

fn derive_aes256_key(passphrase: &str, salt: &[u8]) -> Result<[u8; 32], BackupError> {
    let mut key = [0u8; 32];
    Argon2::default()
        .hash_password_into(passphrase.as_bytes(), salt, &mut key)
        .map_err(|e| BackupError::Crypto(format!("Argon2 key derivation failed: {e}")))?;
    Ok(key)
}

