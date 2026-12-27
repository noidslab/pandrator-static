/**
 * One open book: what is recorded, what is playing, what is being saved.
 *
 * It outlives the Book screen, so looking around in the library interrupts
 * nothing. Play and Save both record whatever is missing; nobody has to start
 * recording as a separate step.
 */
import { BookPlayer, type PlayerStatus } from '../audio/book-player';
import { captureExport, runExport, type ExportManifest, type ExportRecord } from '../audio/export';
import { TakePlayer } from '../audio/playback';
import {
  activeRecording,
  loadSpeechSettings,
  onTakeSaved,
  recordAgain,
  saveSpeechSettings,
  setReadingPosition,
  startRecording,
  type RecordingEnd,
  type RecordingRequest
} from '../jobs/recorder';
import { createSignatureResolver, getModelIdentity, type ModelIdentity } from '../jobs/manifest';
import {
  getRunSnapshot,
  pauseActiveRun,
  subscribeRun,
  type EngineFact,
  type RunSnapshot
} from '../jobs/run-state';
import {
  chaptersForRevision,
  getRecord,
  kvGet,
  kvSet,
  segmentsForRevision,
  selectionsForProject,
  takesForProject
} from '../storage/db';
import { getFileStore } from '../storage/files';
import { GENERATION_LOCK, isLockHeld } from '../storage/locks';
import { selectTake } from '../storage/selections';
import type {
  ChapterRecord,
  ProjectRecord,
  SegmentRecord,
  SegmentSettings,
  TakeRecord
} from '../storage/types';
import { decodeCover } from '../text/book-metadata';
import { narrationSegments } from '../text/narration-scope';
import { setChapterNarration } from '../text/review';
import { describeTtsProgress } from '../tts/progress-label';
import { DEFAULT_SPEECH_SETTINGS } from '../tts/settings';
import { speedFor } from '../tts/voices';
import { sharedTts, warmUpVoice } from '../tts/shared';
import { downloadBlob } from '../util/download';
import { groupBy } from '../util/group-by';
import { stayAwake } from '../util/stay-awake';

export type GpuWorkers = 1 | 2 | 3 | 4;
export interface SaveOptions {
  format: ExportManifest['format'];
  bitrateKbps: number;
}
export interface SaveRequest extends SaveOptions {
  /** One chapter, or the whole book when null. */
  chapterId: string | null;
}

const OTHER_TAB_POLL_MS = 3_000;

export class BookSession {
  project: ProjectRecord = $state.raw() as ProjectRecord;
  chapters = $state.raw<ChapterRecord[]>([]);
  /** Every passage in reading order, narrated or not. */
  segments = $state.raw<SegmentRecord[]>([]);
  /** The recording to play for each passage, in the chosen voice and speed. */
  takes = $state.raw<ReadonlyMap<string, TakeRecord>>(new Map());
  settings = $state.raw<SegmentSettings>({ ...DEFAULT_SPEECH_SETTINGS });
  gpuWorkers = $state<GpuWorkers>(1);
  loaded = $state(false);

  status = $state<PlayerStatus>('paused');
  current = $state<string | null>(null);
  run = $state.raw<RunSnapshot>(getRunSnapshot());
  savedEngine = $state.raw<EngineFact | null>(null);
  /** Download and loading of the voice, in words; empty when it is ready. */
  voiceLoading = $state('');
  /** Another tab is recording. */
  elsewhere = $state(false);
  saving = $state.raw<{ phase: 'recording' } | { phase: 'encoding'; percent: number } | null>(null);
  /** How files are saved; the last choice is remembered for every book. */
  saveOptions = $state.raw<SaveOptions>({ format: 'm4b', bitrateKbps: 64 });
  /** The book is being converted, and is downloaded by itself once that is done. */
  saveWhenDone = $state(false);
  /** Files saved so far, newest last. Changes when `savesVersion` does. */
  savesVersion = $state(0);
  notice = $state('');

  narrated = $derived(narrationSegments(this.segments, this.chapters));
  missing = $derived(this.narrated.filter(({ id }) => !this.takes.has(id)));
  /** This tab is recording this book. */
  recording = $derived(this.run.running && this.run.projectId === this.project.id);
  /** Passages the current or last run could not speak; playback skips them. */
  failed = $state.raw<ReadonlySet<string>>(new Set());
  /** Saved passages the listener asked to have spoken again. */
  wantedAgain = $state.raw<ReadonlySet<string>>(new Set());

  private readonly player: BookPlayer;
  private model: ModelIdentity | null = null;
  /** Every usable recording, including those of other voices. */
  private saved: TakeRecord[] = [];
  private selected = new Map<string, string>();
  private readonly waiters = new Set<() => void>();
  private readonly cleanup: (() => void)[] = [];
  /** Recordings are read from storage one after another, in the order they arrive. */
  private arrivals: Promise<void> = Promise.resolve();
  private changingVoice = false;
  /** The listener paused recording, which a waiting save must respect. */
  private paused = false;
  private left = false;
  private saveControl: AbortController | null = null;
  private savePlace: string | null = null;

  constructor(project: ProjectRecord) {
    this.project = project;
    this.player = new BookPlayer({
      takes: new TakePlayer(),
      passages: () => this.narrated,
      audioFor: (id) => {
        const take = this.takes.get(id);
        if (take) return { path: take.opfsPath };
        return this.failed.has(id) ? 'failed' : 'missing';
      },
      onChange: () => this.playerChanged(),
      onMissing: () => void this.reachedUnconverted(),
      onError: (error) => (this.notice = `Playback failed: ${messageOf(error)}`)
    });
  }

  async load(): Promise<void> {
    const { id, activeRevisionId } = this.project;
    this.model = await getModelIdentity();
    this.settings = await loadSpeechSettings(id);
    const workers = await kvGet<number>(`settings:gpuWorkers:${id}`);
    if (workers === 2 || workers === 3 || workers === 4) this.gpuWorkers = workers;
    this.saveOptions = { ...this.saveOptions, ...(await kvGet<SaveOptions>('settings:save')) };
    this.savedEngine = (await kvGet<EngineFact>(`settings:lastEngine:${id}`)) ?? null;
    this.chapters = await chaptersForRevision(id, activeRevisionId);
    this.segments = (await segmentsForRevision(id, activeRevisionId)).sort(
      (a, b) => a.ordinal - b.ordinal
    );
    // Listen before reading: a passage saved in between must not be missed.
    this.cleanup.push(
      onTakeSaved((segmentId, takeId) => {
        this.arrivals = this.arrivals
          .then(() => this.takeSaved(segmentId, takeId))
          .catch((error: unknown) => void (this.notice = messageOf(error)));
      }),
      subscribeRun((run) => this.runChanged(run))
    );
    this.runChanged(getRunSnapshot());
    await this.readTakes();
    const place = await kvGet<string>(`settings:listen:${id}`);
    this.player.current = this.narrated.some((passage) => passage.id === place)
      ? (place ?? null)
      : (this.narrated[0]?.id ?? null);
    this.current = this.player.current;
    sharedTts.onLoading = (progress) => {
      this.voiceLoading = progress ? describeTtsProgress(progress) : '';
    };
    this.elsewhere = !activeRecording() && (await isLockHeld(GENERATION_LOCK));
    const poll = setInterval(() => void this.watchOtherTab(), OTHER_TAB_POLL_MS);
    this.cleanup.push(() => clearInterval(poll));
    const run = activeRecording();
    if (run && this.recording) void this.follow(run);
    this.loaded = true;
    if (this.missing.length > 0 && !this.elsewhere) warmUpVoice(this.settings);
  }

  /** Stop everything this book is doing, so that it can be closed or removed. */
  async leave(): Promise<void> {
    this.left = true;
    this.player.dispose();
    this.saveControl?.abort();
    this.changed();
    if (this.recording) pauseActiveRun();
    await activeRecording();
    while (this.saving) await new Promise<void>((resolve) => this.waiters.add(resolve));
    for (const undo of this.cleanup) undo();
    this.cleanup.length = 0;
  }

  /** Go on with a recording that a page reload cut off. */
  resume(passages: readonly string[]): void {
    const wanted = new Set(passages);
    const only = new Set(this.missing.map(({ id }) => id).filter((id) => wanted.has(id)));
    if (only.size === 0 || this.elsewhere) return;
    this.saveWhenDone = true;
    this.record({ only });
  }

  // --- Listening -----------------------------------------------------------

  toggle(): void {
    if (this.player.active) this.player.pause();
    else this.play();
  }

  /** Play from a passage, or from where the listener was. This never starts converting. */
  play(id?: string): void {
    this.notice = '';
    this.player.play(id ?? this.current);
  }

  playChapter(chapterId: string): void {
    const first = this.firstOf(chapterId);
    if (first) this.play(first);
  }

  /** There is audio at this passage, or it is on its way. */
  canPlay(id: string | null | undefined): boolean {
    if (!id) return false;
    return this.recording || this.elsewhere || this.takes.has(id) || this.failed.has(id);
  }

  canPlayChapter(chapterId: string): boolean {
    return this.canPlay(this.firstOf(chapterId));
  }

  private firstOf(chapterId: string): string | undefined {
    return this.narrated.find((passage) => passage.chapterId === chapterId)?.id;
  }

  /** Playback waits for audio that is being made, and stops where none will come. */
  private async reachedUnconverted(): Promise<void> {
    await this.arrivals; // The last audio of a finished run may still be on its way.
    if (this.player.status !== 'waiting' || activeRecording() || this.elsewhere) return;
    this.player.pause();
    this.notice = 'The book is converted up to here. Continue converting to hear more.';
  }

  step(direction: 1 | -1): void {
    this.player.step(direction);
  }

  canStep(direction: 1 | -1): boolean {
    void [this.current, this.narrated]; // What the answer depends on.
    return this.player.canStep(direction);
  }

  private playerChanged(): void {
    this.status = this.player.status;
    if (this.current !== this.player.current) {
      this.current = this.player.current;
      if (this.current) void kvSet(`settings:listen:${this.project.id}`, this.current);
    }
    this.updatePlace();
  }

  /** Recording goes on from the listener's place, or else from what is being saved. */
  private updatePlace(): void {
    setReadingPosition(this.player.active ? this.current : (this.savePlace ?? this.current));
  }

  // --- Recording, called "converting" in the interface ----------------------

  /** Make the audio that is missing, from the listener's place on, then download the book. */
  convert(): void {
    this.notice = '';
    this.saveWhenDone = true;
    this.record();
  }

  pauseRecording(): void {
    pauseActiveRun();
  }

  private runChanged(run: RunSnapshot): void {
    this.run = run;
    if (run.projectId === this.project.id) {
      this.failed = new Set(run.failures.map((failure) => failure.segmentId));
      if (this.current && this.failed.has(this.current)) this.player.refresh(this.current);
    }
  }

  /** Speak one saved passage again. Every engine but Kokoro gives a new reading each time. */
  recordPassageAgain(id: string): void {
    this.notice = '';
    this.wantedAgain = new Set(this.wantedAgain).add(id);
    if (this.recording) recordAgain(id);
    else this.record({ only: new Set([id]), again: [id] });
  }

  private record(request: Pick<RecordingRequest, 'only' | 'again'> = {}): void {
    if (activeRecording() || this.changingVoice || this.left) return;
    this.elsewhere = false;
    this.updatePlace();
    const run = startRecording({
      projectId: this.project.id,
      settings: this.settings,
      gpuWorkers: this.gpuWorkers,
      ...request
    });
    void this.follow(run);
  }

  private async follow(run: Promise<RecordingEnd>): Promise<void> {
    const end = await run;
    this.paused = end.kind === 'paused' && !this.changingVoice;
    await this.arrivals;
    if (end.kind === 'elsewhere') this.elsewhere = true;
    if (end.kind === 'error') this.notice = `Converting stopped: ${end.message}`;
    if (end.kind === 'incomplete') {
      this.notice = `${end.failed} ${end.failed === 1 ? 'passage' : 'passages'} could not be converted. Continue converting to try again.`;
    }
    if (!this.changingVoice && end.kind === 'complete') {
      const again = [...this.wantedAgain];
      // More was asked for while this run was finishing.
      if (again.length > 0) this.record({ only: new Set(again), again });
      else if (this.saveWhenDone) void this.saveConverted();
    } else {
      this.wantedAgain = new Set();
      if (!this.changingVoice) this.saveWhenDone = false;
    }
    if (this.status === 'waiting' && !this.changingVoice && !activeRecording()) this.player.pause();
    this.changed();
  }

  private async takeSaved(segmentId: string, takeId: string): Promise<void> {
    const take = await getRecord('takes', takeId);
    if (!take || take.projectId !== this.project.id) return;
    this.saved.push(take);
    this.selected.set(segmentId, takeId);
    if (this.wantedAgain.has(segmentId))
      this.wantedAgain = new Set([...this.wantedAgain].filter((id) => id !== segmentId));
    const segment = this.segments.find(({ id }) => id === segmentId);
    // The voice may have been changed while this passage was spoken.
    if (segment && this.signatures()(segment) === take.requestSignature) {
      this.takes = new Map(this.takes).set(segmentId, take);
      this.player.refresh(segmentId);
    }
    this.changed();
  }

  private async readTakes(): Promise<void> {
    const takes = await takesForProject(this.project.id);
    this.saved = takes
      .filter((take) => take.state === 'ready')
      .sort((a, b) => a.createdAt - b.createdAt);
    const selections = await selectionsForProject(this.project.id);
    this.selected = new Map(selections.map((entry) => [entry.segmentId, entry.takeId]));
    this.pickTakes();
  }

  /** Match recordings to the chosen voice and speed. */
  private pickTakes(): void {
    const signatureFor = this.signatures();
    const bySegment = groupBy(this.saved, (take) => take.segmentId);
    const takes = new Map<string, TakeRecord>();
    for (const segment of this.segments) {
      const candidates = bySegment.get(segment.id);
      if (!candidates) continue;
      const signature = signatureFor(segment);
      const matching = candidates.filter((take) => take.requestSignature === signature);
      const chosen = this.selected.get(segment.id);
      const take = matching.find(({ id }) => id === chosen) ?? matching.at(-1);
      if (take) takes.set(segment.id, take);
    }
    this.takes = takes;
  }

  private resolver: { settings: SegmentSettings; of: (segment: SegmentRecord) => string } | null =
    null;
  private signatures(): (segment: SegmentRecord) => string {
    if (this.resolver?.settings !== this.settings) {
      const { settings } = this;
      this.resolver = { settings, of: createSignatureResolver(settings, this.model!) };
    }
    return this.resolver.of;
  }

  private async watchOtherTab(): Promise<void> {
    if (!this.elsewhere || activeRecording()) return;
    const busy = await isLockHeld(GENERATION_LOCK);
    await this.readTakes();
    this.elsewhere = busy;
    if (this.current) this.player.refresh(this.current);
  }

  // --- Settings ------------------------------------------------------------

  /**
   * A new voice or speed takes effect at once. Converting goes on with it, and so
   * does playback if there is, or will be, audio in the new voice.
   */
  async changeSettings(patch: Partial<SegmentSettings>): Promise<void> {
    const wasPlaying = this.player.active;
    const wasRecording = this.recording;
    const settings = { ...this.settings, ...patch };
    this.settings = { ...settings, speed: speedFor(settings.voice, settings.speed) };
    this.notice = '';
    this.player.release();
    this.status = 'paused';
    await saveSpeechSettings(this.project.id, this.settings);
    // Also a run that has just finished must be over before the next can start.
    if (activeRecording()) {
      this.changingVoice = true;
      pauseActiveRun();
      await activeRecording();
      this.changingVoice = false;
    }
    this.pickTakes();
    if (this.missing.length > 0 && wasRecording) this.record();
    else {
      this.saveWhenDone = false; // Nothing is being converted any more.
      if (this.missing.length === 0) this.changed();
      else warmUpVoice(this.settings);
    }
    if (wasPlaying && this.canPlay(this.current)) this.play();
  }

  async changeGpuWorkers(workers: GpuWorkers): Promise<void> {
    this.gpuWorkers = workers;
    await kvSet(`settings:gpuWorkers:${this.project.id}`, workers);
  }

  async narrateChapter(chapterId: string, include: boolean): Promise<void> {
    await setChapterNarration(this.project.id, chapterId, include);
    this.chapters = await chaptersForRevision(this.project.id, this.project.activeRevisionId);
    if (this.narrated.some(({ id }) => id === this.current)) return;
    const next = this.narrated.find(({ ordinal }) => ordinal >= this.placeOrdinal());
    const target = (next ?? this.narrated[0])?.id;
    if (target) this.player.moveTo(target);
    else this.player.pause();
  }

  private placeOrdinal(): number {
    return this.segments.find(({ id }) => id === this.current)?.ordinal ?? 0;
  }

  async refreshProject(): Promise<void> {
    this.project = (await getRecord('projects', this.project.id)) ?? this.project;
  }

  // --- Saving --------------------------------------------------------------

  setSaveOptions(patch: Partial<SaveOptions>): void {
    this.saveOptions = { ...this.saveOptions, ...patch };
    void kvSet('settings:save', this.saveOptions);
  }

  /** Converting has finished: download the book, unless part of it is still without audio. */
  private async saveConverted(): Promise<void> {
    // A chapter may still be on its way to its own file.
    while (this.saving) await new Promise<void>((resolve) => this.waiters.add(resolve));
    const wanted = this.saveWhenDone && !this.left && this.missing.length === 0;
    this.saveWhenDone = false;
    if (wanted) await this.save({ ...this.saveOptions, chapterId: null });
  }

  async save(request: SaveRequest): Promise<void> {
    if (this.saving) return;
    const { chapterId, format, bitrateKbps } = request;
    if (chapterId === null) this.saveWhenDone = false; // This is that download.
    const passages = this.narrated.filter(
      (passage) => chapterId === null || passage.chapterId === chapterId
    );
    if (passages.length === 0) {
      this.notice = 'Nothing to save: no chapter is set to be narrated.';
      return;
    }
    this.notice = '';
    const control = (this.saveControl = new AbortController());
    this.saving = { phase: 'recording' };
    this.savePlace = passages.find(({ id }) => !this.takes.has(id))?.id ?? null;
    this.updatePlace();
    try {
      if (!(await this.recordAll(passages, control.signal))) {
        if (!control.signal.aborted)
          this.notice ||= 'Not saved yet, because converting stopped. Press Save to go on.';
        return;
      }
      await this.selectCurrent();
      this.saving = { phase: 'encoding', percent: 0 };
      await this.refreshProject(); // Title, author and cover may have been edited meanwhile.
      const chapter = this.chapters.find(({ id }) => id === chapterId);
      const { manifest, issues } = await captureExport(this.project.id, {
        format,
        bitrateKbps,
        scope: chapter
          ? { kind: 'chapter', chapterId: chapter.id, title: chapter.title }
          : { kind: 'book' }
      });
      if (!manifest) {
        this.notice = `Could not save: ${issues[0]?.detail ?? 'the book has no audio.'}`;
        return;
      }
      const result = await stayAwake(() =>
        runExport(manifest, {
          signal: control.signal,
          cover: decodeCover(this.project.coverDataUrl) ?? undefined,
          onProgress: ({ framesDone, totalFrames }) => {
            const percent = Math.floor((100 * framesDone) / totalFrames);
            if (this.saving?.phase !== 'encoding' || this.saving.percent !== percent)
              this.saving = { phase: 'encoding', percent };
          }
        })
      );
      if (result.ok) {
        await downloadExport(result.record, manifest);
        this.notice = 'Saved. Look in your downloads.';
      } else if (result.error !== 'canceled') this.notice = `Could not save: ${result.error}`;
    } catch (error) {
      this.notice = `Could not save: ${messageOf(error)}`;
    } finally {
      this.saving = null;
      this.savePlace = null;
      this.saveControl = null;
      this.savesVersion += 1;
      this.changed();
    }
  }

  /** Files are made from the selected recordings: select those of the chosen voice. */
  async selectCurrent(): Promise<void> {
    for (const [segmentId, take] of this.takes) {
      if (this.selected.get(segmentId) === take.id) continue;
      await selectTake({ projectId: this.project.id, segmentId, takeId: take.id });
      this.selected.set(segmentId, take.id);
    }
  }

  cancelSave(): void {
    const recordingForSave = this.saving?.phase === 'recording' && !this.player.active;
    this.saveControl?.abort();
    this.changed();
    if (recordingForSave && this.recording) pauseActiveRun();
  }

  /** Record until these passages all have audio. False when that stopped early. */
  private async recordAll(passages: SegmentRecord[], signal: AbortSignal): Promise<boolean> {
    let started = false;
    this.paused = false;
    while (passages.some(({ id }) => !this.takes.has(id))) {
      if (signal.aborted) return false;
      if (!activeRecording() && !this.changingVoice) {
        if (started || this.paused) return false;
        started = true;
        this.record({ only: new Set(passages.map(({ id }) => id)) });
      }
      await new Promise<void>((resolve) => this.waiters.add(resolve));
    }
    return !signal.aborted;
  }

  /** Something a save may be waiting for has happened. */
  private changed(): void {
    for (const resolve of this.waiters) resolve();
    this.waiters.clear();
  }
}

export async function downloadExport(
  record: ExportRecord,
  manifest: ExportManifest = record.manifest
): Promise<void> {
  const { projectTitle, scope, format } = manifest;
  const name = scope.kind === 'chapter' ? `${projectTitle} - ${scope.title}` : projectTitle;
  downloadBlob(await getFileStore().readBlob(record.filePath), `${name}.${format}`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
