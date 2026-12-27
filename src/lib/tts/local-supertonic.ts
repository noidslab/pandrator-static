/**
 * Supertonic 3 on ONNX Runtime Web.
 *
 * Four small models run in turn: how long the passage lasts, what the text
 * means to the voice, a few refinement steps from noise to compressed audio,
 * and the decoder. Tensors stay on the GPU between the last three. The call
 * sequence follows the reference implementation (Supertone Inc., MIT). The
 * weights are licensed separately; see models/supertonic/LICENSE.txt.
 */
import { env, InferenceSession, Tensor } from 'onnxruntime-web';
import { resample } from './resample';
import { prepareSupertonicText, splitForSupertonic } from './supertonic-text';
import { supertonicStyle } from './voices';
import { createOptimizedDevice } from './webgpu/device.mjs';

const ROOT = 'models/supertonic/';
/** Fixed properties of the pinned model revision. */
const MODEL_RATE = 44_100;
const LATENT_SAMPLES = 512 * 6;
const LATENT_CHANNELS = 24 * 6;
/** Refinement steps; the upstream default for this version. */
const STEPS = 8;
/** Matches Kokoro, so one book can use either engine. */
const OUTPUT_RATE = 24_000;
/** Lifts the voices close to Kokoro's level. */
const GAIN = 1.3;
/** A passage whose loudest peak would clip at that gain gets a little less. */
const MAX_PEAK = 0.99;
/** Pause between the pieces of a passage too long for one call. */
const PART_GAP_SECONDS = 0.3;
/** Bounds GPU memory; the client batches passages to the same size. */
const MAX_BATCH = 4;
const MODELS = ['duration_predictor', 'text_encoder', 'vector_estimator', 'vocoder'] as const;

type ModelName = (typeof MODELS)[number];

interface Style {
  ttl: Tensor;
  dp: Tensor;
}

export interface SupertonicAudio {
  audio: Float32Array;
  sampling_rate: number;
  note?: string;
  /** The passage holds nothing to read aloud, so silence is the right result. */
  silent?: boolean;
}

export interface SupertonicOptions {
  device: 'webgpu' | 'wasm';
  /** Exact byte length per file, from the staged manifest. */
  sizeOf: (path: string) => number;
  onProgress?: (loaded: number, total: number) => void;
  /** Injectable for tests; the refinement starts from random noise. */
  random?: () => number;
}

async function fetchChecked(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Voice model download failed: ${url} (${response.status})`);
  return response;
}

async function downloadExact(
  url: string,
  bytes: number,
  onBytes: (count: number) => void
): Promise<Uint8Array> {
  const response = await fetchChecked(url);
  const data = new Uint8Array(bytes);
  let at = 0;
  const reader = response.body!.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > bytes) throw new Error(`Voice model is larger than expected: ${url}`);
    data.set(value, at);
    at += value.length;
    onBytes(value.length);
  }
  if (at !== bytes) throw new Error(`Voice model download is incomplete: ${url}`);
  return data;
}

function gaussian(length: number, random: () => number): Float32Array {
  const noise = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const radius = Math.sqrt(-2 * Math.log(Math.max(1e-4, random())));
    noise[i] = radius * Math.cos(2 * Math.PI * random());
  }
  return noise;
}

function floats(data: Float32Array | number[], dims: number[]): Tensor {
  return new Tensor('float32', data, dims);
}

/** 1 where a passage has content, 0 where it is only padded to the longest one. */
function maskFor(lengths: number[], longest: number): Tensor {
  const mask = new Float32Array(lengths.length * longest);
  lengths.forEach((length, row) => mask.fill(1, row * longest, row * longest + length));
  return floats(mask, [lengths.length, 1, longest]);
}

function repeat(tensor: Tensor, count: number): Tensor {
  if (count === 1) return tensor;
  const one = tensor.data as Float32Array;
  const all = new Float32Array(one.length * count);
  for (let i = 0; i < count; i += 1) all.set(one, i * one.length);
  return floats(all, [count, ...tensor.dims.slice(1)]);
}

export class LocalSupertonic {
  private readonly styles = new Map<string, Style>();
  /** Characters read, including the language markers; the model's real input length. */
  inputTokensProcessed = 0;

  constructor(
    private readonly root: string,
    private readonly sessions: Record<ModelName, InferenceSession>,
    private readonly characterIds: number[],
    private readonly random: () => number,
    private readonly releaseDevice?: () => void
  ) {}

  async generate(
    text: string,
    options: { voice: string; speed?: number }
  ): Promise<SupertonicAudio> {
    return (await this.generateAll([text], options))[0];
  }

  /** Speak several passages in shared GPU passes; results keep their order. */
  async generateAll(
    texts: string[],
    { voice, speed = 1 }: { voice: string; speed?: number }
  ): Promise<SupertonicAudio[]> {
    const style = await this.loadStyle(voice);
    const supports = (code: number): boolean => (this.characterIds[code] ?? -1) >= 0;
    const passages = texts.map((text) => {
      const prepared = prepareSupertonicText(text, supports);
      return { ...prepared, parts: splitForSupertonic(prepared.text) };
    });
    const parts = passages.flatMap((passage) => passage.parts);
    const spoken: Float32Array[] = [];
    for (let at = 0; at < parts.length; at += MAX_BATCH) {
      spoken.push(...(await this.speak(parts.slice(at, at + MAX_BATCH), style, speed)));
    }
    return passages.map((passage) =>
      this.assemble(spoken.splice(0, passage.parts.length), passage.skipped)
    );
  }

  /** Join the pieces of one passage at the book's sample rate. */
  private assemble(spoken: Float32Array[], skipped: number): SupertonicAudio {
    const note = skipped ? `${skipped} characters this voice cannot read were skipped` : undefined;
    const parts: Float32Array[] = [];
    for (const part of spoken) {
      if (parts.length > 0) parts.push(new Float32Array(MODEL_RATE * PART_GAP_SECONDS));
      parts.push(part);
    }
    // Nothing to read aloud, such as a row of asterisks between two scenes.
    const silent = parts.length === 0;
    if (silent) parts.push(new Float32Array(MODEL_RATE * PART_GAP_SECONDS));
    const joined = new Float32Array(parts.reduce((total, part) => total + part.length, 0));
    let at = 0;
    for (const part of parts) {
      joined.set(part, at);
      at += part.length;
    }
    const audio = resample(joined, MODEL_RATE, OUTPUT_RATE);
    const peak = audio.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
    const gain = Math.min(GAIN, MAX_PEAK / Math.max(peak, 1e-6));
    for (let i = 0; i < audio.length; i += 1) audio[i] *= gain;
    return {
      audio,
      sampling_rate: OUTPUT_RATE,
      ...(note ? { note } : {}),
      ...(silent ? { silent } : {})
    };
  }

  private async speak(texts: string[], style: Style, speed: number): Promise<Float32Array[]> {
    const batch = texts.length;
    const marked = texts.map((text) => `<en>${text}</en>`);
    const lengths = marked.map((text) => text.length);
    const longest = Math.max(...lengths);
    const ids = new BigInt64Array(batch * longest);
    marked.forEach((text, row) => {
      for (let i = 0; i < text.length; i += 1) {
        ids[row * longest + i] = BigInt(this.characterIds[text.charCodeAt(i)]);
      }
    });
    const text_ids = new Tensor('int64', ids, [batch, longest]);
    const text_mask = maskFor(lengths, longest);
    const { duration } = await this.sessions.duration_predictor.run({
      text_ids,
      text_mask,
      style_dp: repeat(style.dp, batch)
    });
    const samples = Array.from(duration.data as Float32Array, (seconds) => {
      if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new Error(`model returned an invalid duration: ${seconds}`);
      }
      return Math.max(1, Math.floor((seconds / speed) * MODEL_RATE));
    });
    const frames = samples.map((count) => Math.ceil(count / LATENT_SAMPLES));
    const mostFrames = Math.max(...frames);
    const latent_mask = maskFor(frames, mostFrames);
    const noise = gaussian(batch * LATENT_CHANNELS * mostFrames, this.random);
    for (let i = 0; i < noise.length; i += 1) {
      const row = Math.floor(i / (LATENT_CHANNELS * mostFrames));
      if (i % mostFrames >= frames[row]) noise[i] = 0;
    }
    const style_ttl = repeat(style.ttl, batch);
    const { text_emb } = await this.sessions.text_encoder.run({ text_ids, text_mask, style_ttl });
    const total_step = floats(new Array(batch).fill(STEPS), [batch]);
    let latent = floats(noise, [batch, LATENT_CHANNELS, mostFrames]);
    try {
      for (let step = 0; step < STEPS; step += 1) {
        const { denoised_latent } = await this.sessions.vector_estimator.run({
          noisy_latent: latent,
          text_emb,
          style_ttl,
          latent_mask,
          text_mask,
          current_step: floats(new Array(batch).fill(step), [batch]),
          total_step
        });
        latent.dispose();
        latent = denoised_latent as Tensor;
      }
      const { wav_tts } = await this.sessions.vocoder.run({ latent });
      const wav = wav_tts.data as Float32Array;
      const stride = wav.length / batch;
      this.inputTokensProcessed += lengths.reduce((a, b) => a + b, 0);
      return samples.map((count, row) => wav.slice(row * stride, row * stride + count));
    } finally {
      latent.dispose();
      text_emb.dispose();
    }
  }

  private async loadStyle(voice: string): Promise<Style> {
    const known = this.styles.get(voice);
    if (known) return known;
    const url = `${this.root}${ROOT}voices/${supertonicStyle(voice)}.json`;
    const raw = (await (await fetchChecked(url)).json()) as Record<string, { data: number[][][] }>;
    const read = (key: string, dims: number[]): Tensor => {
      const data = Float32Array.from(raw[key].data.flat(2));
      if (data.length !== dims[1] * dims[2]) throw new Error(`Invalid voice data: ${voice}`);
      return floats(data, dims);
    };
    const style = { ttl: read('style_ttl', [1, 50, 256]), dp: read('style_dp', [1, 8, 16]) };
    this.styles.set(voice, style);
    return style;
  }

  async dispose(): Promise<void> {
    try {
      await Promise.all(Object.values(this.sessions).map((session) => session.release()));
    } finally {
      this.releaseDevice?.();
    }
  }
}

export async function loadLocalSupertonic(
  root: string,
  options: SupertonicOptions
): Promise<LocalSupertonic> {
  // Both engines share one staged copy of the runtime.
  env.wasm.wasmPaths = `${root}models/kokoro/ort/`;
  const paths = MODELS.map((name) => `onnx/${name}.onnx`);
  const total = paths.reduce((sum, path) => sum + options.sizeOf(path), 0);
  let loaded = 0;
  const downloads = paths.map((path) =>
    downloadExact(`${root}${ROOT}${path}`, options.sizeOf(path), (count) => {
      loaded += count;
      options.onProgress?.(loaded, total);
    })
  );
  // A failed download is reported by the loop below; the others must not
  // surface as unhandled rejections meanwhile.
  for (const download of downloads) void download.catch(() => undefined);

  let device: GPUDeviceLike | undefined;
  const sessions: Partial<Record<ModelName, InferenceSession>> = {};
  try {
    if (options.device === 'webgpu') {
      const gpu = (globalThis.navigator as Navigator & { gpu?: unknown }).gpu;
      if (!gpu) throw new Error('WebGPU is unavailable');
      ({ device } = await createOptimizedDevice(
        gpu,
        env.versions.web,
        /Firefox\//.test(navigator.userAgent)
      ));
    }
    const characterIds = (await (
      await fetchChecked(`${root}${ROOT}unicode_indexer.json`)
    ).json()) as number[];
    for (const [index, name] of MODELS.entries()) {
      const keepOnGpu = device && (name === 'text_encoder' || name === 'vector_estimator');
      sessions[name] = await InferenceSession.create(await downloads[index], {
        executionProviders: device
          ? [{ name: 'webgpu', device } as InferenceSession.ExecutionProviderConfig]
          : ['wasm'],
        ...(keepOnGpu ? { preferredOutputLocation: 'gpu-buffer' as const } : {})
      });
    }
    return new LocalSupertonic(
      root,
      sessions as Record<ModelName, InferenceSession>,
      characterIds,
      options.random ?? Math.random,
      device ? () => device?.destroy() : undefined
    );
  } catch (error) {
    await Promise.allSettled(Object.values(sessions).map((session) => session.release()));
    device?.destroy();
    throw error;
  }
}

interface GPUDeviceLike {
  destroy(): void;
}
