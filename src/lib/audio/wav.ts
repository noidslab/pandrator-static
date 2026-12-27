/**
 * PCM16 WAV writer with explicit size/sample checks (M02 design line, M03.7,
 * M08.9 groundwork): refuses overflow, rejects non-finite samples, and clamps
 * through a verified range so quantization can never wrap around.
 */

export const WAV_HEADER_BYTES = 44;

/** Total file size for `sampleCount` PCM16 samples, or null on RIFF overflow. */
export function wavByteLength(sampleCount: number): number | null {
  if (!Number.isSafeInteger(sampleCount) || sampleCount < 0) {
    return null;
  }
  const bytes = WAV_HEADER_BYTES + sampleCount * 2;
  // RIFF size fields are unsigned 32-bit; the 8-byte RIFF header id+size
  // consumes the rest of the 4 GiB address space.
  if (bytes > 0xffff_ffff - 8) {
    return null;
  }
  return bytes;
}

/**
 * Encode mono float32 samples as a 16-bit PCM WAV file.
 * Throws on non-finite input, invalid sample rates, and oversized output.
 */
export function encodeWavPcm16(samples: Float32Array, sampleRate: number): ArrayBuffer {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || sampleRate > 768_000) {
    throw new RangeError(`Invalid sample rate: ${sampleRate}`);
  }
  const total = wavByteLength(samples.length);
  if (total === null) {
    throw new RangeError(`WAV would exceed the RIFF size limit (${samples.length} samples)`);
  }

  const buffer = new ArrayBuffer(total);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  const dataSize = samples.length * 2;
  writeAscii(0, 'RIFF');
  view.setUint32(4, total - 8, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // format = PCM
  view.setUint16(22, 1, true); // channels = mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  let peak = 0;
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const value = samples[i];
    if (!Number.isFinite(value)) {
      throw new RangeError(`Non-finite sample at index ${i}: ${value}`);
    }
    const magnitude = Math.abs(value);
    if (magnitude > peak) {
      peak = magnitude;
    }
    const clamped = value > 1 ? 1 : value < -1 ? -1 : value;
    const quantized = Math.round(clamped * (clamped < 0 ? 0x8000 : 0x7fff));
    view.setInt16(offset, quantized, true);
    offset += 2;
  }
  return buffer;
}

export interface ParsedWav {
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  dataBytes: number;
  /** Duration implied by the data chunk, in seconds. */
  durationSeconds: number;
}

/** Minimal structural reader used by tests and diagnostics. */
export function parseWav(buffer: ArrayBuffer): ParsedWav {
  const view = new DataView(buffer);
  const readAscii = (offset: number, length: number): string =>
    Array.from({ length }, (_, i) => String.fromCharCode(view.getUint8(offset + i))).join('');
  if (buffer.byteLength < 44 || readAscii(0, 4) !== 'RIFF' || readAscii(8, 4) !== 'WAVE') {
    throw new Error('Not a RIFF/WAVE buffer');
  }
  if (view.getUint32(4, true) !== buffer.byteLength - 8) {
    throw new Error('RIFF size mismatch');
  }
  if (readAscii(12, 4) !== 'fmt ' || readAscii(36, 4) !== 'data') {
    throw new Error('Unexpected chunk layout');
  }
  const channels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const bitsPerSample = view.getUint16(34, true);
  const dataBytes = view.getUint32(40, true);
  if (dataBytes !== buffer.byteLength - 44) {
    throw new Error('Data chunk size mismatch');
  }
  const frameBytes = channels * (bitsPerSample / 8);
  if (frameBytes <= 0 || dataBytes % frameBytes !== 0) {
    throw new Error('Data chunk is not a whole number of frames');
  }
  return {
    channels,
    sampleRate,
    bitsPerSample,
    dataBytes,
    durationSeconds: dataBytes / frameBytes / sampleRate
  };
}
