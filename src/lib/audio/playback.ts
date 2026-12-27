/**
 * Take playback (M07.1). One audible take at a time; object URLs are
 * revoked on every stop/replace so repeated listening never leaks blobs.
 */
import { getFileStore } from '../storage/files';

export class TakePlayer {
  private epoch = 0;
  private audio: HTMLAudioElement | null = null;
  private url: string | null = null;
  private path: string | null = null;
  /** What this app asked for; anything else came from media keys or a headset. */
  private wanted: 'playing' | 'paused' = 'paused';
  /** Called when playback reaches the end of the take. */
  onEnded: (() => void) | null = null;
  /** Called when something other than this app paused or resumed the audio. */
  onOutsideChange: ((state: 'playing' | 'paused') => void) | null = null;

  /** Path of the take currently loaded (playing or paused). */
  get currentPath(): string | null {
    return this.path;
  }

  /** Play the take at `path`: from the start, or from where it was paused. */
  async resume(path: string): Promise<void> {
    this.wanted = 'playing';
    if (this.audio && this.path === path) {
      await this.audio.play();
      return;
    }
    this.stop();
    const epoch = this.epoch;
    const blob = await getFileStore().readBlob(path);
    if (epoch !== this.epoch) return;
    this.url = URL.createObjectURL(blob);
    this.path = path;
    const audio = new Audio(this.url);
    audio.onended = () => this.onEnded?.();
    const changed = (state: 'playing' | 'paused'): void => {
      if (this.audio !== audio || this.wanted === state || audio.ended) return;
      this.wanted = state;
      this.onOutsideChange?.(state);
    };
    audio.onpause = () => changed('paused');
    audio.onplay = () => changed('playing');
    this.audio = audio;
    const stopped = (): boolean => this.audio !== audio || this.wanted === 'paused';
    try {
      await audio.play();
    } catch (error) {
      // `play()` also rejects when the audio is stopped before it started.
      if (stopped()) return;
      this.stop();
      throw error;
    }
  }

  pause(): void {
    this.epoch++; // A read that is under way must not start playing.
    this.wanted = 'paused';
    this.audio?.pause();
  }

  stop(): void {
    this.epoch++;
    const audio = this.audio;
    this.audio = null;
    this.path = null;
    if (audio) {
      audio.pause();
      audio.src = '';
    }
    if (this.url) {
      URL.revokeObjectURL(this.url);
      this.url = null;
    }
  }
}

/** Session-shared player: never two takes audibly at once. */
export const sharedTakePlayer = new TakePlayer();
