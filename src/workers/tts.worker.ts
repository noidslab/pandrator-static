/// <reference lib="webworker" />
/**
 * tts.worker.ts (M03.1) — speech worker for Kokoro, Supertonic and Phonon.
 *
 * Everything runs off the main thread. The engine that owns the requested
 * voice is imported lazily on the first synthesis request; the client starts
 * a new worker to change engines, so only one is ever loaded here. Its
 * model/voice/ORT assets are served from the staged same-origin `models/`
 * tree (verified against the staged manifests before inference), and WebGPU is attempted first only when the
 * capability exists — on failure the client replaces the worker before the
 * validated WASM/Q8 path is loaded (M03.6).
 */
import type { ProgressCallback } from '@huggingface/transformers';
import { deliveredFiles } from '../lib/assets/manifest-files';
import {
  hasGpuWeights,
  loadManifestsFor,
  parseStagedManifest,
  PHONON_ROOT,
  requiredModelFiles,
  SUPERTONIC_ROOT,
  type EngineManifests,
  type StagedManifest,
  type StagedManifestFile
} from '../lib/assets/model-manifest';
import { serveSplitFiles } from '../lib/assets/split-files';
import {
  chooseInitialBackend,
  probeWebGpuAdapter,
  type BackendChoice,
  type WebGpuAccess
} from '../lib/tts/backend-selection';
import { sanitizeModelAudio } from '../lib/tts/pcm';
import { trimEdgeSilence } from '../lib/tts/trim';
import { engineForVoice } from '../lib/tts/voices';
import { assetRoot } from './asset-root';
import phononWorkerUrl from './phonon.worker?worker&url';
import type {
  SynthResult,
  TtsBackend,
  TtsDevicePreference,
  TtsProgress,
  TtsWorkerRequest,
  TtsWorkerResponse
} from '../lib/tts/protocol';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

const MAX_PREVIEW_CHARS = 2_000;

function post(message: TtsWorkerResponse, transfer?: Transferable[]): void {
  if (transfer) {
    ctx.postMessage(message, transfer);
  } else {
    ctx.postMessage(message);
  }
}

function progress(
  request: Extract<TtsWorkerRequest, { type: 'synthesize' }>,
  value: TtsProgress
): void {
  post({
    type: 'synth-progress',
    requestId: request.requestId,
    projectId: request.projectId,
    runToken: request.runToken,
    progress: value
  });
}

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Successful setup belongs to this worker's lifetime. The client replaces the
// worker after errors, cancellation, cache invalidation or an explicit dispose.
const stagedManifests = new Map<string, StagedManifest>();
const backendChoices = new Map<TtsDevicePreference, BackendChoice>();
const verifiedAssets = new Map<string, string[]>();

async function loadManifest(path: string): Promise<StagedManifest> {
  const known = stagedManifests.get(path);
  if (known) return known;
  const response = await fetch(`${assetRoot()}${path}`);
  if (!response.ok) {
    throw new Error(`TTS manifest missing (${response.status}) — run assets:prepare`);
  }
  const manifest = parseStagedManifest(await response.json());
  stagedManifests.set(path, manifest);
  return manifest;
}

/**
 * Runtime integrity pass (M09.4): small files are hash-verified with a real
 * GET; large weight files are length-verified with HEAD so inference can
 * start without re-reading hundreds of megabytes. Length verification is
 * skipped only when the host does not expose Content-Length on HEAD.
 */
async function verifyStagedAssets(
  files: StagedManifestFile[],
  report: (loaded: number, total: number) => void
): Promise<string[]> {
  const notes: string[] = [];
  let done = 0;
  for (const entry of files) {
    const { path } = entry;
    const previous = verifiedAssets.get(path);
    if (previous) {
      notes.push(...previous);
      report(++done, files.length);
      continue;
    }
    const noteStart = notes.length;
    const url = `${assetRoot()}${path}`;
    if (entry.bytes <= 2_000_000) {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`staged asset missing: ${path} (${response.status})`);
      }
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength !== entry.bytes) {
        throw new Error(`asset length drift for ${path}: ${buffer.byteLength} != ${entry.bytes}`);
      }
      const digest = await sha256Hex(buffer);
      if (digest !== entry.sha256) {
        throw new Error(`asset hash drift for ${path}`);
      }
    } else {
      const response = await fetch(url, { method: 'HEAD' });
      if (!response.ok) {
        throw new Error(`staged asset missing: ${path} (${response.status})`);
      }
      const length = response.headers.get('content-length');
      if (length === null) {
        notes.push(`${path}: length unverifiable (no Content-Length on HEAD)`);
      } else if (Number(length) !== entry.bytes) {
        throw new Error(`asset length drift for ${path}: ${length} != ${entry.bytes}`);
      }
    }
    verifiedAssets.set(path, notes.slice(noteStart));
    done += 1;
    report(done, files.length);
  }
  return notes;
}

interface SpokenAudio {
  audio: Float32Array;
  sampling_rate: number;
  note?: string;
  silent?: boolean;
}

/** What the worker needs from every engine. */
interface SpeechModel {
  readonly inputTokensProcessed: number;
  /** GPU time so far, on engines that measure it. */
  readonly gpuMs?: number;
  generate(text: string, options: { voice: string; speed: number }): Promise<SpokenAudio>;
  /** Present on engines that can speak several passages in one GPU pass. */
  generateAll?(texts: string[], options: { voice: string; speed: number }): Promise<SpokenAudio[]>;
  dispose(): Promise<void>;
}

interface EngineHandle {
  engine: SpeechModel;
  loadMs: number;
}

let cached: { key: string; handle: EngineHandle } | null = null;

async function loadKokoro(
  device: TtsDevicePreference,
  onFileProgress: (loaded: number, total: number) => void
): Promise<SpeechModel> {
  const { loadLocalKokoro } = await import('../lib/tts/local-kokoro');
  const engine = await loadLocalKokoro(assetRoot(), {
    dtype: device === 'webgpu' ? 'fp32' : 'q8',
    device,
    progress_callback: ((event: { loaded?: number; total?: number }) => {
      if (event && typeof event.loaded === 'number' && typeof event.total === 'number') {
        onFileProgress(event.loaded, event.total);
      }
    }) as unknown as ProgressCallback
  });
  // kokoro-js types its voices as a closed list; ours come from the manifest.
  return engine as unknown as SpeechModel;
}

async function loadSupertonic(
  device: TtsDevicePreference,
  files: StagedManifestFile[],
  onProgress: (loaded: number, total: number) => void
): Promise<SpeechModel> {
  const { loadLocalSupertonic } = await import('../lib/tts/local-supertonic');
  const sizes = new Map(files.map((file) => [file.path, file.bytes]));
  return loadLocalSupertonic(assetRoot(), {
    device,
    sizeOf: (path) => sizes.get(`${SUPERTONIC_ROOT}${path}`) ?? 0,
    onProgress
  });
}

async function loadPhonon(
  device: TtsDevicePreference,
  request: TtsWorkerRequest,
  files: StagedManifestFile[],
  onProgress: (loaded: number, total: number) => void
): Promise<SpeechModel> {
  const { loadLocalPhonon } = await import('../lib/tts/local-phonon');
  return loadLocalPhonon(assetRoot(), {
    device,
    voice: request.voice,
    speed: request.speed ?? 1,
    workerUrl: phononWorkerUrl,
    modelBytes: files.find((file) => file.path === `${PHONON_ROOT}model.q8.gguf`)?.bytes ?? 0,
    onProgress
  });
}

async function loadEngine(
  request: TtsWorkerRequest,
  device: TtsDevicePreference,
  files: StagedManifestFile[],
  onFileProgress: (loaded: number, total: number) => void
): Promise<EngineHandle> {
  const kind = engineForVoice(request.voice);
  const key = `${kind}:${device}`;
  if (cached && cached.key === key) {
    return { ...cached.handle, loadMs: 0 };
  }
  if (cached) {
    await disposeHandle(cached.handle);
    cached = null;
  }
  const startedAt = performance.now();
  const load = {
    kokoro: () => loadKokoro(device, onFileProgress),
    supertonic: () => loadSupertonic(device, files, onFileProgress),
    phonon: () => loadPhonon(device, request, files, onFileProgress)
  };
  const engine = await load[kind]();
  const loadMs = Math.round(performance.now() - startedAt);
  const handle: EngineHandle = { engine, loadMs };
  cached = { key, handle };
  return handle;
}

async function disposeHandle(handle: EngineHandle | null): Promise<void> {
  if (!handle) {
    return;
  }
  try {
    await handle.engine.dispose();
  } catch {
    // Disposal is best effort; the handle is dropped either way.
  }
}

/** Validate and trim one passage of model output. */
function finishPassage(
  request: TtsWorkerRequest,
  text: string,
  spoken: SpokenAudio,
  facts: Pick<SynthResult, 'backend' | 'engineLoadMs' | 'synthesisMs' | 'gpuMs' | 'inputTokens'>,
  stagedNotes: string[]
): SynthResult {
  const { audio: pcm, sampling_rate: sampleRate } = spoken;
  if (!(pcm instanceof Float32Array) || pcm.length === 0) {
    throw new Error('model returned no audio samples');
  }
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) {
    throw new Error(`model returned an invalid sample rate: ${sampleRate}`);
  }
  const sanitized = spoken.silent
    ? { pcm, peak: 0, normalizedFrom: undefined }
    : sanitizeModelAudio(pcm);

  const noteParts = [...stagedNotes];
  if (spoken.note) noteParts.push(spoken.note);
  if (sanitized.normalizedFrom !== undefined) {
    // Loud passages can overshoot [-1, 1]; scale rather than reject the take.
    noteParts.push(`output peak normalized from ${sanitized.normalizedFrom.toFixed(4)} to 1.0`);
  }
  return {
    pcm: trimEdgeSilence(sanitized.pcm, sampleRate, text),
    sampleRate,
    voice: request.voice,
    ...facts,
    maxAbsSample: sanitized.peak,
    ...(noteParts.length > 0 ? { backendNote: noteParts.join('; ') } : {})
  };
}

/** One result per requested passage, in order. */
async function attemptSynthesis(
  request: TtsWorkerRequest,
  device: TtsDevicePreference,
  files: StagedManifestFile[],
  stagedNotes: string[],
  onFileProgress: (loaded: number, total: number) => void
): Promise<SynthResult[]> {
  const { engine, loadMs } = await loadEngine(request, device, files, onFileProgress);
  progress(request, { stage: 'synthesizing', note: device });
  const texts = [request.text, ...(request.more ?? []).map((entry) => entry.text)];
  const options = { voice: request.voice, speed: request.speed ?? 1 };
  const synthStarted = performance.now();
  const tokensBefore = engine.inputTokensProcessed;
  const gpuBefore = engine.gpuMs ?? 0;
  if (texts.length > 1 && !engine.generateAll) {
    throw new Error('this engine speaks one passage at a time');
  }
  const spoken =
    texts.length > 1
      ? await engine.generateAll!(texts, options)
      : [await engine.generate(request.text, options)];
  const synthesisMs = performance.now() - synthStarted;
  const inputTokens = engine.inputTokensProcessed - tokensBefore;
  const gpuMs = engine.gpuMs === undefined ? undefined : engine.gpuMs - gpuBefore;

  // The passages shared one pass; each is charged for its share of the text.
  const characters = texts.reduce((sum, text) => sum + text.length, 0);
  let tokensLeft = inputTokens;
  return spoken.map((audio, index) => {
    const share = texts[index].length / characters;
    const last = index === spoken.length - 1;
    const tokens = last ? tokensLeft : Math.round(inputTokens * share);
    tokensLeft -= tokens;
    const facts = {
      backend: device,
      engineLoadMs: index === 0 ? loadMs : 0,
      synthesisMs: Math.round(synthesisMs * share),
      ...(gpuMs === undefined ? {} : { gpuMs: gpuMs * share }),
      inputTokens: tokens
    };
    return finishPassage(request, texts[index], audio, facts, stagedNotes);
  });
}

async function handleSynthesize(
  request: Extract<TtsWorkerRequest, { type: 'synthesize' }>
): Promise<void> {
  let device: TtsBackend = 'wasm';
  let gpuAttemptFailed = false;
  try {
    for (const { text } of [request, ...(request.more ?? [])]) {
      if (text.length === 0 || text.length > MAX_PREVIEW_CHARS) {
        throw new RangeError(
          `text length ${text.length} outside preview bounds 1..${MAX_PREVIEW_CHARS}`
        );
      }
    }
    const speed = request.speed ?? 1;
    if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
      throw new RangeError('Speech speed must be between 0.5 and 2.');
    }
    progress(request, { stage: 'starting' });
    const manifests: EngineManifests = await loadManifestsFor(request.voice, loadManifest);

    // Probe-based choice (M03.6): a failed WebGPU attempt would poison
    // kokoro's module-level session-create promise, so the adapter is probed
    // before any model code loads — see backend-selection.ts.
    let choice = backendChoices.get(request.preferDevice);
    if (!choice) {
      choice = await chooseInitialBackend({
        preferDevice: request.preferDevice,
        hasNavigatorGpu: typeof navigator !== 'undefined' && 'gpu' in navigator,
        fp32WeightsStaged: hasGpuWeights(manifests),
        probeAdapter: () =>
          probeWebGpuAdapter((navigator as Navigator & { gpu?: WebGpuAccess }).gpu)
      });
      backendChoices.set(request.preferDevice, choice);
    }
    const preNotes = choice.notes;
    device = choice.device;
    if (request.requireWebGpu && device !== 'webgpu') {
      const error = new Error(
        'Parallel generation requires WebGPU. Use one worker or enable GPU access.'
      );
      error.name = 'WebGpuRequired';
      throw error;
    }
    const files = requiredModelFiles(manifests, device, request.voice);
    serveSplitFiles(files, assetRoot());
    const requiredBytes = files.reduce((total, file) => total + file.bytes, 0);
    progress(request, {
      stage: 'verifying-assets',
      note: device,
      requiredBytes
    });
    const verifyNotes = await verifyStagedAssets(deliveredFiles(files), (loaded, total) =>
      progress(request, {
        stage: 'verifying-assets',
        loaded,
        total,
        note: device,
        requiredBytes
      })
    );

    const onFileProgress = (loaded: number, total: number): void =>
      progress(request, { stage: 'model-loading', loaded, total, note: device });

    let results: SynthResult[];
    if (device === 'webgpu') {
      try {
        results = await attemptSynthesis(
          request,
          'webgpu',
          files,
          [...preNotes, ...verifyNotes],
          onFileProgress
        );
      } catch (error) {
        // A rejected initial session promise is cached by kokoro-js. Retrying
        // WASM here would reuse that rejection; its text need not mention
        // "[webgpu]" (e.g. model parsing or shader failures). Retire the whole
        // worker through the client instead. Cancellation terminates this worker.
        gpuAttemptFailed = !(error instanceof Error && error.name === 'SpeechInputError');
        throw error;
      }
    } else {
      results = await attemptSynthesis(
        request,
        'wasm',
        files,
        [...preNotes, ...verifyNotes],
        onFileProgress
      );
    }

    const ids = [request.requestId, ...(request.more ?? []).map((entry) => entry.requestId)];
    results.forEach((result, index) =>
      post(
        {
          type: 'synth-result',
          requestId: ids[index],
          projectId: request.projectId,
          runToken: request.runToken,
          result
        },
        [result.pcm.buffer]
      )
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    post({
      type: 'synth-error',
      requestId: request.requestId,
      projectId: request.projectId,
      runToken: request.runToken,
      errorType: gpuAttemptFailed
        ? 'engine-state-corrupted'
        : error instanceof Error
          ? error.name
          : 'Error',
      error: message
    });
  }
}

globalThis.addEventListener('message', (event: Event): void => {
  const request = (event as MessageEvent<TtsWorkerRequest>).data;
  if (request?.type === 'synthesize') {
    void handleSynthesize(request);
  }
});
