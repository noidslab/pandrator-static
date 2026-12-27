/**
 * Module-level generation run state (M06.6 UI half).
 *
 * The engine persists everything durable to IndexedDB/OPFS; this module only
 * mirrors live session state so navigation between steps (component
 * unmount/remount) does not lose the pause control or the live progress
 * feed. A page reload drops this state by design — the job row and
 * reconcile-on-startup take over.
 */
import { kvSet } from '../storage/db';
import type { GenerationEvent, GenerationProgress } from './engine';

/** Actual execution facts of the most recently committed take (M12). */
export interface EngineFact {
  backend: 'webgpu' | 'wasm';
  precision: string;
  voice: string;
  note?: string;
}

export interface RunSnapshot {
  running: boolean;
  projectId: string | null;
  progress: GenerationProgress | null;
  currentSegment: { id: string; index: number; total: number } | null;
  failures: { segmentId: string; message: string }[];
  finished: { completed: number; failed: number; canceled: boolean } | null;
  lastEngine: EngineFact | null;
}

function emptySnapshot(): RunSnapshot {
  return {
    running: false,
    projectId: null,
    progress: null,
    currentSegment: null,
    failures: [],
    finished: null,
    lastEngine: null
  };
}

let snapshot: RunSnapshot = emptySnapshot();
let controller: AbortController | null = null;
const listeners = new Set<(state: RunSnapshot) => void>();

export function getRunSnapshot(): RunSnapshot {
  return snapshot;
}

export function subscribeRun(listener: (state: RunSnapshot) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(patch: Partial<RunSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener(snapshot);
}

export function beginRun(projectId: string): AbortController {
  controller = new AbortController();
  publish({
    running: true,
    projectId,
    progress: null,
    currentSegment: null,
    failures: [],
    finished: null
  });
  return controller;
}

/** UI pause: aborts between segments; completed takes are kept. */
export function pauseActiveRun(): void {
  controller?.abort();
}

export function endRun(): void {
  controller = null;
  publish({ running: false, currentSegment: null });
}

export function handleEngineEvent(event: GenerationEvent): void {
  switch (event.type) {
    case 'progress':
      publish({ progress: event.progress });
      break;
    case 'segment-started':
      publish({
        currentSegment: { id: event.segmentId, index: event.index, total: event.total }
      });
      break;
    case 'segment-failed':
      publish({
        failures: [
          ...snapshot.failures,
          { segmentId: event.segmentId, message: `${event.errorType}: ${event.message}` }
        ]
      });
      break;
    case 'finished':
      publish({
        running: false,
        currentSegment: null,
        finished: {
          completed: event.completed,
          failed: event.failed,
          canceled: event.canceled
        }
      });
      break;
    case 'state':
      break;
    case 'segment-done':
      // Persist as a plain copy before publish() wraps it in a $state proxy
      // (structured clone of a proxy would throw in kvSet).
      if (snapshot.projectId !== null) {
        void kvSet(`settings:lastEngine:${snapshot.projectId}`, { ...event.engine });
      }
      publish({ lastEngine: event.engine });
      break;
  }
}
