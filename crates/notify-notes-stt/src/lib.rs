pub mod client;
pub mod vad;

pub use client::{
    build_transcription_multipart, transcribe_wav, SttError, KEYRING_STT_API_KEY,
};
pub use vad::{encode_wav_pcm16, trim_silence_pcm16};

