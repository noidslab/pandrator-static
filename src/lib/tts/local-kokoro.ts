/** Local assets around kokoro-js's public model/tokenizer and generation API.
 * Phonemization and text normalization remain upstream. Only voice loading and
 * the final model call are adapted; no bundled source is rewritten.
 */
import {
  env,
  RawAudio,
  Tensor,
  StyleTextToSpeech2Model,
  AutoTokenizer
} from '@huggingface/transformers';
import { KokoroTTS } from 'kokoro-js';
import { env as ortEnv } from 'onnxruntime-web';
import { GPU_MODEL_FILE } from '../assets/model-manifest';
import { createOptimizedDevice } from './webgpu/device.mjs';

type GenerateOptions = NonNullable<Parameters<KokoroTTS['generate']>[1]>;
type LoadOptions = Parameters<typeof KokoroTTS.from_pretrained>[1];
const MAX_TOKENS = 512;

export function configureLocalRuntime(root: string): void {
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.localModelPath = root;
  env.useBrowserCache = false; // The service worker owns persistent assets.
  env.useFSCache = false;
  env.backends.onnx.wasm!.wasmPaths = `${root}models/kokoro/ort/`;
}

/** Prevent upstream truncation from silently dropping narration. */
export function checkedTokenizer(tokenizer: KokoroTTS['tokenizer']): KokoroTTS['tokenizer'] {
  return new Proxy(tokenizer, {
    apply(target, thisArg, args) {
      const [text, options] = args;
      const result = Reflect.apply(target, thisArg, [text, { ...options, truncation: false }]);
      checkTokenCount(result.input_ids);
      return result;
    }
  });
}

export class SpeechInputError extends Error {
  override name = 'SpeechInputError';
}

function checkTokenCount(input: Tensor): void {
  const count = input.dims.at(-1) ?? 0;
  if (count < 1 || count > MAX_TOKENS) {
    throw new SpeechInputError(
      `Speech text produced ${count} tokens (limit ${MAX_TOKENS}). Split this segment into shorter passages; no text was truncated.`
    );
  }
}

export class LocalKokoro extends KokoroTTS {
  private readonly voiceData = new Map<string, Float32Array>();
  /** Actual model input IDs, including boundary tokens, for successful calls. */
  inputTokensProcessed = 0;
  private reportedGpuStats = false;

  constructor(
    base: KokoroTTS,
    private readonly root: string,
    private readonly releaseDevice?: () => void,
    readonly gpuOptimizations?: {
      lstmShaders: number;
      convShaders: number;
      lstmDispatches: number;
      readbackSubmits: number;
    }
  ) {
    super(base.model, checkedTokenizer(base.tokenizer));
  }

  async dispose(): Promise<void> {
    try {
      await this.model.dispose();
    } finally {
      this.releaseDevice?.();
    }
  }

  override async generate_from_ids(
    input: Tensor,
    { voice = 'af_heart', speed = 1 }: GenerateOptions = {}
  ): Promise<RawAudio> {
    checkTokenCount(input);
    if (!Object.hasOwn(this.voices, voice)) throw new Error(`Unknown voice: ${voice}`);
    let data = this.voiceData.get(voice);
    if (!data) {
      const response = await fetch(`${this.root}models/kokoro/voices/${voice}.bin`);
      if (!response.ok) throw new Error(`Voice download failed: ${voice} (${response.status})`);
      data = new Float32Array(await response.arrayBuffer());
      if (data.length !== 510 * 256) throw new Error(`Invalid voice data: ${voice}`);
      this.voiceData.set(voice, data);
    }
    // Kokoro's public generate_from_ids contract: one 256-float style row
    // indexed by phoneme count, excluding the two boundary tokens.
    const offset = 256 * Math.min(Math.max(input.dims.at(-1)! - 2, 0), 509);
    const { waveform } = await this.model({
      input_ids: input,
      style: new Tensor('float32', data.slice(offset, offset + 256), [1, 256]),
      speed: new Tensor('float32', [speed], [1])
    });
    if (this.gpuOptimizations && !this.reportedGpuStats) {
      console.debug('KOKORO_WEBGPU_OPTIMIZATIONS ' + JSON.stringify(this.gpuOptimizations));
      this.reportedGpuStats = true;
    }
    this.inputTokensProcessed += input.dims.at(-1)!;
    return new RawAudio(waveform.data as Float32Array, 24_000);
  }
}

export async function loadLocalKokoro(root: string, options: LoadOptions): Promise<LocalKokoro> {
  configureLocalRuntime(root);
  if (options?.device !== 'webgpu' || options?.dtype !== 'fp32') {
    const base = await KokoroTTS.from_pretrained('models/kokoro', options);
    return new LocalKokoro(base, root);
  }
  const gpu = (globalThis.navigator as Navigator & { gpu?: unknown }).gpu;
  if (!gpu) throw new Error('WebGPU is unavailable');
  const { device, stats } = await createOptimizedDevice(
    gpu,
    ortEnv.versions.web,
    /Firefox\//.test(navigator.userAgent)
  );
  let model: StyleTextToSpeech2Model | undefined;
  try {
    // The public Kokoro factory omits session_options, so assemble its two
    // public components to supply the owned device to the native WebGPU EP.
    const tokenizer = await AutoTokenizer.from_pretrained('models/kokoro', {
      progress_callback: options.progress_callback
    });
    model = await StyleTextToSpeech2Model.from_pretrained('models/kokoro', {
      ...options,
      device: 'webgpu',
      model_file_name: GPU_MODEL_FILE,
      session_options: { executionProviders: [{ name: 'webgpu', device }] }
    });
    return new LocalKokoro(new KokoroTTS(model, tokenizer), root, () => device.destroy(), stats);
  } catch (error) {
    try {
      await model?.dispose();
    } finally {
      device.destroy();
    }
    throw error;
  }
}
