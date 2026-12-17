use notify_notes_stt::{
    build_transcription_multipart, encode_wav_pcm16, transcribe_wav, trim_silence_pcm16, SttError,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[test]
fn vad_trims_leading_trailing_silence_and_drops_pure_silence() {
    let sample_rate = 16_000;
    // 1 second silence -> return empty
    let silent = vec![0i16; sample_rate as usize];
    assert!(trim_silence_pcm16(&silent, sample_rate, 0.015, 100).is_empty());

    // 500ms silence + 300ms speech + 500ms silence
    let mut mixed = vec![0i16; (sample_rate / 2) as usize];
    mixed.extend(std::iter::repeat_n(12_000i16, (sample_rate * 3 / 10) as usize));
    mixed.extend(std::iter::repeat_n(0i16, (sample_rate / 2) as usize));

    let trimmed = trim_silence_pcm16(&mixed, sample_rate, 0.015, 60);
    assert!(trimmed.len() < mixed.len());
    assert!(trimmed.len() >= (sample_rate * 3 / 10) as usize);

    let wav = encode_wav_pcm16(&trimmed, sample_rate);
    assert_eq!(&wav[0..4], b"RIFF");
    assert_eq!(&wav[8..12], b"WAVE");
    assert_eq!(wav.len(), 44 + trimmed.len() * 2);
}

#[test]
fn multipart_payload_contains_wav_model_and_language() {
    let wav = encode_wav_pcm16(&[1000, -1000], 16_000);
    let body = build_transcription_multipart("BOUND", &wav, "whisper-1", Some("en"));
    let text = String::from_utf8_lossy(&body);
    assert!(text.contains("name=\"file\"; filename=\"dictation.wav\""));
    assert!(text.contains("name=\"model\"\r\n\r\nwhisper-1"));
    assert!(text.contains("name=\"language\"\r\n\r\nen"));
}

#[tokio::test]
async fn transcribe_wav_posts_to_openai_compatible_mock_server() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn(async move {
        let (mut sock, _) = listener.accept().await.unwrap();
        let mut buf = vec![0u8; 8192];
        let n = sock.read(&mut buf).await.unwrap();
        let req_text = String::from_utf8_lossy(&buf[..n]).to_string();
        assert!(req_text.contains("POST /v1/audio/transcriptions"));
        assert!(req_text.contains("authorization: Bearer sk-test-key")
            || req_text.contains("Authorization: Bearer sk-test-key"));
        assert!(req_text.contains("whisper-1"));

        let body = r#"{"text":"Buy milk tomorrow 6pm"}"#;
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        sock.write_all(resp.as_bytes()).await.unwrap();
    });

    let wav = encode_wav_pcm16(&[9000; 3200], 16_000);
    let url = format!("http://{addr}/v1/audio/transcriptions");
    let transcript = transcribe_wav(&url, Some("sk-test-key"), "whisper-1", Some("en"), &wav)
        .await
        .unwrap();

    assert_eq!(transcript, "Buy milk tomorrow 6pm");
    server.await.unwrap();
}

#[tokio::test]
async fn rejects_invalid_endpoint_and_empty_audio() {
    let err = transcribe_wav("ftp://bad", None, "whisper-1", None, &[0u8; 100])
        .await
        .unwrap_err();
    assert!(matches!(err, SttError::InvalidEndpoint(_)));

    let err2 = transcribe_wav("https://api.openai.com/v1/audio/transcriptions", None, "whisper-1", None, &[0u8; 44])
        .await
        .unwrap_err();
    assert!(matches!(err2, SttError::EmptyAudio));
}

