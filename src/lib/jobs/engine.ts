import { speechInput } from '../tts/settings';
/**
 * Resumable generation engine (M06).
 *
 * Invariants:
 * - One generation at a time across tabs: fail-fast exclusive
 *   GENERATION_LOCK (M06.3).
 * - Fresh run token per run, rotated before any synthesis; commits are
 *   validated against it by the storage layer (M06.1/M06.4 — a superseded
 *   run's late worker responses can never publish).
 * - Progress counts only durable, signature-matching takes: storage is scanned
 *   when a run starts and again before it finishes, and each commit in between
 *   adds its own take. It is persisted token-guarded (M06.9). A crash loses no
 *   truth because the next run scans storage again.
 * - A lane saves the previous passage while the next one is synthesized, so
 *   the GPU never waits for storage. At most one save per lane is pending.
 * - Resume = start again with a manifest; ready takes with matching
 *   signatures are skipped, so reopening continues from saved segments
 *   (M06.6). Tab close kills the worker; no state depends on memory.
 * - Per-segment failure never aborts the book; the run finishes and records
 *   failures (M06.7). Abort between segments cancels cleanly, keeping
 *   completed takes.
 * - The default TTS engine instance stays warm across runs in a session
 *   (M06.8); it is disposed only when an abort interrupts an in-flight
 *   synthesis.
 */
import { encodeWavPcm16 } from '../audio/wav';
import { getDb, getRecord, getRunToken, putRecord, selectionFor, setRunToken } from '../storage/db';
import { getFileStore, type FileStore } from '../storage/files';
import { GENERATION_LOCK, tryExclusiveLock } from '../storage/locks';
import { commitTake } from '../storage/takes';
import type {
  JobRecord,
  SegmentRecord,
  SegmentSettings,
  TakeRecord,
  TakeSelectionRecord
} from '../storage/types';
import type { SynthResult, TtsDevicePreference } from '../tts/protocol';
import type { SynthesizeOutcome } from '../tts/tts';
import { GPU_BATCH, TtsEngine } from '../tts/tts';
import { engineForVoice, gainsFromWorkers } from '../tts/voices';
import { sharedTts } from '../tts/shared';
import {
  effectiveSettings,
  createSignatureResolver,
  getModelIdentity,
  modelForVoice,
  runtimeForVoice,
  segmentSignature,
  type GenerationManifest,
  type ModelIdentity
} from './manifest';

export interface GenerationProgress {
  /** Durable, signature-matching takes for this manifest. */
  completed: number;
  total: number;
  completedSamples: number;
  failed: number;
  elapsedMs: number;
  /** Null until at least one segment committed this run. */
  remainingEtaMs: number | null;
  /** Measured work in this run only; resumed/reused audio is excluded. */
  throughput?: {
    audioSeconds: number;
    synthesisMs: number;
    engineLoadMs: number;
    savingMs: number;
    /** GPU time by its own clock; null where it is not measured. */
    gpuMs: number | null;
    /** Models speaking side by side. */
    workers: number;
    /** Passages saved in this run. */
    passages: number;
    realtimeFactor: number | null;
    inputTokens: number | null;
    tokensPerSecond: number | null;
    lastPassageTokensPerSecond: number | null;
  };
}

export type GenerationEvent =
  | { type: 'state'; state: JobRecord['state'] }
  | { type: 'progress'; progress: GenerationProgress }
  | { type: 'segment-started'; segmentId: string; index: number; total: number }
  | {
      type: 'segment-done';
      segmentId: string;
      takeId: string;
      /** Actual execution facts from the take (hardware verification, M12). */
      engine: { backend: 'webgpu' | 'wasm'; precision: string; voice: string; note?: string };
    }
  | { type: 'segment-failed'; segmentId: string; errorType: string; message: string }
  | {
      type: 'finished';
      completed: number;
      failed: number;
      canceled: boolean;
      superseded: boolean;
    };

export interface SynthesizeRequest {
  projectId: string;
  runToken: string;
  segmentId: string;
  text: string;
  settings: SegmentSettings;
  preferDevice: TtsDevicePreference;
}

export type SynthesizeFn = (request: SynthesizeRequest) => Promise<SynthesizeOutcome>;

export function disposeSharedTts(): void {
  sharedTts.dispose();
}

const defaultSynthesize: SynthesizeFn = (request) => sharedTts.synthesize(speechInput(request));

export interface GenerationOptions {
  manifest: GenerationManifest;
  /** Opt-in: up to four GPU models, one in-flight passage per model. */
  gpuWorkers?: 1 | 2 | 3 | 4;
  signal?: AbortSignal;
  /** Job state to record when the signal aborts; UI pause uses 'paused'. */
  abortState?: 'paused' | 'canceled';
  /** Regenerate even when a signature-matching take exists (M07 take
   * retention: the old take is kept; a new candidate is added). */
  force?: boolean;
  /** On successful publish, move the selection to the new take. A FAILED
   * generation never touches the existing selection. */
  selectPublished?: boolean;
  /** Where the listener is: passages from here on are spoken before earlier ones. */
  readFrom?: () => string | null;
  /** Passages to speak again even though they are saved. Callers may add to it during the run. */
  again?: string[];
  onEvent?: (event: GenerationEvent) => void;
  /** Injection point for deterministic tests; default drives the TTS worker. */
  synthesize?: SynthesizeFn;
  store?: FileStore;
  model?: ModelIdentity;
  makeTakeId?: () => string;
}

export type GenerationOutcome =
  | { ok: true; completed: number; skipped: number; failed: number; canceled: boolean }
  | { ok: false; reason: 'already-running' | 'superseded' | 'error'; message?: string };

function preferDeviceFor(quality: SegmentSettings['quality']): TtsDevicePreference {
  return quality === 'wasm-q8' ? 'wasm' : 'webgpu';
}

interface StorageScan {
  /** Durable, signature-matching take per manifest segment. */
  ready: Map<string, TakeRecord>;
  /** Manifest segments that still need speech, in reading order. */
  pending: string[];
  /** Matching takes that are not the current valid selection. */
  unselected: TakeRecord[];
}

async function scanStorage(
  manifest: GenerationManifest,
  signatureFor: (segment: SegmentRecord) => string
): Promise<StorageScan> {
  // One read transaction gives a consistent metadata snapshot of the whole
  // book. Audio bytes never enter it.
  const tx = (await getDb()).transaction(['segments', 'takes', 'selections'], 'readonly');
  const [segments, takes, selections] = await Promise.all([
    tx.objectStore('segments').index('revision').getAll([manifest.projectId, manifest.revisionId]),
    tx.objectStore('takes').index('project').getAll(manifest.projectId),
    tx.objectStore('selections').index('project').getAll(manifest.projectId)
  ]);
  await tx.done;
  const byId = new Map(segments.map((segment) => [segment.id, segment]));
  const takeById = new Map(takes.map((take) => [take.id, take]));
  const selectedBySegment = new Map(selections.map((entry) => [entry.segmentId, entry.takeId]));
  const bySegment = new Map<string, TakeRecord[]>();
  for (const take of takes.sort((a, b) => a.createdAt - b.createdAt)) {
    if (take.state !== 'ready') continue;
    const candidates = bySegment.get(take.segmentId) ?? [];
    candidates.push(take);
    bySegment.set(take.segmentId, candidates);
  }
  const scan: StorageScan = { ready: new Map(), pending: [], unselected: [] };
  for (const segmentId of manifest.segmentIds) {
    const segment = byId.get(segmentId);
    if (!segment) continue;
    const signature = signatureFor(segment);
    const take = bySegment.get(segmentId)?.find((entry) => entry.requestSignature === signature);
    if (!take) {
      scan.pending.push(segmentId);
      continue;
    }
    scan.ready.set(segmentId, take);
    const selected = takeById.get(selectedBySegment.get(segmentId) ?? '');
    if (selected?.state !== 'ready' || selected.requestSignature !== signature) {
      scan.unselected.push(take);
    }
  }
  return scan;
}

export async function runGeneration(options: GenerationOptions): Promise<GenerationOutcome> {
  const { manifest } = options;
  if (manifest.segmentIds.length === 0) {
    return { ok: true, completed: 0, skipped: 0, failed: 0, canceled: false };
  }

  const lock = await tryExclusiveLock(GENERATION_LOCK, () => runInsideLock(options));
  if (!lock.acquired) {
    return { ok: false, reason: 'already-running' };
  }
  return lock.value;
}

async function runInsideLock(options: GenerationOptions): Promise<GenerationOutcome> {
  const { manifest, signal } = options;
  const { projectId, settings } = manifest;
  const store = options.store ?? getFileStore();
  const model = options.model ?? (await getModelIdentity());
  const usingSharedEngine = options.synthesize === undefined;
  // Supertonic speaks several passages in one GPU pass instead of loading
  // several models. Two batches of lanes keep the next batch waiting while one
  // is spoken, so the GPU never idles.
  const batched = engineForVoice(settings.voice) === 'supertonic' && settings.quality !== 'wasm-q8';
  const workerCount =
    settings.quality === 'wasm-q8' || !gainsFromWorkers(settings.voice)
      ? 1
      : Math.min(4, Math.max(1, Math.floor(options.gpuWorkers ?? 1)));
  const parallelGpu = workerCount > 1;
  const makeTakeId = options.makeTakeId ?? (() => crypto.randomUUID());
  const emit = options.onEvent ?? (() => {});

  // Fresh token BEFORE any synthesis; storage refuses commits from any run
  // scheduled under an older one (M06.1).
  const runToken = `run-${crypto.randomUUID()}`;
  await setRunToken(projectId, runToken);

  const jobId = `job-${projectId}`;
  const existingJob = await getRecord('jobs', jobId);
  const now = Date.now();
  const job: JobRecord = {
    id: jobId,
    projectId,
    runToken,
    manifestSegmentIds: [...manifest.segmentIds],
    desiredSettings: { ...settings },
    state: 'running',
    progress: {
      total: manifest.segmentIds.length,
      completed: 0,
      completedSamples: 0,
      failed: 0
    },
    createdAt: existingJob?.createdAt ?? now,
    updatedAt: now
  };
  await putRecord('jobs', job);
  emit({ type: 'state', state: 'running' });

  const signatureFor = createSignatureResolver(manifest.settings, model);
  const startedAt = Date.now();
  let committedThisRun = 0;
  let failed = 0;
  let generatedAudioSeconds = 0;
  let synthesisMs = 0;
  let engineLoadMs = 0;
  let savingMs = 0;
  let gpuMs: number | null = 0;
  let inputTokens = 0;
  let tokenCountsComplete = true;
  let lastPassageTokensPerSecond: number | null = null;

  /** Samples per durable take; replaced by every scan, extended by every commit. */
  let durable = new Map<string, number>();
  const rescan = async (): Promise<StorageScan> => {
    const scan = await scanStorage(manifest, signatureFor);
    durable = new Map([...scan.ready].map(([id, take]) => [id, take.sampleCount]));
    return scan;
  };

  /** Persist current durable progress token-guarded and emit the event. */
  const refreshSnapshot = async (
    state: JobRecord['state'],
    lastError?: string | null
  ): Promise<GenerationProgress> => {
    const completed = durable.size;
    let completedSamples = 0;
    for (const samples of durable.values()) completedSamples += samples;
    const elapsedMs = Date.now() - startedAt;
    const progress: GenerationProgress = {
      completed,
      total: manifest.segmentIds.length,
      completedSamples,
      failed,
      elapsedMs,
      throughput: {
        audioSeconds: generatedAudioSeconds,
        synthesisMs,
        engineLoadMs,
        savingMs,
        gpuMs,
        workers: workerCount,
        passages: committedThisRun,
        inputTokens: tokenCountsComplete ? inputTokens : null,
        tokensPerSecond:
          tokenCountsComplete && inputTokens > 0 && elapsedMs > 0
            ? (inputTokens * 1000) / elapsedMs
            : null,
        lastPassageTokensPerSecond,
        realtimeFactor:
          generatedAudioSeconds > 0 && elapsedMs > 0
            ? (generatedAudioSeconds * 1000) / elapsedMs
            : null
      },
      remainingEtaMs:
        committedThisRun > 0
          ? Math.round((elapsedMs / committedThisRun) * (manifest.segmentIds.length - completed))
          : null
    };
    // Never overwrite a job row owned by a newer run.
    const token = await getRunToken(projectId);
    if (token === runToken) {
      const fresh = (await getRecord('jobs', jobId)) ?? job;
      const next: JobRecord = {
        ...fresh,
        runToken,
        state,
        progress: {
          total: manifest.segmentIds.length,
          completed,
          completedSamples,
          failed
        },
        updatedAt: Date.now()
      };
      if (lastError === null) {
        delete next.lastError;
      } else if (lastError !== undefined) {
        next.lastError = lastError;
      }
      await putRecord('jobs', next);
    }
    emit({ type: 'progress', progress });
    return progress;
  };

  // Concurrent completions must not publish older progress after newer progress.
  let progressTail: Promise<unknown> = Promise.resolve();
  const refreshJob = (
    state: JobRecord['state'],
    lastError?: string | null
  ): Promise<GenerationProgress> => {
    const next = progressTail.then(() => refreshSnapshot(state, lastError));
    progressTail = next.catch(() => {});
    return next;
  };

  const initial = await rescan();
  await refreshJob('running');
  const skipped = initial.ready.size;
  if (options.selectPublished && !options.force) {
    for (const take of initial.unselected) {
      await putRecord('selections', {
        segmentId: take.segmentId,
        projectId,
        takeId: take.id,
        selectedAt: Date.now()
      });
    }
  }

  let canceled = false;
  let superseded = false;
  let stopped = false;
  const extraTts = usingSharedEngine
    ? Array.from({ length: workerCount - 1 }, () => new TtsEngine())
    : [];

  const onAbort = (): void => {
    if (usingSharedEngine) {
      // Pending requests resolve as AbortError at once. The shared engine
      // keeps its model when the GPU is about to finish its passage anyway.
      sharedTts.cancelRun(runToken, { keepModel: true });
      extraTts.forEach((engine) => engine.cancelRun(runToken));
    }
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const position = new Map(manifest.segmentIds.map((id, index) => [id, index + 1]));
  const attempted = new Set<string>();
  /** Passages without speech, in reading order. */
  let queue = options.force ? [...manifest.segmentIds] : initial.pending;
  const again = options.again ?? [];

  const nextPassage = (): string | undefined => {
    const repeated = again.shift();
    if (repeated !== undefined) return repeated;
    const from = position.get(options.readFrom?.() ?? '');
    const ahead = from ? queue.findIndex((id) => position.get(id)! >= from) : 0;
    return queue.splice(Math.max(0, ahead), 1)[0];
  };

  const failSegment = async (
    segmentId: string,
    errorType: string,
    message: string,
    lastError = message
  ): Promise<void> => {
    failed += 1;
    emit({ type: 'segment-failed', segmentId, errorType, message });
    await refreshJob('running', `${segmentId}: ${lastError}`);
  };

  /** Encode and publish one finished passage. Never runs twice at once per lane. */
  const savePassage = async (
    segmentId: string,
    segmentSettings: SegmentSettings,
    signature: string,
    result: SynthResult
  ): Promise<void> => {
    const saveStarted = performance.now();
    const takeId = makeTakeId();
    const wav = new Uint8Array(encodeWavPcm16(result.pcm, result.sampleRate));
    const take: TakeRecord = {
      id: takeId,
      segmentId,
      projectId,
      requestSignature: signature,
      ...modelForVoice(segmentSettings.voice, model),
      backend: result.backend,
      ...runtimeForVoice(segmentSettings.voice, result.backend),
      // The exact voice this take was generated with (M12.1) — the
      // per-segment override, not the run default.
      voice: segmentSettings.voice,
      speed: segmentSettings.speed,
      // Never relabeled (M03.7): the actual rate of these samples.
      sampleRate: result.sampleRate,
      sampleCount: result.pcm.length,
      channels: 1,
      fileSize: 0,
      sha256: '',
      opfsPath: `projects/${projectId}/takes/${takeId}.wav`,
      createdAt: Date.now(),
      state: 'writing'
    };
    const published: TakeSelectionRecord = {
      segmentId,
      projectId,
      takeId,
      selectedAt: Date.now()
    };
    const selection = options.selectPublished
      ? published
      : ((await selectionFor(segmentId)) ?? published);
    const currentSignature = async (): Promise<string> => {
      const fresh = await getRecord('segments', segmentId);
      if (!fresh) throw new Error('segment removed during synthesis');
      return segmentSignature(fresh, effectiveSettings(fresh, settings), model);
    };

    const outcome = await commitTake(
      {
        take,
        bytes: wav,
        expectedRunToken: runToken,
        expectedSignature: signature,
        currentSignature,
        selection
      },
      store
    );
    savingMs += performance.now() - saveStarted;

    if (!outcome.ok) {
      if (outcome.reason === 'stale-run-token') {
        // A newer run owns this project now; every later write would clobber
        // it. Stop without touching the job row again (M06.4).
        superseded = true;
        return;
      }
      // signature-changed (edited during synthesis) or invalid file: count
      // as failed for this run; a later run regenerates it.
      const reason = String(outcome.reason);
      await failSegment(segmentId, reason, `publish refused: ${reason}`, reason);
      return;
    }

    committedThisRun += 1;
    durable.set(segmentId, outcome.take.sampleCount);
    generatedAudioSeconds += outcome.take.sampleCount / outcome.take.sampleRate;
    const tokens = result.inputTokens;
    if (tokens !== undefined && Number.isSafeInteger(tokens) && tokens >= 0) {
      inputTokens += tokens;
      lastPassageTokensPerSecond =
        result.synthesisMs > 0 ? (tokens * 1000) / result.synthesisMs : null;
    } else {
      // Old/injected workers must not produce a misleading partial total.
      tokenCountsComplete = false;
      lastPassageTokensPerSecond = null;
    }
    emit({
      type: 'segment-done',
      segmentId,
      takeId: outcome.take.id,
      engine: {
        backend: outcome.take.backend,
        precision: outcome.take.precision,
        voice: outcome.take.voice,
        ...(result.backendNote ? { note: result.backendNote } : {})
      }
    });
    await refreshJob('running');
  };

  const runLane = async (synthesize: SynthesizeFn): Promise<void> => {
    let saving: Promise<void> = Promise.resolve();
    // A failed save must stop the run even while the next passage is spoken.
    let saveFailure: { error: unknown } | null = null;
    try {
      while (!stopped && !superseded && !saveFailure) {
        if (signal?.aborted) {
          canceled = true;
          break;
        }
        const segmentId = nextPassage();
        if (segmentId === undefined) break;
        attempted.add(segmentId);
        const segment = await getRecord('segments', segmentId);
        if (!segment) continue;
        // M12.1: per-segment voice assignment layers over the run settings;
        // signature, synthesis, and the take's recorded voice all use this
        // same effective view.
        const segmentSettings = effectiveSettings(segment, settings);
        const signature = segmentSignature(segment, segmentSettings, model);

        emit({
          type: 'segment-started',
          segmentId,
          index: position.get(segmentId) ?? 1,
          total: manifest.segmentIds.length
        });
        const outcome = await synthesize({
          projectId,
          runToken,
          segmentId,
          text: segment.speechText,
          settings: segmentSettings,
          preferDevice: preferDeviceFor(segmentSettings.quality)
        });

        if (stopped || superseded || signal?.aborted) {
          canceled ||= signal?.aborted ?? false;
          break;
        }

        if (outcome.kind === 'error') {
          if (
            parallelGpu &&
            ['engine-state-corrupted', 'WebGpuRequired', 'WorkerError'].includes(outcome.errorType)
          ) {
            stopped = true;
            onAbort();
          }
          await failSegment(segmentId, outcome.errorType, outcome.error);
          continue;
        }

        // Count model time even if publication is later refused. Throughput's
        // numerator counts only successfully saved audio, never reused takes.
        synthesisMs += outcome.result.synthesisMs;
        const onGpu = outcome.result.gpuMs;
        gpuMs = gpuMs === null || onGpu === undefined ? null : gpuMs + onGpu;
        engineLoadMs += outcome.result.engineLoadMs;

        // One save at a time per lane bounds memory to two passages.
        await saving;
        if (stopped || superseded || saveFailure) break;
        saving = savePassage(segmentId, segmentSettings, signature, outcome.result).catch(
          (error: unknown) => {
            saveFailure = { error };
          }
        );
      }
    } finally {
      // Finished speech is always published, including after a pause.
      await saving;
    }
    if (saveFailure) throw (saveFailure as { error: unknown }).error;
  };

  try {
    const lanes: SynthesizeFn[] = [
      options.synthesize ??
        (parallelGpu
          ? (request) => sharedTts.synthesize({ ...speechInput(request), requireWebGpu: true })
          : defaultSynthesize)
    ];
    for (let lane = 0; lane < workerCount - 1; lane++)
      lanes.push(
        options.synthesize ??
          ((request) => extraTts[lane].synthesize({ ...speechInput(request), requireWebGpu: true }))
      );
    if (batched) while (lanes.length < 2 * GPU_BATCH) lanes.push(lanes[0]);
    while (queue.length > 0 || again.length > 0) {
      // Await every lane before releasing the cross-tab lock, including on errors.
      const outcomes = await Promise.allSettled(
        lanes.map(async (synthesize) => {
          try {
            await runLane(synthesize);
          } catch (error) {
            stopped = true;
            onAbort();
            throw error;
          }
        })
      );
      const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
      if (rejected?.status === 'rejected') throw rejected.reason;
      if (stopped || superseded || canceled) break;
      // Passages edited while the run was under way get their speech now.
      queue = (await rescan()).pending.filter((segmentId) => !attempted.has(segmentId));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await refreshJob('failed', message);
    signal?.removeEventListener('abort', onAbort);
    emit({ type: 'state', state: 'failed' });
    emit({ type: 'finished', completed: 0, failed, canceled: false, superseded: false });
    return { ok: false, reason: 'error', message };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (usingSharedEngine) sharedTts.cancelRun(runToken);
    extraTts.forEach((engine) => engine.dispose());
  }

  signal?.removeEventListener('abort', onAbort);

  if (superseded) {
    emit({ type: 'finished', completed: 0, failed, canceled: false, superseded: true });
    return { ok: false, reason: 'superseded' };
  }

  const finalState: JobRecord['state'] = canceled
    ? (options.abortState ?? 'canceled')
    : failed > 0
      ? 'failed'
      : 'completed';
  await rescan();
  // Clear a stale lastError once the run ends cleanly; keep it while failed.
  const finalProgress = await refreshJob(finalState, finalState === 'completed' ? null : undefined);
  emit({
    type: 'finished',
    completed: finalProgress.completed,
    failed,
    canceled,
    superseded: false
  });

  return {
    ok: true,
    completed: finalProgress.completed,
    skipped,
    failed,
    canceled
  };
}
