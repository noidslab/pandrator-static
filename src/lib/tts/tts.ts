/**
 * Main-thread client for the TTS worker (M03.1). The worker is created
 * lazily on the first synthesis request; the engine is imported inside the
 * worker only when that request arrives. A worker only ever loads one engine:
 * changing to a voice of the other one starts a new worker, which returns all
 * GPU and WASM memory of the first.
 */
import { getAssetEpoch, noteModelUse } from '../offline';
import { engineForVoice, type SpeechEngine } from './voices';
import type { SynthResult, TtsDevicePreference, TtsProgress, TtsWorkerResponse } from './protocol';

export interface SynthesizeInput {
  projectId: string;
  runToken: string;
  text: string;
  voice: string;
  /** Defaults to 1 for older callers. */
  speed?: number;
  preferDevice: TtsDevicePreference;
  requireWebGpu?: boolean;
  onProgress?: (progress: TtsProgress) => void;
}

export type SynthesizeOutcome =
  { kind: 'result'; result: SynthResult } | { kind: 'error'; errorType: string; error: string };

/** Passages per GPU pass. Supertonic gains about 2x from it; more adds little. */
export const GPU_BATCH = 4;

interface Pending {
  input: SynthesizeInput;
  runToken: string;
  onProgress?: (progress: TtsProgress) => void;
  resolve: (outcome: SynthesizeOutcome) => void;
  restarted?: boolean;
  device?: TtsDevicePreference;
  backendNote?: string;
}

/** Owner of the request that loads a model before anyone needs it. */
export const WARM_UP_RUN = 'warm-up';
/** How long a passage being spoken may finish after its run was stopped. */
const FINISH_MS = 2_500;

/** The subset of Worker the client uses — injectable for protocol tests. */
export interface TtsWorkerLike {
  addEventListener<K extends 'message' | 'error' | 'messageerror'>(
    type: K,
    listener: (event: WorkerEventMap[K]) => void
  ): void;
  postMessage(message: unknown): void;
  terminate(): void;
}

export class TtsEngine {
  private worker: TtsWorkerLike | null = null;
  private readonly pending = new Map<string, Pending>();
  private sequence = 0;
  /** Requests the worker is speaking now: one, or one batch of the same run. */
  private activeIds: string[] = [];
  /** Batches wait for proof that the GPU works, which also keeps first audio fast. */
  private spokeOnGpu = false;
  private assetEpoch = getAssetEpoch();
  private webgpuFailure: string | null = null;
  private speechEngine: SpeechEngine | null = null;
  private finishTimer: ReturnType<typeof setTimeout> | null = null;
  /** Download and loading progress of the model, whoever asked for it; null when it is ready. */
  onLoading: ((progress: TtsProgress | null) => void) | null = null;
  private readonly workerFactory: () => TtsWorkerLike;

  constructor(workerFactory?: () => TtsWorkerLike) {
    this.workerFactory =
      workerFactory ??
      (() =>
        new Worker(new URL('../../workers/tts.worker.ts', import.meta.url), {
          type: 'module',
          name: 'pandrator-tts'
        }));
  }

  synthesize(input: SynthesizeInput): Promise<SynthesizeOutcome> {
    const requestId = `tts-${++this.sequence}-${crypto.randomUUID()}`;
    return new Promise<SynthesizeOutcome>((resolve) => {
      this.pending.set(requestId, {
        input: { ...input },
        runToken: input.runToken,
        onProgress: input.onProgress,
        resolve
      });
      this.dispatchNext();
    });
  }

  /** Termination interrupts inference too; queued requests never reach the worker. */
  cancelPending(): string[] {
    const ids = [...this.pending.keys()];
    if (ids.length > 0) {
      this.failAll('AbortError', 'synthesis cancelled');
    }
    return ids;
  }

  /** Load the model of a voice, unless it is loaded, loading, or the engine is busy. */
  warmUp(input: Pick<SynthesizeInput, 'voice' | 'preferDevice'>): void {
    if (this.worker && this.speechEngine === engineForVoice(input.voice)) return;
    if ([...this.pending.values()].some((entry) => entry.runToken !== WARM_UP_RUN)) return;
    this.cancelRun(WARM_UP_RUN); // It may be loading the other engine.
    // A real, very short passage also prepares the GPU programs.
    void this.synthesize({
      ...input,
      projectId: WARM_UP_RUN,
      runToken: WARM_UP_RUN,
      text: 'Ready.'
    });
  }

  /**
   * Cancel one owner's requests; unrelated queued work and idle warm models
   * survive. `keepModel` lets the passage being spoken finish unheard for a
   * moment instead of stopping the worker, so the next request starts at once.
   */
  cancelRun(runToken: string, { keepModel = false } = {}): string[] {
    const cancelled = [...this.pending.entries()].filter(
      ([, entry]) => entry.runToken === runToken
    );
    const interrupt = cancelled.some(([id]) => this.activeIds.includes(id));
    if (interrupt && keepModel && this.spokeOnGpu) {
      this.finishTimer ??= setTimeout(() => {
        this.restartWorker();
        this.activeIds = [];
        this.dispatchNext();
      }, FINISH_MS);
    } else if (interrupt) {
      this.restartWorker();
      this.activeIds = [];
    }
    for (const [id, entry] of cancelled) {
      this.pending.delete(id);
      entry.resolve({ kind: 'error', errorType: 'AbortError', error: 'synthesis cancelled' });
    }
    if (interrupt) this.dispatchNext();
    return cancelled.map(([id]) => id);
  }

  dispose(): void {
    this.webgpuFailure = null;
    this.failAll('AbortError', 'engine disposed');
  }

  private failAll(errorType: string, error: string): void {
    this.restartWorker();
    const entries = [...this.pending.values()];
    this.pending.clear();
    this.activeIds = [];
    for (const entry of entries) {
      entry.resolve({ kind: 'error', errorType, error });
    }
  }

  private ensureWorker(): TtsWorkerLike {
    if (!this.worker) {
      const worker = this.workerFactory();
      this.worker = worker;
      // A terminated worker may still have queued events. Never let those
      // settle a retried request with the same id in its replacement.
      worker.addEventListener('message', (event) => {
        if (this.worker === worker) this.handleMessage(event.data as TtsWorkerResponse);
      });
      worker.addEventListener('error', (event) => {
        event.preventDefault();
        if (this.worker === worker) {
          this.handleCrash(event.message || 'Speech worker crashed');
        }
      });
      worker.addEventListener('messageerror', () => {
        if (this.worker === worker) this.handleCrash('Speech worker response could not be decoded');
      });
    }
    return this.worker;
  }

  private dispatchNext(): void {
    if (this.activeIds.length > 0) return;
    const next = this.pending.entries().next();
    if (next.done) return;
    if (this.assetEpoch !== getAssetEpoch()) {
      this.restartWorker();
      this.webgpuFailure = null;
      this.assetEpoch = getAssetEpoch();
    }
    const [requestId, entry] = next.value;
    this.activeIds = [requestId];
    const speechEngine = engineForVoice(entry.input.voice);
    if (this.speechEngine !== speechEngine) {
      if (this.speechEngine) {
        this.restartWorker();
        this.webgpuFailure = null; // A GPU problem with one model says little about the other.
      }
      this.speechEngine = speechEngine;
    }
    if (entry.input.requireWebGpu && this.webgpuFailure) {
      this.finish(requestId, {
        kind: 'error',
        errorType: 'WebGpuRequired',
        error: this.webgpuFailure
      });
      return;
    }
    const device = this.webgpuFailure ? 'wasm' : entry.input.preferDevice;
    if (speechEngine === 'supertonic' && device === 'webgpu' && this.spokeOnGpu) {
      this.activeIds = this.batchWith(entry.input);
    }
    for (const id of this.activeIds) {
      const active = this.pending.get(id)!;
      active.device = device;
      active.backendNote =
        active.input.preferDevice === 'webgpu' ? (this.webgpuFailure ?? undefined) : undefined;
    }
    try {
      const more = this.activeIds
        .slice(1)
        .map((id) => ({ requestId: id, text: this.pending.get(id)!.input.text }));
      this.postSynthesize(this.ensureWorker(), requestId, entry.input, device, more);
    } catch (error) {
      // Construction/postMessage failures must settle promises as well.
      this.failAll('WorkerError', error instanceof Error ? error.message : String(error));
    }
  }

  /** Waiting requests that can share one GPU pass with the first one. */
  private batchWith(first: SynthesizeInput): string[] {
    const same = (input: SynthesizeInput): boolean =>
      input.runToken === first.runToken &&
      input.projectId === first.projectId &&
      input.voice === first.voice &&
      input.speed === first.speed &&
      input.preferDevice === first.preferDevice &&
      input.requireWebGpu === first.requireWebGpu;
    return [...this.pending]
      .filter(([, entry]) => same(entry.input))
      .slice(0, GPU_BATCH)
      .map(([id]) => id);
  }

  private finish(requestId: string, outcome: SynthesizeOutcome): void {
    const entry = this.pending.get(requestId);
    this.pending.delete(requestId);
    this.activeIds = this.activeIds.filter((id) => id !== requestId);
    if (this.activeIds.length === 0) this.clearFinishTimer();
    entry?.resolve(outcome);
    this.dispatchNext();
  }

  /** The worker reports one error for everything it was speaking. */
  private failActive(errorType: string, error: string): void {
    const failed = this.activeIds.map((id) => this.pending.get(id));
    for (const id of this.activeIds) this.pending.delete(id);
    this.activeIds = [];
    for (const entry of failed) entry?.resolve({ kind: 'error', errorType, error });
    this.dispatchNext();
  }

  private handleCrash(error: string): void {
    this.restartWorker();
    if (this.activeIds.length > 0) this.failActive('WorkerError', error);
  }

  private handleMessage(message: TtsWorkerResponse): void {
    if (!message || !this.activeIds.includes(message.requestId)) return;
    const entry = this.pending.get(message.requestId);
    if (!entry) {
      // Its run was stopped; only the worker still had to finish it.
      if (message.type === 'synth-progress') return;
      if (message.type === 'synth-error') {
        // One error covers everything the worker was speaking.
        this.restartWorker();
        this.activeIds = [];
        this.dispatchNext();
      } else {
        this.finish(message.requestId, { kind: 'result', result: message.result });
      }
      return;
    }
    if (entry.runToken !== message.runToken || entry.input.projectId !== message.projectId) {
      this.restartWorker();
      this.failActive('AbortError', 'superseded by a newer run');
      return;
    }
    switch (message.type) {
      case 'synth-progress':
        this.onLoading?.(message.progress.stage === 'synthesizing' ? null : message.progress);
        if (message.progress.stage === 'synthesizing') entry.onProgress?.(message.progress);
        // Everyone in the queue is waiting for the same model.
        else for (const waiting of this.pending.values()) waiting.onProgress?.(message.progress);
        break;
      case 'synth-result': {
        const result = entry.backendNote
          ? {
              ...message.result,
              backendNote: [entry.backendNote, message.result.backendNote]
                .filter(Boolean)
                .join('; ')
            }
          : message.result;
        this.spokeOnGpu = message.result.backend === 'webgpu';
        this.finish(message.requestId, { kind: 'result', result });
        void noteModelUse(message.result.backend, message.result.voice);
        break;
      }
      case 'synth-error':
        if (
          message.errorType === 'engine-state-corrupted' &&
          entry.device === 'webgpu' &&
          !entry.input.requireWebGpu &&
          !entry.restarted
        ) {
          for (const id of this.activeIds) this.pending.get(id)!.restarted = true;
          this.webgpuFailure = `WebGPU failed (${message.error}); restarted the speech worker and fell back to WASM`;
          this.restartWorker();
          this.activeIds = [];
          // The active entry stays first in the queue; later requests retain
          // their order and inherit the successful fallback backend.
          this.dispatchNext();
          return;
        }
        // Loader failures may poison module-level promises. A fresh worker
        // also prevents a later request from reusing partially initialized state.
        this.restartWorker();
        this.failActive(message.errorType, message.error);
        break;
    }
  }

  private postSynthesize(
    worker: TtsWorkerLike,
    requestId: string,
    input: SynthesizeInput,
    preferDevice: TtsDevicePreference,
    more: { requestId: string; text: string }[]
  ): void {
    worker.postMessage({
      type: 'synthesize',
      requestId,
      projectId: input.projectId,
      runToken: input.runToken,
      text: input.text,
      voice: input.voice,
      speed: input.speed ?? 1,
      preferDevice,
      requireWebGpu: input.requireWebGpu,
      ...(more.length > 0 ? { more } : {})
    });
  }

  private clearFinishTimer(): void {
    if (this.finishTimer !== null) clearTimeout(this.finishTimer);
    this.finishTimer = null;
  }

  private restartWorker(): void {
    const worker = this.worker;
    this.worker = null;
    this.clearFinishTimer();
    if (worker) this.onLoading?.(null);
    this.spokeOnGpu = false;
    worker?.terminate();
  }
}
