import { describe, expect, it } from "vitest";
import { float32ToPcm16, trimSilencePcm16Client } from "../lib/audioVad";

describe("Phase 5: Client VAD silence trimming", () => {
  it("converts Float32 samples and drops pure silence", () => {
    const floatSilence = new Float32Array(16000);
    const pcm = float32ToPcm16(floatSilence);
    expect(pcm).toHaveLength(16000);
    expect(trimSilencePcm16Client(pcm, 16000)).toEqual([]);
  });

  it("trims leading and trailing silence while preserving speech", () => {
    const sr = 16000;
    const samples: number[] = [
      ...new Array<number>(sr / 2).fill(0),
      ...new Array<number>(sr / 4).fill(10000),
      ...new Array<number>(sr / 2).fill(0),
    ];
    const trimmed = trimSilencePcm16Client(samples, sr, 0.015, 60);
    expect(trimmed.length).toBeGreaterThanOrEqual(sr / 4);
    expect(trimmed.length).toBeLessThan(samples.length);
  });
});

