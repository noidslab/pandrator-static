/**
 * Plays a book passage by passage, across chapters, with the same pauses as
 * the exported file. A passage that is not recorded yet is waited for, so
 * listening can start as soon as the first one is spoken.
 */
import type { SegmentRecord } from '../storage/types';
import type { TakePlayer } from './playback';
import { PAUSE_MS } from './timeline';

export type PlayerStatus = 'paused' | 'playing' | 'waiting';
export type PassageAudio = { path: string } | 'missing' | 'failed';
type Passage = Pick<SegmentRecord, 'id' | 'boundaryAfter'>;

export interface BookPlayerOptions {
  takes: TakePlayer;
  /** Narrated passages in reading order; asked again at every step. */
  passages: () => readonly Passage[];
  audioFor: (id: string) => PassageAudio;
  /** Status or current passage changed. */
  onChange: () => void;
  /** Playback needs this passage and it has no audio. */
  onMissing: (id: string) => void;
  onError: (error: unknown) => void;
}

export class BookPlayer {
  status: PlayerStatus = 'paused';
  current: string | null = null;
  private gap: ReturnType<typeof setTimeout> | null = null;
  private readonly options: BookPlayerOptions;

  constructor(options: BookPlayerOptions) {
    this.options = options;
    options.takes.onEnded = () => this.finished();
    // Media keys and headsets control the audio without asking this class.
    options.takes.onOutsideChange = (state) => this.set(state);
  }

  get active(): boolean {
    return this.status !== 'paused';
  }

  /** Play from a passage, or go on from where the listener was. */
  play(id: string | null = this.current): void {
    const passages = this.options.passages();
    const target = passages.find((passage) => passage.id === id) ?? passages[0];
    if (target) void this.start(target.id);
  }

  pause(): void {
    this.clearGap();
    this.options.takes.pause();
    this.set('paused');
  }

  /** Move without changing whether it plays. */
  step(direction: 1 | -1): void {
    const next = this.neighbour(direction);
    if (next) this.moveTo(next.id);
  }

  moveTo(id: string): void {
    const wasActive = this.active;
    this.release();
    if (wasActive) void this.start(id);
    else {
      this.current = id;
      this.options.onChange();
    }
  }

  canStep(direction: 1 | -1): boolean {
    return this.neighbour(direction) !== undefined;
  }

  /** Audio of a passage arrived, was replaced, or turned out to be impossible. */
  refresh(id: string): void {
    if (this.status === 'waiting' && id === this.current) void this.start(id);
  }

  /** Let go of the current audio; the listener's place is kept. */
  release(): void {
    this.clearGap();
    this.options.takes.stop();
    this.status = 'paused';
  }

  dispose(): void {
    this.release();
    this.options.takes.onEnded = null;
    this.options.takes.onOutsideChange = null;
  }

  private async start(id: string): Promise<void> {
    this.clearGap();
    this.current = id;
    const audio = this.options.audioFor(id);
    if (audio === 'failed') {
      const next = this.neighbour(1);
      if (next) return this.start(next.id);
      return this.set('paused');
    }
    if (audio === 'missing') {
      this.options.takes.stop();
      this.set('waiting');
      this.options.onMissing(id);
      return;
    }
    this.set('playing');
    try {
      await this.options.takes.resume(audio.path);
    } catch (error) {
      if (this.current !== id) return;
      this.set('paused');
      this.options.onError(error);
    }
  }

  private finished(): void {
    const ended = this.options.passages().find((passage) => passage.id === this.current);
    const next = this.neighbour(1);
    if (!next) {
      // The end of the book: the next Play starts it over.
      this.release();
      this.current = this.options.passages()[0]?.id ?? null;
      this.options.onChange();
      return;
    }
    // Move on before the pause, so pausing during it resumes at the next passage.
    this.current = next.id;
    this.options.takes.stop();
    this.options.onChange();
    this.gap = setTimeout(() => void this.start(next.id), PAUSE_MS[ended?.boundaryAfter ?? 'none']);
  }

  private neighbour(direction: 1 | -1): Passage | undefined {
    const passages = this.options.passages();
    const index = passages.findIndex((passage) => passage.id === this.current);
    return index < 0 ? undefined : passages[index + direction];
  }

  private clearGap(): void {
    if (this.gap !== null) clearTimeout(this.gap);
    this.gap = null;
  }

  private set(status: PlayerStatus): void {
    this.status = status;
    this.options.onChange();
  }
}
