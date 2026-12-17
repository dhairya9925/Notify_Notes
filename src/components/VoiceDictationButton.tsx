import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, Square } from "lucide-react";
import { api } from "../lib/api";
import { MicrophoneRecorder, trimSilencePcm16Client } from "../lib/audioVad";

interface VoiceDictationButtonProps {
  mode: "toggle" | "push_to_talk";
  shortcut: string;
  onTranscript: (text: string) => void;
}

export function VoiceDictationButton({
  mode,
  shortcut,
  onTranscript,
}: VoiceDictationButtonProps) {
  const [state, setState] = useState<"idle" | "recording" | "transcribing">("idle");
  const [error, setError] = useState<string | null>(null);
  const recorderRef = useRef<MicrophoneRecorder | null>(null);

  const stopAndTranscribe = useCallback(async () => {
    const rec = recorderRef.current;
    if (!rec) return;
    recorderRef.current = null;
    setState("transcribing");
    setError(null);
    try {
      const { samples, sampleRate } = await rec.stop();
      const trimmed = trimSilencePcm16Client(samples, sampleRate);
      if (trimmed.length === 0) {
        setError("No speech detected");
        setState("idle");
        return;
      }
      const text = await api.transcribeVoicePcm(trimmed, sampleRate);
      if (text) onTranscript(text);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setState("idle");
    }
  }, [onTranscript]);

  const startRecording = useCallback(async () => {
    if (state !== "idle") return;
    setError(null);
    const rec = new MicrophoneRecorder();
    try {
      await rec.start();
      recorderRef.current = rec;
      setState("recording");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState("idle");
    }
  }, [state]);

  // Toggle shortcut inside editor (default Ctrl+Shift+V)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (shortcut.toLowerCase() === "ctrl+shift+v") {
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "v") {
          e.preventDefault();
          if (state === "recording") {
            void stopAndTranscribe();
          } else if (state === "idle") {
            void startRecording();
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shortcut, startRecording, state, stopAndTranscribe]);

  useEffect(() => {
    return () => {
      if (recorderRef.current) {
        void recorderRef.current.stop();
      }
    };
  }, []);

  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
      {mode === "push_to_talk" ? (
        <button
          type="button"
          className={`btn ${state === "recording" ? "btn-danger" : ""}`}
          style={{ minHeight: "28px", padding: "3px 10px", fontSize: "12px" }}
          disabled={state === "transcribing"}
          onPointerDown={() => void startRecording()}
          onPointerUp={() => void stopAndTranscribe()}
          aria-label="Hold to dictate"
        >
          <Mic size={13} aria-hidden="true" />
          <span>
            {state === "recording"
              ? "Listening…"
              : state === "transcribing"
                ? "Transcribing…"
                : "Hold to Talk"}
          </span>
        </button>
      ) : (
        <button
          type="button"
          className={`btn ${state === "recording" ? "btn-danger" : ""}`}
          style={{ minHeight: "28px", padding: "3px 10px", fontSize: "12px" }}
          disabled={state === "transcribing"}
          aria-pressed={state === "recording"}
          onClick={() => {
            if (state === "recording") {
              void stopAndTranscribe();
            } else {
              void startRecording();
            }
          }}
        >
          {state === "recording" ? (
            <Square size={12} aria-hidden="true" />
          ) : (
            <Mic size={13} aria-hidden="true" />
          )}
          <span>
            {state === "recording"
              ? "Recording… Stop"
              : state === "transcribing"
                ? "Transcribing…"
                : `Dictate (${shortcut})`}
          </span>
        </button>
      )}

      {error && (
        <span role="status" style={{ fontSize: "11px", color: "var(--color-danger)" }}>
          {error}
        </span>
      )}
    </div>
  );
}

