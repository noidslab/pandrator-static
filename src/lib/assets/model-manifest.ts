/**
 * Staged TTS asset manifest helpers shared by the TTS worker and the main
 * thread (M09.2, M09.5): one versioned asset set — engine weights, ORT
 * wasm/js, voices, tokenizer, configuration — with exact byte counts for
 * download estimates and cache accounting.
 */
import { parseManifestFiles, type ManifestFile } from './manifest-files';
import type { TtsDevicePreference } from '../tts/protocol';
import { engineForVoice, phononVoice, supertonicStyle } from '../tts/voices';

export type StagedManifestFile = ManifestFile;

export interface StagedManifest {
  revision: string;
  variants: string[];
  files: StagedManifestFile[];
}

export const MODEL_ROOT = 'models/kokoro/';
export const MANIFEST_PATH = `${MODEL_ROOT}MANIFEST.json`;
/** FP32 graph whose decoder weights are stored at half precision (see scripts/compact-model.mjs). */
export const GPU_MODEL_FILE = 'model_compact';
/** Second, optional engine; it shares Kokoro's staged ONNX Runtime files. */
export const SUPERTONIC_ROOT = 'models/supertonic/';
export const SUPERTONIC_MANIFEST_PATH = `${SUPERTONIC_ROOT}MANIFEST.json`;
/** Third, optional engine; it brings its own runtime. */
export const PHONON_ROOT = 'models/phonon/';
export const PHONON_MANIFEST_PATH = `${PHONON_ROOT}MANIFEST.json`;
/** Preview voice the UI falls back to (ImportStep, GenerateStep default). */
export const DEFAULT_VOICE = 'af_heart';

export function parseStagedManifest(raw: unknown): StagedManifest {
  const manifest = raw as StagedManifest;
  if (
    !manifest ||
    typeof manifest.revision !== 'string' ||
    manifest.revision.trim().length === 0 ||
    !Array.isArray(manifest.variants) ||
    !Array.isArray(manifest.files) ||
    manifest.variants.length === 0 ||
    manifest.variants.some((variant) => !['q8', 'fp32'].includes(variant)) ||
    new Set(manifest.variants).size !== manifest.variants.length
  ) {
    throw new Error('TTS manifest is malformed');
  }
  return {
    revision: manifest.revision,
    variants: [...manifest.variants],
    files: parseManifestFiles(manifest.files)
  };
}

export async function loadStagedManifest(
  fetchImpl: typeof fetch = fetch,
  path = MANIFEST_PATH
): Promise<StagedManifest> {
  const response = await fetchImpl(path);
  if (!response.ok) {
    throw new Error(`TTS manifest missing (${response.status}) — run assets:prepare`);
  }
  return parseStagedManifest(await response.json());
}

/**
 * Every file the selected device + voice can need, from the complete staged
 * set: config, tokenizer, the device ORT pair, the device weight, and the
 * voice bin. Cached as one unit (M09.2). Paths are manifest-relative (bare),
 * matching the staged manifest's `files[].path`.
 */
export function requiredAssetPaths(
  manifest: StagedManifest,
  device: TtsDevicePreference,
  voice: string
): string[] {
  if (!/^[a-z][a-z0-9_]*$/.test(voice)) throw new Error(`Invalid voice: ${voice}`);
  const variant = device === 'webgpu' ? 'fp32' : 'q8';
  if (!manifest.variants.includes(variant)) throw new Error(`Model variant not staged: ${variant}`);
  const weight = device === 'webgpu' ? `onnx/${GPU_MODEL_FILE}.onnx` : 'onnx/model_quantized.onnx';
  const wanted = new Set([
    'config.json',
    'tokenizer.json',
    'tokenizer_config.json',
    weight,
    `voices/${voice}.bin`,
    ...RUNTIME_FILES
  ]);
  for (const path of wanted) findFile(manifest, path);
  return [...wanted];
}

/**
 * Kokoro and Supertonic run on this one staged runtime pair. The pinned native WebGPU
 * build uses the Asyncify pair for GPU and CPU alike.
 */
const RUNTIME_FILES = [
  'ort/ort-wasm-simd-threaded.asyncify.wasm',
  'ort/ort-wasm-simd-threaded.asyncify.mjs'
];

function findFile(manifest: StagedManifest, path: string): StagedManifestFile {
  const file = manifest.files.find((entry) => entry.path === path);
  if (!file) throw new Error(`Required asset missing from manifest: ${path}`);
  return file;
}

export interface EngineManifests {
  kokoro: StagedManifest;
  /** Null unless the voice belongs to it. */
  supertonic: StagedManifest | null;
  phonon: StagedManifest | null;
}

/** The manifests needed to speak with one voice. */
export async function loadManifestsFor(
  voice: string,
  load: (path: string) => Promise<StagedManifest>
): Promise<EngineManifests> {
  const engine = engineForVoice(voice);
  const [kokoro, supertonic, phonon] = await Promise.all([
    load(MANIFEST_PATH),
    engine === 'supertonic' ? load(SUPERTONIC_MANIFEST_PATH) : null,
    engine === 'phonon' ? load(PHONON_MANIFEST_PATH) : null
  ]);
  return { kokoro, supertonic, phonon };
}

/** Whether the weights a voice needs on the GPU are part of this build. */
export function hasGpuWeights({ kokoro, supertonic, phonon }: EngineManifests): boolean {
  // Phonon runs the same 8-bit weights on the GPU and the CPU.
  return phonon ? phonon.variants.includes('q8') : (supertonic ?? kokoro).variants.includes('fp32');
}

/**
 * Phonon's runtime: all its scripts, and the WebAssembly the device uses. The
 * GPU path only prepares text with it. The CPU path uses threads where the page
 * may have them and falls back to the single-threaded build.
 */
function phononRuntime(manifest: StagedManifest, device: TtsDevicePreference): string[] {
  return [
    ...manifest.files
      .map(({ path }) => path)
      .filter((path) => path.startsWith('runtime/') && path.endsWith('.js')),
    'runtime/wasm/phonon_tts_simd_bg.wasm',
    ...(device === 'wasm' ? ['runtime/wasm-threads/phonon_tts_simd_bg.wasm'] : [])
  ];
}

/**
 * Every model file one voice needs on one device, for any engine, with
 * paths relative to the deployment base.
 */
export function requiredModelFiles(
  manifests: EngineManifests,
  device: TtsDevicePreference,
  voice: string
): StagedManifestFile[] {
  const at = (root: string, manifest: StagedManifest, paths: string[]): StagedManifestFile[] =>
    paths.map((path) => ({ ...findFile(manifest, path), path: `${root}${path}` }));
  const engine = engineForVoice(voice);
  if (engine === 'kokoro') {
    return at(MODEL_ROOT, manifests.kokoro, requiredAssetPaths(manifests.kokoro, device, voice));
  }
  if (engine === 'phonon') {
    if (!manifests.phonon) throw new Error('Phonon voices are not part of this build');
    return at(PHONON_ROOT, manifests.phonon, [
      'config.json',
      'tokenizer.json',
      'model.q8.gguf',
      `voices/${phononVoice(voice)}.safetensors`,
      ...phononRuntime(manifests.phonon, device)
    ]);
  }
  if (!manifests.supertonic) throw new Error('Supertonic voices are not part of this build');
  return [
    ...at(SUPERTONIC_ROOT, manifests.supertonic, [
      'unicode_indexer.json',
      `voices/${supertonicStyle(voice)}.json`,
      'onnx/duration_predictor.onnx',
      'onnx/text_encoder.onnx',
      'onnx/vector_estimator.onnx',
      'onnx/vocoder.onnx'
    ]),
    ...at(MODEL_ROOT, manifests.kokoro, RUNTIME_FILES)
  ];
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) {
    return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
  }
  if (bytes >= 1_000_000) {
    return `${(bytes / 1_000_000).toFixed(0)} MB`;
  }
  if (bytes >= 1_000) {
    return `${(bytes / 1_000).toFixed(0)} kB`;
  }
  return `${bytes} B`;
}
