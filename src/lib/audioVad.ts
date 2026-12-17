/** Converts normalized Web Audio Float32 samples into 16-bit signed PCM integers. */
export function float32ToPcm16(samples: Float32Array): number[] {
  const out = new Array<number>(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }
  return out;
}

/**
 * Trims leading/trailing/long silence from mono PCM16 samples using 20ms frame RMS energy.
 * Prevents Whisper from hallucinating text on silence and saves upload bandwidth.
 */
export function trimSilencePcm16Client(
  samples: number[],
  sampleRate: number,
  rmsThreshold = 0.015,
  padMs = 160
): number[] {
  if (samples.length === 0 || sampleRate <= 0) return [];

  const frameLen = Math.max(1, Math.floor((sampleRate * 20) / 1000));
  const padFrames = Math.max(1, Math.floor(padMs / 20));
  const frameCount = Math.ceil(samples.length / frameLen);
  const active = new Array<boolean>(frameCount).fill(false);

  for (let f = 0; f < frameCount; f++) {
    const start = f * frameLen;
    const end = Math.min(samples.length, start + frameLen);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const norm = samples[i] / 32768;
      sumSq += norm * norm;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    if (rms >= rmsThreshold) {
      active[f] = true;
    }
  }

  if (!active.some(Boolean)) return [];

  const keep = new Array<boolean>(frameCount).fill(false);
  for (let f = 0; f < frameCount; f++) {
    if (!active[f]) continue;
    const lo = Math.max(0, f - padFrames);
    const hi = Math.min(frameCount, f + padFrames + 1);
    for (let k = lo; k < hi; k++) keep[k] = true;
  }

  const out: number[] = [];
  for (let f = 0; f < frameCount; f++) {
    if (!keep[f]) continue;
    const start = f * frameLen;
    const end = Math.min(samples.length, start + frameLen);
    for (let i = start; i < end; i++) out.push(samples[i]);
  }
  return out;
}

/** Lightweight microphone recorder collecting mono PCM16 samples at the AudioContext rate. */
export class MicrophoneRecorder {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private chunks: number[] = [];
  private sampleRate = 16000;

  async start(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone capture is unavailable in this WebView");
    }
    this.chunks = [];
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    const ctx = new AudioContext({ sampleRate: 16000 });
    this.ctx = ctx;
    this.sampleRate = ctx.sampleRate;
    const source = ctx.createMediaStreamSource(this.stream);
    this.source = source;
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    this.processor = processor;
    processor.onaudioprocess = (ev) => {
      const channel = ev.inputBuffer.getChannelData(0);
      const pcm = float32ToPcm16(channel);
      for (let i = 0; i < pcm.length; i++) {
        this.chunks.push(pcm[i]);
      }
    };
    source.connect(processor);
    processor.connect(ctx.destination);
  }

  async stop(): Promise<{ samples: number[]; sampleRate: number }> {
    this.processor?.disconnect();
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.ctx) {
      await this.ctx.close();
    }
    this.processor = null;
    this.source = null;
    this.stream = null;
    this.ctx = null;
    return { samples: this.chunks, sampleRate: this.sampleRate };
  }
}

