import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookPlayer, type PassageAudio } from '../../src/lib/audio/book-player';
import type { TakePlayer } from '../../src/lib/audio/playback';

/** Three passages in two chapters; `b` ends the first chapter. */
const PASSAGES = [
  { id: 'a', boundaryAfter: 'paragraph' as const },
  { id: 'b', boundaryAfter: 'chapter' as const },
  { id: 'c', boundaryAfter: 'none' as const }
];

function setup(recorded: string[]) {
  const audio = new Map<string, PassageAudio>(recorded.map((id) => [id, { path: id }]));
  const takes = {
    onEnded: null as (() => void) | null,
    onOutsideChange: null as ((state: 'playing' | 'paused') => void) | null,
    resume: vi.fn(async (_path: string) => {}),
    pause: vi.fn(),
    stop: vi.fn()
  };
  const missing: string[] = [];
  const player = new BookPlayer({
    takes: takes as unknown as TakePlayer,
    passages: () => PASSAGES,
    audioFor: (id) => audio.get(id) ?? 'missing',
    onChange: () => {},
    onMissing: (id) => missing.push(id),
    onError: (error) => {
      throw error;
    }
  });
  return { player, takes, audio, missing, played: () => takes.resume.mock.calls.map(([p]) => p) };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('BookPlayer', () => {
  it('plays on into the next chapter, pausing as long as the saved file does', () => {
    const { player, takes, played } = setup(['a', 'b', 'c']);
    player.play();
    takes.onEnded!();
    vi.advanceTimersByTime(299);
    expect(played()).toEqual(['a']);
    vi.advanceTimersByTime(1);
    takes.onEnded!();
    vi.advanceTimersByTime(999);
    expect(played()).toEqual(['a', 'b']);
    vi.advanceTimersByTime(1);
    expect(played()).toEqual(['a', 'b', 'c']);
    takes.onEnded!();
    expect(player).toMatchObject({ status: 'paused', current: 'a' });
  });

  it('waits for a passage that is not recorded yet and starts when it arrives', () => {
    const { player, audio, missing, played } = setup([]);
    player.play('b');
    expect(player).toMatchObject({ status: 'waiting', current: 'b' });
    expect(missing).toEqual(['b']);
    audio.set('a', { path: 'a' });
    player.refresh('a');
    expect(played()).toEqual([]);
    audio.set('b', { path: 'b' });
    player.refresh('b');
    expect(played()).toEqual(['b']);
    expect(player.status).toBe('playing');
  });

  it('skips passages that cannot be recorded', () => {
    const { player, audio, played } = setup(['c']);
    audio.set('a', 'failed');
    audio.set('b', 'failed');
    player.play();
    expect(played()).toEqual(['c']);
    audio.set('c', 'failed');
    player.play('c');
    expect(player.status).toBe('paused');
  });

  it('pausing between two passages goes on with the next one', () => {
    const { player, takes, played } = setup(['a', 'b', 'c']);
    player.play();
    takes.onEnded!();
    player.pause();
    vi.advanceTimersByTime(5_000);
    expect(played()).toEqual(['a']);
    player.play();
    expect(played()).toEqual(['a', 'b']);
  });

  it('moves without starting playback while paused, and follows media keys', () => {
    const { player, takes, played } = setup(['a', 'b', 'c']);
    player.moveTo('b');
    expect(player).toMatchObject({ status: 'paused', current: 'b' });
    expect([player.canStep(-1), player.canStep(1)]).toEqual([true, true]);
    player.step(1);
    expect(player.canStep(1)).toBe(false);
    expect(played()).toEqual([]);
    player.play();
    takes.onOutsideChange!('paused');
    expect(player.status).toBe('paused');
    takes.onOutsideChange!('playing');
    expect(player.status).toBe('playing');
    player.step(-1);
    expect(played()).toEqual(['c', 'b']);
  });
});
