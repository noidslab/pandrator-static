/**
 * Staged TTS asset manifest helpers (M09.2, M09.5).
 */
import { describe, expect, it } from 'vitest';
import {
  MANIFEST_PATH,
  MODEL_ROOT,
  formatBytes,
  hasGpuWeights,
  parseStagedManifest,
  requiredAssetPaths,
  requiredModelFiles
} from '../../src/lib/assets/model-manifest';

const manifest = parseStagedManifest({
  revision: 'abc123',
  variants: ['q8', 'fp32'],
  files: [
    { path: 'config.json', bytes: 100, sha256: 'a'.repeat(64) },
    { path: 'tokenizer.json', bytes: 200, sha256: 'b'.repeat(64) },
    { path: 'tokenizer_config.json', bytes: 50, sha256: 'c'.repeat(64) },
    { path: 'onnx/model_quantized.onnx', bytes: 87_000_000, sha256: 'd'.repeat(64) },
    { path: 'onnx/model_compact.onnx', bytes: 310_000_000, sha256: 'e'.repeat(64) },
    { path: 'ort/ort-wasm-simd-threaded.wasm', bytes: 10_000, sha256: 'f'.repeat(64) },
    { path: 'ort/ort-wasm-simd-threaded.mjs', bytes: 40_000, sha256: 'a'.repeat(63) + '1' },
    {
      path: 'ort/ort-wasm-simd-threaded.asyncify.wasm',
      bytes: 11_000,
      sha256: 'a'.repeat(63) + '2'
    },
    {
      path: 'ort/ort-wasm-simd-threaded.asyncify.mjs',
      bytes: 41_000,
      sha256: 'a'.repeat(63) + '3'
    },
    { path: 'voices/af_heart.bin', bytes: 30_000_000, sha256: 'a'.repeat(63) + '4' },
    { path: 'voices/am_michael.bin', bytes: 30_000_000, sha256: 'a'.repeat(63) + '5' }
  ]
});

describe('staged manifest helpers', () => {
  it('rejects malformed manifests', () => {
    expect(() => parseStagedManifest({ revision: 1, variants: [], files: [] })).toThrow(
      /malformed/
    );
    expect(() => parseStagedManifest(null)).toThrow(/malformed/);
  });

  it('selects the WASM floor without fp32 or unused voices (M09.5)', () => {
    const paths = requiredAssetPaths(manifest, 'wasm', 'af_heart');
    expect(paths).toContain('onnx/model_quantized.onnx');
    expect(paths).toContain('ort/ort-wasm-simd-threaded.asyncify.wasm');
    expect(paths).toContain('voices/af_heart.bin');
    expect(paths).not.toContain('onnx/model_compact.onnx');
    expect(paths).not.toContain('ort/ort-wasm-simd-threaded.wasm');
    expect(paths).not.toContain('voices/am_michael.bin');
    expect(paths).not.toContain(MANIFEST_PATH.slice(MODEL_ROOT.length)); // manifest not a file entry
  });

  it('selects fp32 + Asyncify ORT for WebGPU', () => {
    const paths = requiredAssetPaths(manifest, 'webgpu', 'af_heart');
    expect(paths).toContain('onnx/model_compact.onnx');
    expect(paths).toContain('ort/ort-wasm-simd-threaded.asyncify.wasm');
    expect(paths).not.toContain('onnx/model_quantized.onnx');
  });

  it('computes required bytes for the selection (M09.5)', () => {
    const files = requiredModelFiles(
      { kokoro: manifest, supertonic: null, phonon: null },
      'wasm',
      'af_heart'
    );
    expect(files.reduce((total, file) => total + file.bytes, 0)).toBe(
      100 + 200 + 50 + 87_000_000 + 11_000 + 41_000 + 30_000_000
    );
  });

  it('lists files as base-relative URLs', () => {
    const files = requiredModelFiles(
      { kokoro: manifest, supertonic: null, phonon: null },
      'wasm',
      'af_heart'
    );
    expect(files.map((file) => file.path)).toContain(`${MODEL_ROOT}config.json`);
  });

  it('gives a Supertonic voice its own weights and the shared runtime, never Kokoro weights', () => {
    const names = [
      'unicode_indexer.json',
      'voices/F1.json',
      'voices/M2.json',
      'onnx/duration_predictor.onnx',
      'onnx/text_encoder.onnx',
      'onnx/vector_estimator.onnx',
      'onnx/vocoder.onnx',
      'LICENSE.txt'
    ];
    const supertonic = parseStagedManifest({
      revision: 'def456',
      variants: ['fp32'],
      files: names.map((path) => ({ path, bytes: 1, sha256: 'b'.repeat(64) }))
    });
    const paths = requiredModelFiles(
      { kokoro: manifest, supertonic, phonon: null },
      'webgpu',
      'st_m2'
    ).map((file) => file.path);
    expect(paths).toContain('models/supertonic/voices/M2.json');
    expect(paths).toContain('models/supertonic/onnx/vocoder.onnx');
    expect(paths).toContain('models/kokoro/ort/ort-wasm-simd-threaded.asyncify.wasm');
    expect(paths).not.toContain('models/supertonic/voices/F1.json');
    expect(paths.filter((path) => path.startsWith('models/kokoro/onnx'))).toEqual([]);
    expect(() =>
      requiredModelFiles({ kokoro: manifest, supertonic: null, phonon: null }, 'webgpu', 'st_m2')
    ).toThrow('not part of this build');
    expect(() =>
      requiredModelFiles({ kokoro: manifest, supertonic, phonon: null }, 'webgpu', 'st_../x')
    ).toThrow('Unknown voice');
  });

  it('gives a Phonon voice its own weights and runtime, and nothing of Kokoro', () => {
    const phonon = parseStagedManifest({
      revision: 'ph1',
      variants: ['q8'],
      files: [
        'config.json',
        'tokenizer.json',
        'model.q8.gguf',
        'LICENSE.txt',
        'voices/hugh.safetensors',
        'voices/delia.safetensors',
        'runtime/index.js',
        'runtime/gpu/engine.js',
        'runtime/wasm/phonon_tts_simd_bg.wasm',
        'runtime/wasm-threads/phonon_tts_simd_bg.wasm'
      ].map((path) => ({ path, bytes: 1, sha256: 'c'.repeat(64) }))
    });
    const manifests = { kokoro: manifest, supertonic: null, phonon };
    const paths = (device: 'webgpu' | 'wasm'): string[] =>
      requiredModelFiles(manifests, device, 'ph_hugh').map((file) => file.path);
    const threads = 'models/phonon/runtime/wasm-threads/phonon_tts_simd_bg.wasm';
    expect(paths('webgpu')).toEqual(
      expect.arrayContaining([
        'models/phonon/model.q8.gguf',
        'models/phonon/voices/hugh.safetensors',
        'models/phonon/runtime/gpu/engine.js',
        'models/phonon/runtime/wasm/phonon_tts_simd_bg.wasm'
      ])
    );
    expect(paths('webgpu')).not.toContain(threads);
    expect(paths('wasm')).toContain(threads);
    expect(paths('wasm')).not.toContain('models/phonon/voices/delia.safetensors');
    expect(paths('wasm').filter((path) => !path.startsWith('models/phonon/'))).toEqual([]);
    expect(hasGpuWeights(manifests)).toBe(true);
    expect(() => requiredModelFiles(manifests, 'wasm', 'ph_nobody')).toThrow('Unknown voice');
    expect(() => requiredModelFiles({ ...manifests, phonon: null }, 'wasm', 'ph_hugh')).toThrow(
      'not part of this build'
    );
  });

  it('formats byte counts for progress labels', () => {
    expect(formatBytes(500)).toBe('500 B');
    expect(formatBytes(42_000)).toBe('42 kB');
    expect(formatBytes(380_000_000)).toBe('380 MB');
    expect(formatBytes(2_500_000_000)).toBe('2.50 GB');
  });
});

it.each([
  { path: '../escape', bytes: 1, sha256: 'a'.repeat(64) },
  { path: '/absolute', bytes: 1, sha256: 'a'.repeat(64) },
  { path: 'https://elsewhere/model', bytes: 1, sha256: 'a'.repeat(64) },
  { path: 'onnx/model?other', bytes: 1, sha256: 'a'.repeat(64) },
  { path: 'model', bytes: -1, sha256: 'a'.repeat(64) },
  { path: 'model', bytes: 1.5, sha256: 'a'.repeat(64) },
  { path: 'model', bytes: 1, sha256: 'invalid' }
])('rejects malformed file inventory entries: %j', (file) => {
  expect(() => parseStagedManifest({ ...manifest, files: [file] })).toThrow(/malformed/);
});

it('rejects duplicates, unsupported variants and missing required assets', () => {
  expect(() =>
    parseStagedManifest({ ...manifest, files: [manifest.files[0], manifest.files[0]] })
  ).toThrow(/duplicated/);
  expect(() => parseStagedManifest({ ...manifest, variants: ['unexpected'] })).toThrow(/malformed/);
  const incomplete = {
    ...manifest,
    files: manifest.files.filter((f) => f.path !== 'tokenizer.json')
  };
  expect(() => requiredAssetPaths(incomplete, 'wasm', 'af_heart')).toThrow('tokenizer.json');
  expect(() => requiredAssetPaths(manifest, 'wasm', '../escape')).toThrow('Invalid voice');
  expect(() => requiredAssetPaths(manifest, 'wasm', 'missing')).toThrow('voices/missing.bin');
});
