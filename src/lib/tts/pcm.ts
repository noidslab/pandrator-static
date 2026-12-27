/**
 * Sanitized model output before it becomes a take.
 *
 * Kokoro occasionally overshoots [-1, 1] on loud passages (peaks up to ~1.15
 * observed on real books). Rejecting such a take would fail the same segment
 * forever, so the buffer is peak-normalized instead: gain-scaled as a whole,
 * which preserves the waveform shape without clipping. Downstream PCM16
 * conversion keeps its own clamp as defense in depth. Grossly out-of-range
 * output is an inference failure, not loud speech; normalizing it hides GPU
 * numerical failures as apparently valid crackling audio.
 */
export interface SanitizedAudio {
  /** A copy of the input with peak ≤ 1. */
  pcm: Float32Array;
  /** Peak of `pcm` — always ≤ 1. */
  peak: number;
  /** Original peak when normalization was applied. */
  normalizedFrom?: number;
}

export function sanitizeModelAudio(input: Float32Array): SanitizedAudio {
  let peak = 0;
  for (let i = 0; i < input.length; i += 1) {
    const value = input[i];
    if (!Number.isFinite(value)) {
      throw new Error(`non-finite sample at index ${i}`);
    }
    const magnitude = Math.abs(value);
    if (magnitude > peak) {
      peak = magnitude;
    }
  }
  if (peak < 1e-6) {
    throw new Error('model returned only silence');
  }
  // Allow modest overshoot (observed up to 1.15), with 6 dB headroom.
  // This is a conservative validity bound, not a speech-quality detector.
  if (peak > 2) {
    throw new Error(
      `model returned invalid audio (peak ${peak}); refusing to normalize corrupted output`
    );
  }
  const pcm = new Float32Array(input);
  if (peak <= 1) {
    return { pcm, peak };
  }
  const gain = 1 / peak;
  for (let i = 0; i < pcm.length; i += 1) {
    pcm[i] *= gain;
  }
  return { pcm, peak: 1, normalizedFrom: peak };
}
