import { describe, expect, it } from 'vitest';
import { encodeWavPcm16, parseWav, wavByteLength, WAV_HEADER_BYTES } from '../../src/lib/audio/wav';

function int16At(buffer: ArrayBuffer, sampleIndex: number): number {
  return new DataView(buffer).getInt16(WAV_HEADER_BYTES + sampleIndex * 2, true);
}

describe('PCM16 WAV writer (M03.7)', () => {
  it('writes a structurally valid header with exact sample counts', () => {
    const samples = new Float32Array(240); // 10 ms at 24 kHz
    const buffer = encodeWavPcm16(samples, 24_000);
    expect(buffer.byteLength).toBe(WAV_HEADER_BYTES + 240 * 2);
    const parsed = parseWav(buffer);
    expect(parsed.channels).toBe(1);
    expect(parsed.sampleRate).toBe(24_000);
    expect(parsed.bitsPerSample).toBe(16);
    expect(parsed.dataBytes).toBe(480);
    expect(parsed.durationSeconds).toBeCloseTo(0.01, 10);
  });

  it('preserves the sample rate it was given (never relabels)', () => {
    const parsed = parseWav(encodeWavPcm16(new Float32Array(8), 16_000));
    expect(parsed.sampleRate).toBe(16_000);
  });

  it('quantizes known values without wraparound', () => {
    const buffer = encodeWavPcm16(new Float32Array([0, 1, -1, 0.5, -0.5, 0.25]), 24_000);
    expect(int16At(buffer, 0)).toBe(0);
    expect(int16At(buffer, 1)).toBe(32_767);
    expect(int16At(buffer, 2)).toBe(-32_768);
    expect(int16At(buffer, 3)).toBe(16_384);
    expect(int16At(buffer, 4)).toBe(-16_384);
    expect(int16At(buffer, 5)).toBe(8_192);
  });

  it('clamps out-of-range values instead of wrapping', () => {
    const buffer = encodeWavPcm16(new Float32Array([4.2, -4.2]), 24_000);
    expect(int16At(buffer, 0)).toBe(32_767);
    expect(int16At(buffer, 1)).toBe(-32_768);
  });

  it('rejects non-finite samples', () => {
    expect(() => encodeWavPcm16(new Float32Array([0, NaN]), 24_000)).toThrow(/Non-finite/);
    expect(() => encodeWavPcm16(new Float32Array([Infinity]), 24_000)).toThrow(/Non-finite/);
  });

  it('rejects invalid sample rates', () => {
    expect(() => encodeWavPcm16(new Float32Array(1), 0)).toThrow(/sample rate/);
    expect(() => encodeWavPcm16(new Float32Array(1), 24_000.5)).toThrow(/sample rate/);
    expect(() => encodeWavPcm16(new Float32Array(1), -1)).toThrow(/sample rate/);
  });

  it('computes RIFF-safe byte lengths and refuses overflow', () => {
    expect(wavByteLength(0)).toBe(WAV_HEADER_BYTES);
    expect(wavByteLength(1_000)).toBe(WAV_HEADER_BYTES + 2_000);
    expect(wavByteLength(-1)).toBeNull();
    expect(wavByteLength(2 ** 31)).toBeNull();
    expect(wavByteLength((0xffff_ffff - 8 - WAV_HEADER_BYTES) / 2 + 1)).toBeNull();
  });

  it('detects corrupted containers on read', () => {
    const buffer = encodeWavPcm16(new Float32Array(4), 24_000);
    const view = new DataView(buffer);
    view.setUint32(40, 3, true); // data size no longer matches the body
    expect(() => parseWav(buffer)).toThrow(/Data chunk size mismatch/);
    const truncated = buffer.slice(0, 20);
    expect(() => parseWav(truncated)).toThrow();
  });
});
