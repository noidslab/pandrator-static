/**
 * Phonon 31M on its makers' own runtime (Gradium, `phonon-tts`).
 *
 * The runtime is not bundled: it is loaded from the staged model folder, exactly
 * as published, together with its worker and WebAssembly. Nothing is fetched
 * from elsewhere, and its own download cache stays off because the app's service
 * worker already keeps these files.
 *
 * Speaking speed is fixed when the model starts, so a new speed starts it again.
 */
import type { PhononTTS } from 'phonon-tts';
import { preparePhononText } from './phonon-text';
import { phononVoice, PHONON_VOICES } from './voices';

const ROOT = 'models/phonon/';
const SAMPLE_RATE = 24_000;
/** Silence for a passage with nothing to read aloud. */
const SILENT_SECONDS = 0.3;

/**
 * Speaking speed to the model's `duration_delta`, measured on two voices and two
 * readings each. Beyond these ends it gets no slower or faster.
 */
const PACE: [speed: number, delta: number][] = [
  [0.8, 0.45],
  [0.83, 0.3],
  [0.88, 0.15],
  [1, 0],
  [1.15, -0.15],
  [1.25, -0.3],
  [1.4, -0.45]
];

export function paceForSpeed(speed: number): number {
  if (speed <= PACE[0][0]) return PACE[0][1];
  for (let i = 1; i < PACE.length; i += 1) {
    const [fromSpeed, from] = PACE[i - 1];
    const [toSpeed, to] = PACE[i];
    if (speed <= toSpeed) return from + ((speed - fromSpeed) / (toSpeed - fromSpeed)) * (to - from);
  }
  return PACE[PACE.length - 1][1];
}

/** The part of the runtime's module used here. */
export interface PhononRuntime {
  PhononTTS: Pick<typeof PhononTTS, 'load'>;
}

export interface PhononOptions {
  device: 'webgpu' | 'wasm';
  /** Loaded with the model; other voices load when they are first used. */
  voice: string;
  speed: number;
  /** The worker to run the model in; it wraps the runtime's own. */
  workerUrl: string;
  /** Size of the weights, from the staged manifest. */
  modelBytes: number;
  onProgress?: (loaded: number, total: number) => void;
  /** Injectable for tests. */
  importRuntime?: (url: string) => Promise<PhononRuntime>;
  random?: () => number;
}

export interface PhononAudio {
  audio: Float32Array;
  sampling_rate: number;
  /** The passage holds nothing to read aloud, so silence is the right result. */
  silent?: boolean;
}

export class LocalPhonon {
  /** Characters read; the runtime does not report its own token count. */
  inputTokensProcessed = 0;
  /** Time the GPU was calculating; undefined where its clock cannot be read. */
  gpuMs: number | undefined;
  private model: PhononTTS | null = null;
  private pace = 0;

  constructor(
    private readonly root: string,
    private readonly runtime: PhononRuntime,
    private readonly options: PhononOptions
  ) {}

  async generate(
    text: string,
    { voice, speed = 1 }: { voice: string; speed?: number }
  ): Promise<PhononAudio> {
    const name = phononVoice(voice);
    const spoken = preparePhononText(text);
    if (!spoken) {
      const audio = new Float32Array(SAMPLE_RATE * SILENT_SECONDS);
      return { audio, sampling_rate: SAMPLE_RATE, silent: true };
    }
    const model = await this.start(name, speed);
    // A new seed each time, so speaking a passage again gives a new reading.
    const seed = Math.floor((this.options.random ?? Math.random)() * 2 ** 32);
    const stream = model.stream(spoken, { voice: name, seed });
    const pieces: Float32Array[] = [];
    for await (const piece of stream) pieces.push(piece);
    const audio = new Float32Array(pieces.reduce((total, piece) => total + piece.length, 0));
    let at = 0;
    for (const piece of pieces) {
      audio.set(piece, at);
      at += piece.length;
    }
    // Added by phonon.worker.ts to the runtime's own figures.
    const { gpuMs } = (await stream.done) as { gpuMs?: number };
    if (gpuMs !== undefined) this.gpuMs = (this.gpuMs ?? 0) + gpuMs;
    this.inputTokensProcessed += spoken.length;
    return { audio, sampling_rate: model.sampleRate };
  }

  /** The model at this speed, started if needed. */
  async start(voice: string, speed: number): Promise<PhononTTS> {
    const pace = paceForSpeed(speed);
    if (this.model && this.pace === pace) return this.model;
    this.model?.dispose();
    this.model = null;
    const at = (path: string): string => `${this.root}${ROOT}${path}`;
    const { device, workerUrl, modelBytes, onProgress } = this.options;
    // One WebAssembly build per device keeps the offline file list exact.
    const wasmUrl = at('runtime/wasm/phonon_tts_simd_bg.wasm');
    const threadsWasmUrl = at('runtime/wasm-threads/phonon_tts_simd_bg.wasm');
    this.model = await this.runtime.PhononTTS.load({
      lang: 'en',
      quant: 'q8',
      device: device === 'webgpu' ? 'webgpu' : 'cpu',
      cache: false,
      workerUrl,
      conditions: { duration_delta: pace },
      model: {
        weights: { q8: at('model.q8.gguf') },
        tokenizer: at('tokenizer.json'),
        config: at('config.json'),
        voices: Object.fromEntries(
          PHONON_VOICES.map(({ id }) => [
            phononVoice(id),
            at(`voices/${phononVoice(id)}.safetensors`)
          ])
        )
      },
      voices: [voice],
      wasmUrl,
      simdWasmUrl: wasmUrl,
      threadsWasmUrl,
      threadsSimdWasmUrl: threadsWasmUrl,
      onProgress: ({ file, loaded }) => {
        if (file === 'weights') onProgress?.(loaded, modelBytes);
      }
    });
    this.pace = pace;
    return this.model;
  }

  async dispose(): Promise<void> {
    this.model?.dispose();
    this.model = null;
  }
}

export async function loadLocalPhonon(root: string, options: PhononOptions): Promise<LocalPhonon> {
  const importRuntime =
    options.importRuntime ??
    ((url: string) => import(/* @vite-ignore */ url) as Promise<PhononRuntime>);
  const runtime = await importRuntime(`${root}${ROOT}runtime/index.js`);
  const engine = new LocalPhonon(root, runtime, options);
  await engine.start(phononVoice(options.voice), options.speed);
  return engine;
}
