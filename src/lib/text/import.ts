/**
 * Main-thread client for text.worker.ts (M02.6, M05.1).
 *
 * All extraction runs in the worker; this module only marshals messages.
 * Responses carry requestId/projectId/runToken so later milestones can drop
 * stale results after project switches (M06.10).
 */
import { noteRuntimeUse } from '../offline';
import type {
  ExtractOptions,
  ExtractProgress,
  ExtractionResult,
  SegmentOptions,
  SegmentResult,
  TextWorkerResponse
} from './protocol';

export interface ExtractTask {
  projectId: string;
  runToken: string;
  fileName: string;
  buffer: ArrayBuffer;
  options?: Partial<ExtractOptions>;
  onProgress?: (progress: ExtractProgress) => void;
}

export interface SegmentTask {
  projectId: string;
  runToken: string;
  text: string;
  options: SegmentOptions;
}

export type ExtractOutcome =
  | { kind: 'result'; projectId: string; runToken: string; result: ExtractionResult; ms: number }
  | { kind: 'error'; projectId: string; runToken: string; errorType: string; error: string };

export type SegmentOutcome =
  | { kind: 'result'; projectId: string; runToken: string; result: SegmentResult; ms: number }
  | { kind: 'error'; projectId: string; runToken: string; errorType: string; error: string };

type EngineOutcome = ExtractOutcome | SegmentOutcome;

interface PendingEntry {
  projectId: string;
  runToken: string;
  resolve: (outcome: EngineOutcome) => void;
  onProgress?: (progress: ExtractProgress) => void;
}

export const DEFAULT_EXTRACT_OPTIONS: ExtractOptions = {
  removeFootnotes: false,
  filterCitations: true
};

export class TextEngine {
  private worker: Worker | null = null;
  private readonly pending = new Map<string, PendingEntry>();

  extract(task: ExtractTask): Promise<ExtractOutcome> {
    const requestId = crypto.randomUUID();
    const options: ExtractOptions = { ...DEFAULT_EXTRACT_OPTIONS, ...task.options };
    return new Promise<ExtractOutcome>((resolve) => {
      this.pending.set(requestId, {
        projectId: task.projectId,
        runToken: task.runToken,
        resolve: (outcome) => resolve(outcome as ExtractOutcome),
        onProgress: task.onProgress
      });
      const worker = this.ensureWorker();
      worker.postMessage({
        type: 'extract',
        requestId,
        projectId: task.projectId,
        runToken: task.runToken,
        fileName: task.fileName,
        buffer: task.buffer,
        options
      });
    });
  }

  segment(task: SegmentTask): Promise<SegmentOutcome> {
    const requestId = crypto.randomUUID();
    return new Promise<SegmentOutcome>((resolve) => {
      this.pending.set(requestId, {
        projectId: task.projectId,
        runToken: task.runToken,
        resolve: (outcome) => resolve(outcome as SegmentOutcome)
      });
      const worker = this.ensureWorker();
      worker.postMessage({
        type: 'segment',
        requestId,
        projectId: task.projectId,
        runToken: task.runToken,
        text: task.text,
        options: task.options
      });
    });
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    for (const entry of this.pending.values()) {
      entry.resolve({
        kind: 'error',
        projectId: entry.projectId,
        runToken: entry.runToken,
        errorType: 'EngineDisposed',
        error: 'Text engine was shut down.'
      });
    }
    this.pending.clear();
  }

  private ensureWorker(): Worker {
    if (this.worker) {
      return this.worker;
    }
    const worker = new Worker(new URL('../../workers/text.worker.ts', import.meta.url), {
      type: 'module',
      name: 'pandrator-text'
    });
    worker.addEventListener('message', (event: MessageEvent<TextWorkerResponse>) => {
      this.handleMessage(event.data);
    });
    worker.addEventListener('error', (event) => {
      this.failAll(`Worker error: ${event.message}`);
    });
    this.worker = worker;
    return worker;
  }

  private handleMessage(message: TextWorkerResponse): void {
    const entry = this.pending.get(message.requestId);
    if (!entry) {
      return;
    }
    if (message.type === 'boot-status') {
      entry.onProgress?.({
        stage: message.stage,
        detail: message.detail,
        loaded: message.loaded,
        total: message.total
      });
      return;
    }
    this.pending.delete(message.requestId);
    if (message.type === 'extract-result') {
      // A successful extraction proves the portable-Python and Pyodide
      // runtime files loaded; adopt them into the offline asset cache (M09.8).
      void noteRuntimeUse();
      entry.resolve({
        kind: 'result',
        projectId: message.projectId,
        runToken: message.runToken,
        result: message.result,
        ms: message.ms
      });
    } else if (message.type === 'segment-result') {
      entry.resolve({
        kind: 'result',
        projectId: message.projectId,
        runToken: message.runToken,
        result: message.result,
        ms: message.ms
      });
    } else {
      entry.resolve({
        kind: 'error',
        projectId: message.projectId,
        runToken: message.runToken,
        errorType: message.errorType,
        error: message.error
      });
    }
  }

  private failAll(reason: string): void {
    for (const entry of this.pending.values()) {
      entry.resolve({
        kind: 'error',
        projectId: entry.projectId,
        runToken: entry.runToken,
        errorType: 'WorkerError',
        error: reason
      });
    }
    this.pending.clear();
    this.worker = null;
  }
}
