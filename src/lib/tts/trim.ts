/**
 * Edge silence of one spoken passage.
 *
 * Kokoro pads every passage with roughly 0.3 s before and 0.5 s after the
 * speech. Books are spoken as many short passages, so that padding becomes a
 * 0.8 s hole at every join — including joins in the middle of a sentence. The
 * padding is replaced by a deliberate, short gap that depends on how the text
 * ends. Paragraph and chapter pauses are still added by the export timeline.
 */
const FRAME_MS = 5;
/** Kept before the first audible frame, so soft consonants keep their attack. */
const LEAD_MS = 40;
/** Room tone kept after the last audible frame. */
export const TAIL_MS = { sentence: 380, clause: 200, open: 90 } as const;
/** Audible means above this share of the passage's peak (about -46 dB). */
const RELATIVE_FLOOR = 0.005;
const ABSOLUTE_FLOOR = 0.0008;

export function tailKind(text: string): keyof typeof TAIL_MS {
  const end = text.trimEnd().replace(/["'”’»)\]]+$/u, '');
  if (/[.!?…]$/u.test(end)) return 'sentence';
  return /[,;:—–-]$/u.test(end) ? 'clause' : 'open';
}

export function trimEdgeSilence(pcm: Float32Array, sampleRate: number, text: string): Float32Array {
  const frame = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
  let peak = 0;
  for (const sample of pcm) peak = Math.max(peak, Math.abs(sample));
  const floor = Math.max(ABSOLUTE_FLOOR, peak * RELATIVE_FLOOR);
  const audible = (index: number): boolean => {
    const end = Math.min(pcm.length, (index + 1) * frame);
    let sum = 0;
    for (let i = index * frame; i < end; i += 1) sum += pcm[i] * pcm[i];
    return Math.sqrt(sum / (end - index * frame)) > floor;
  };
  const frames = Math.ceil(pcm.length / frame);
  let first = 0;
  while (first < frames && !audible(first)) first += 1;
  if (first === frames) return pcm;
  let last = frames - 1;
  while (last > first && !audible(last)) last -= 1;

  const ms = sampleRate / 1000;
  const start = Math.max(0, first * frame - Math.round(LEAD_MS * ms));
  const end = Math.min(pcm.length, (last + 1) * frame + Math.round(TAIL_MS[tailKind(text)] * ms));
  return start === 0 && end === pcm.length ? pcm : pcm.slice(start, end);
}
