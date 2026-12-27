/**
 * Band-limited sample-rate conversion for one passage.
 *
 * Every take in a book is stored at one rate, so voices can be mixed or
 * swapped without touching playback or export. The filter is a Kaiser-windowed
 * sinc (about 60 dB of alias rejection), evaluated as a polyphase bank.
 */
const TAPS = 96;
const HALF = TAPS / 2;
const KAISER_BETA = 5.65;
/** Middle of the filter's slope, as a share of the lower Nyquist frequency. */
const CUTOFF = 0.95;

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

function bessel0(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; term > sum * 1e-9; k += 1) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

function buildPhases(up: number, cutoff: number): Float32Array {
  const bank = new Float32Array(up * TAPS);
  for (let phase = 0; phase < up; phase += 1) {
    let total = 0;
    for (let k = 0; k < TAPS; k += 1) {
      const d = k - HALF + 1 - phase / up;
      const edge = Math.min(1, Math.abs(d) / HALF);
      const window = bessel0(KAISER_BETA * Math.sqrt(1 - edge * edge)) / bessel0(KAISER_BETA);
      const x = 2 * Math.PI * cutoff * d;
      const value = (d === 0 ? 1 : Math.sin(x) / x) * window;
      bank[phase * TAPS + k] = value;
      total += value;
    }
    for (let k = 0; k < TAPS; k += 1) bank[phase * TAPS + k] /= total;
  }
  return bank;
}

const banks = new Map<string, Float32Array>();

export function resample(pcm: Float32Array, from: number, to: number): Float32Array {
  if (from === to || pcm.length === 0) return pcm;
  const divisor = gcd(from, to);
  const up = to / divisor;
  const down = from / divisor;
  const key = `${from}:${to}`;
  let bank = banks.get(key);
  if (!bank) {
    bank = buildPhases(up, (0.5 * Math.min(from, to) * CUTOFF) / from);
    banks.set(key, bank);
  }
  const padded = new Float32Array(pcm.length + TAPS);
  padded.set(pcm, HALF);
  const output = new Float32Array(Math.floor((pcm.length * up) / down));
  for (let n = 0; n < output.length; n += 1) {
    const at = n * down;
    // `padded` starts HALF samples early and the kernel HALF - 1 before center.
    const start = Math.floor(at / up) + 1;
    const row = (at % up) * TAPS;
    let sum = 0;
    for (let k = 0; k < TAPS; k += 1) sum += padded[start + k] * bank[row + k];
    output[n] = sum;
  }
  return output;
}
