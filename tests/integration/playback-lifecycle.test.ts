import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { freshState } from './helpers';
import { getFileStore } from '../../src/lib/storage/files';
import { TakePlayer } from '../../src/lib/audio/playback';
let sounds: {
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  paused: boolean;
  src: string;
}[];
beforeEach(async () => {
  await freshState();
  sounds = [];
  vi.stubGlobal(
    'Audio',
    class {
      paused = true;
      play = vi.fn(async () => {
        this.paused = false;
      });
      pause = vi.fn(() => {
        this.paused = true;
      });
      constructor(public src: string) {
        sounds.push(this);
      }
    }
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('ignores a pending read after stop and does not create an audio element', async () => {
  let finish!: (blob: Blob) => void;
  vi.spyOn(getFileStore(), 'readBlob').mockReturnValue(
    new Promise((resolve) => (finish = resolve))
  );
  const player = new TakePlayer();
  const pending = player.resume('first.wav');
  player.stop();
  finish(new Blob(['audio']));
  await pending;
  expect(sounds).toHaveLength(0);
  expect(player.currentPath).toBeNull();
});
it('a slower old read cannot replace a newer selected passage', async () => {
  let finish!: (blob: Blob) => void;
  vi.spyOn(getFileStore(), 'readBlob')
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    .mockResolvedValue(new Blob(['audio']));
  const player = new TakePlayer();
  const old = player.resume('old.wav');
  await player.resume('new.wav');
  finish(new Blob(['old audio']));
  await old;
  expect(sounds).toHaveLength(1);
  expect(player.currentPath).toBe('new.wav');
  expect(sounds[0].play).toHaveBeenCalledTimes(1);
  player.stop();
  expect(sounds[0].pause).toHaveBeenCalled();
});
it('pausing keeps the place, and media keys are reported while own calls are not', async () => {
  vi.spyOn(getFileStore(), 'readBlob').mockResolvedValue(new Blob(['audio']));
  const player = new TakePlayer();
  const outside: string[] = [];
  player.onOutsideChange = (state) => outside.push(state);
  await player.resume('one.wav');
  const audio = sounds[0] as unknown as { onpause: () => void; onplay: () => void };
  player.pause();
  audio.onpause();
  await player.resume('one.wav');
  audio.onplay();
  expect(sounds).toHaveLength(1);
  expect(outside).toEqual([]);
  audio.onpause();
  audio.onplay();
  expect(outside).toEqual(['paused', 'playing']);
});
