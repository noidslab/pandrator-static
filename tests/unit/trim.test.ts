import { describe, expect, it } from 'vitest';
import { TAIL_MS, tailKind, trimEdgeSilence } from '../../src/lib/tts/trim';

const RATE = 24_000;
function passage(leadMs: number, speechMs: number, tailMs: number): Float32Array {
  const at = (ms: number) => (ms * RATE) / 1000;
  const pcm = new Float32Array(at(leadMs + speechMs + tailMs));
  for (let i = 0; i < at(speechMs); i += 1) pcm[at(leadMs) + i] = Math.sin(i / 8) * 0.5;
  return pcm;
}
const ms = (pcm: Float32Array) => (pcm.length * 1000) / RATE;

describe('passage edge silence', () => {
  it('shortens model padding to a gap that fits the punctuation', () => {
    const pcm = passage(320, 1000, 480);
    expect(ms(trimEdgeSilence(pcm, RATE, 'It ended.'))).toBeCloseTo(1040 + TAIL_MS.sentence, -1);
    expect(ms(trimEdgeSilence(pcm, RATE, 'and then,'))).toBeCloseTo(1040 + TAIL_MS.clause, -1);
    expect(ms(trimEdgeSilence(pcm, RATE, 'the grey line of'))).toBeCloseTo(1040 + TAIL_MS.open, -1);
  });

  it('never removes speech, adds samples, or touches short edges', () => {
    const tight = passage(10, 500, 20);
    expect(trimEdgeSilence(tight, RATE, 'Tight.')).toBe(tight);
    const pcm = passage(320, 1000, 480);
    const energy = (data: Float32Array) => data.reduce((sum, value) => sum + value * value, 0);
    expect(energy(trimEdgeSilence(pcm, RATE, 'x'))).toBeCloseTo(energy(pcm), 6);
  });

  it('keeps pauses inside the passage', () => {
    const pcm = new Float32Array([...passage(300, 400, 600), ...passage(0, 400, 480)]);
    expect(ms(trimEdgeSilence(pcm, RATE, 'One. Two.'))).toBeCloseTo(1440 + TAIL_MS.sentence, -1);
  });

  it('returns silence unchanged for the caller to reject', () => {
    const silence = new Float32Array(1000);
    expect(trimEdgeSilence(silence, RATE, 'x')).toBe(silence);
  });

  it('reads the ending through closing quotes', () => {
    expect(tailKind('“Stop!”')).toBe('sentence');
    expect(tailKind('he said —')).toBe('clause');
    expect(tailKind('of the')).toBe('open');
  });
});
