import { describe, expect, it } from 'vitest';

import { sanitizeModelAudio } from '../../src/lib/tts/pcm';

describe('sanitizeModelAudio', () => {
  it('passes clean audio through unchanged', () => {
    const input = new Float32Array([0.1, -0.75, 0.99, -0.2]);
    const out = sanitizeModelAudio(input);
    expect(Array.from(out.pcm)).toEqual(Array.from(input));
    expect(out.peak).toBeCloseTo(0.99, 6);
    expect(out.normalizedFrom).toBeUndefined();
    // The input must not be mutated.
    expect(input[1]).toBe(-0.75);
  });

  it('normalizes overshooting audio instead of rejecting it (regression: real-book soak, G14)', () => {
    // Peaks observed on the final segments of Dr Jekyll and Mr Hyde.
    for (const peak of [1.0019, 1.1169, 1.1528]) {
      const input = new Float32Array([peak / 2, -peak, peak / 4]);
      const out = sanitizeModelAudio(input);
      expect(out.peak).toBe(1);
      expect(out.normalizedFrom).toBeCloseTo(peak, 6);
      // Waveform shape preserved: ratios between samples unchanged.
      expect(out.pcm[1]).toBeCloseTo(-1, 6);
      expect(out.pcm[0]).toBeCloseTo(0.5, 6);
      expect(out.pcm[2]).toBeCloseTo(0.25, 6);
      for (const value of out.pcm) {
        expect(Math.abs(value)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('rejects non-finite samples', () => {
    const input = new Float32Array([0.5, Number.NaN, 0.25]);
    expect(() => sanitizeModelAudio(input)).toThrow('non-finite sample at index 1');
    const inf = new Float32Array([0, Number.POSITIVE_INFINITY]);
    expect(() => sanitizeModelAudio(inf)).toThrow('non-finite sample at index 1');
  });

  it('rejects silence', () => {
    expect(() => sanitizeModelAudio(new Float32Array(16))).toThrow('model returned only silence');
  });

  it('rejects finite numerical corruption instead of normalizing it into a take', () => {
    // Firefox WebGPU report: this peak previously became a completed crackling take.
    for (const peak of [2.01, 5338938.5, -5338938.5]) {
      expect(() => sanitizeModelAudio(new Float32Array([0.1, peak, -0.1]))).toThrow(
        'refusing to normalize corrupted output'
      );
    }
    expect(sanitizeModelAudio(new Float32Array([0, 2, -2])).peak).toBe(1);
  });
});
