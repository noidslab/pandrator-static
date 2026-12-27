/**
 * Starts and stops recording for the whole app. A run belongs to the tab, not
 * to a screen: leaving the book keeps it going.
 */
import { kvGet, kvSet } from '../storage/db';
import type { SegmentSettings } from '../storage/types';
import { DEFAULT_SPEECH_SETTINGS } from '../tts/settings';
import { stayAwake } from '../util/stay-awake';
import { runGeneration, type GenerationOptions } from './engine';
import { buildManifest } from './manifest';
import { beginRun, endRun, handleEngineEvent } from './run-state';

export interface RecordingRequest {
  projectId: string;
  settings: SegmentSettings;
  gpuWorkers: GenerationOptions['gpuWorkers'];
  /** Record only these passages; everything that is narrated when left out. */
  only?: ReadonlySet<string>;
  /** Record these again even though they are saved. */
  again?: string[];
}

/** `elsewhere`: another tab is recording. */
export type RecordingEnd =
  | { kind: 'complete' | 'paused' | 'elsewhere' }
  | { kind: 'incomplete'; failed: number }
  | { kind: 'error'; message: string };

let current: Promise<RecordingEnd> | null = null;
let position: string | null = null;
let again: string[] = [];
const takeListeners = new Set<(segmentId: string, takeId: string) => void>();

/** The run in progress in this tab, if any. It never rejects. */
export function activeRecording(): Promise<RecordingEnd> | null {
  return current;
}

/** Passages from here on are recorded first, also in a run that is under way. */
export function setReadingPosition(segmentId: string | null): void {
  position = segmentId;
}

/** Ask the run in progress to speak one saved passage again, next. */
export function recordAgain(segmentId: string): void {
  again.push(segmentId);
}

export function onTakeSaved(listener: (segmentId: string, takeId: string) => void): () => void {
  takeListeners.add(listener);
  return () => takeListeners.delete(listener);
}

/** Start a run. Only call this when `activeRecording()` is null. */
export function startRecording(request: RecordingRequest): Promise<RecordingEnd> {
  const run = record(request)
    .catch((error: unknown): RecordingEnd => ({ kind: 'error', message: String(error) }))
    .finally(() => {
      endRun();
      current = null;
    });
  current = run;
  return run;
}

async function record(request: RecordingRequest): Promise<RecordingEnd> {
  again = [...(request.again ?? [])];
  const controller = beginRun(request.projectId);
  const manifest = await buildManifest(request.projectId, request.settings);
  const { only } = request;
  const segmentIds = (manifest?.segmentIds ?? []).filter((id) => !only || only.has(id));
  if (!manifest || segmentIds.length === 0) return { kind: 'complete' };
  const outcome = await stayAwake(() =>
    runGeneration({
      manifest: { ...manifest, segmentIds },
      gpuWorkers: request.gpuWorkers,
      selectPublished: true,
      signal: controller.signal,
      abortState: 'paused',
      readFrom: () => position,
      again,
      onEvent: (event) => {
        handleEngineEvent(event);
        if (event.type === 'segment-done') {
          for (const listener of takeListeners) listener(event.segmentId, event.takeId);
        }
      }
    })
  );
  if (!outcome.ok) {
    return outcome.reason === 'error'
      ? { kind: 'error', message: outcome.message ?? 'unknown error' }
      : { kind: 'elsewhere' };
  }
  if (outcome.canceled) return { kind: 'paused' };
  return outcome.failed > 0 ? { kind: 'incomplete', failed: outcome.failed } : { kind: 'complete' };
}

/** A book's own voice settings, or else the ones used last in any book. */
export async function loadSpeechSettings(projectId: string | null): Promise<SegmentSettings> {
  const saved = projectId
    ? await kvGet<SegmentSettings>(`settings:generation:${projectId}`)
    : undefined;
  return {
    ...DEFAULT_SPEECH_SETTINGS,
    ...(saved ?? (await kvGet<SegmentSettings>('settings:lastSpeech')))
  };
}

export async function saveSpeechSettings(
  projectId: string,
  settings: SegmentSettings
): Promise<void> {
  await kvSet(`settings:generation:${projectId}`, { ...settings });
  await kvSet('settings:lastSpeech', { ...settings });
}
