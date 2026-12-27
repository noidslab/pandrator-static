/** Shared message contract between the main thread and the TTS worker. */

export type TtsDevicePreference = 'webgpu' | 'wasm';
export type TtsBackend = 'webgpu' | 'wasm';

export type TtsProgressStage = 'starting' | 'verifying-assets' | 'model-loading' | 'synthesizing';

export interface TtsProgress {
  stage: TtsProgressStage;
  /** Byte progress while stage === 'model-loading'. */
  loaded?: number;
  total?: number;
  /**
   * Approximate required bytes for the whole selected-model asset set,
   * posted once when asset verification starts (M09.5).
   */
  requiredBytes?: number;
  note?: string;
}

export interface SynthResult {
  /** Mono float32 PCM in [-1, 1]; transferred, not copied. */
  pcm: Float32Array;
  /** Sample rate reported by the model — never relabeled (M03.7). */
  sampleRate: number;
  backend: TtsBackend;
  voice: string;
  engineLoadMs: number;
  synthesisMs: number;
  /** The part of it the GPU spent calculating, by its own clock, where that is measured. */
  gpuMs?: number;
  /** Actual Kokoro input IDs (phonemes plus boundary tokens), not text estimates. */
  inputTokens?: number;
  /** Peak absolute sample; evidence for no-conversion-clipping checks (M03.7). */
  maxAbsSample: number;
  /** Fallback explanation from M03.6 when WebGPU was requested but unused. */
  backendNote?: string;
}

export interface SynthesizeRequest {
  type: 'synthesize';
  requestId: string;
  projectId: string;
  runToken: string;
  text: string;
  voice: string;
  /** Defaults to 1 for older callers. */
  speed?: number;
  preferDevice: TtsDevicePreference;
  /** Parallel GPU generation must not silently start competing CPU models. */
  requireWebGpu?: boolean;
  /**
   * Further passages of the same run, voice and speed to speak in the same GPU
   * pass. Each gets its own result; an error covers all of them. Supertonic only.
   */
  more?: { requestId: string; text: string }[];
}

/** Cancellation terminates the worker; no cooperative cancel message is needed. */
export type TtsWorkerRequest = SynthesizeRequest;

export type TtsWorkerResponse =
  | {
      type: 'synth-progress';
      requestId: string;
      projectId: string;
      runToken: string;
      progress: TtsProgress;
    }
  | {
      type: 'synth-result';
      requestId: string;
      projectId: string;
      runToken: string;
      result: SynthResult;
    }
  | {
      type: 'synth-error';
      requestId: string;
      projectId: string;
      runToken: string;
      errorType: string;
      error: string;
      backendNote?: string;
    };
