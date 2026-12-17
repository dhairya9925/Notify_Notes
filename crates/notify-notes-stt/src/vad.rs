/// Trims leading, trailing, and long internal silence from mono 16-bit PCM audio
/// using frame RMS energy Voice Activity Detection (VAD).
pub fn trim_silence_pcm16(
    samples: &[i16],
    sample_rate: u32,
    rms_threshold: f32,
    pad_ms: u32,
) -> Vec<i16> {
    if samples.is_empty() || sample_rate == 0 {
        return Vec::new();
    }

    let frame_len = ((sample_rate as usize) * 20 / 1000).max(1);
    let pad_frames = (pad_ms / 20).max(1) as usize;
    let frame_count = samples.len().div_ceil(frame_len);

    let mut is_speech = vec![false; frame_count];
    for (idx, chunk) in samples.chunks(frame_len).enumerate() {
        let rms = frame_rms_normalized(chunk);
        if rms >= rms_threshold {
            is_speech[idx] = true;
        }
    }

    if !is_speech.iter().any(|&v| v) {
        return Vec::new();
    }

    // Dilate active speech mask by `pad_frames` on both sides.
    let mut keep = vec![false; frame_count];
    for (idx, &active) in is_speech.iter().enumerate() {
        if active {
            let start = idx.saturating_sub(pad_frames);
            let end = (idx + pad_frames + 1).min(frame_count);
            for slot in &mut keep[start..end] {
                *slot = true;
            }
        }
    }

    let mut out = Vec::with_capacity(samples.len());
    for (idx, chunk) in samples.chunks(frame_len).enumerate() {
        if keep[idx] {
            out.extend_from_slice(chunk);
        }
    }
    out
}

fn frame_rms_normalized(chunk: &[i16]) -> f32 {
    if chunk.is_empty() {
        return 0.0;
    }
    let sum_sq: f64 = chunk
        .iter()
        .map(|&s| {
            let norm = f64::from(s) / 32768.0;
            norm * norm
        })
        .sum();
    (sum_sq / chunk.len() as f64).sqrt() as f32
}

/// Encodes mono 16-bit little-endian PCM samples into a standard RIFF/WAVE byte buffer.
pub fn encode_wav_pcm16(samples: &[i16], sample_rate: u32) -> Vec<u8> {
    let data_bytes = (samples.len() * 2) as u32;
    let byte_rate = sample_rate * 2;
    let riff_size = 36 + data_bytes;

    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // PCM fmt chunk size
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM format = 1
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes()); // block align
    out.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for &s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

