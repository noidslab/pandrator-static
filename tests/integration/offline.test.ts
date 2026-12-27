/**
 * Offline readiness state machine (M09.5–M09.8), integration-flavored: the
 * validated-offline flag lives in IndexedDB (fake-indexeddb provides it).
 *
 * The service worker is faked at the MessageChannel boundary — replies are
 * produced by the same shapes public/sw.js sends — and the staged manifests
 * come from a fetch stub, so this exercises the real page-side logic that
 * gates the "Offline ready" indicator.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  adoptAssets,
  clearModelCache,
  getAssetEpoch,
  getOfflineSnapshot,
  getRequiredAssets,
  refreshOfflineStatus,
  subscribeOffline,
  type OfflineSnapshot
} from '../../src/lib/offline';
import { kvGet, kvSet } from '../../src/lib/storage/db';

interface FakeSwState {
  shellCached: boolean;
  /** Which URLs the fake asset cache reports as present. */
  cached: Set<string>;
  adoptFail: boolean;
}

const state: FakeSwState = { shellCached: true, cached: new Set(), adoptFail: false };
const postedMessages: Record<string, unknown>[] = [];

function installFakeNavigator(online: boolean): void {
  const fakeNavigator = {
    onLine: online,
    serviceWorker: {
      controller: {
        postMessage(message: Record<string, unknown>, ports: MessagePort[]): void {
          postedMessages.push(message);
          const reply = buildReply(message);
          ports[0]?.postMessage(reply);
        }
      },
      addEventListener: () => undefined,
      register: async () => ({})
    }
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: fakeNavigator,
    configurable: true,
    writable: true
  });
}

function buildReply(message: Record<string, unknown>): Record<string, unknown> {
  switch (message['type']) {
    case 'pandrator-status':
      return {
        ok: true,
        shellVersion: 'test',
        assetCache: 'pandrator-assets-test',
        shellCached: state.shellCached
      };
    case 'pandrator-asset-status': {
      const urls = (message['urls'] as string[]) ?? [];
      return { ok: true, cached: urls.map((url) => state.cached.has(url)) };
    }
    case 'pandrator-adopt': {
      const urls = (message['urls'] as string[]) ?? [];
      if (state.adoptFail) {
        return { ok: false, error: 'disk full' };
      }
      for (const url of urls) {
        state.cached.add(url);
      }
      return { ok: true, cached: urls, failed: [] };
    }
    case 'pandrator-clear-assets':
      state.cached.clear();
      return { ok: true, removed: 'pandrator-assets-test' };
    default:
      return { ok: false, error: `unexpected message ${String(message['type'])}` };
  }
}

const modelManifest = {
  revision: 'rev1',
  variants: ['q8'],
  files: [
    { path: 'config.json', bytes: 10, sha256: 'a'.repeat(64) },
    { path: 'tokenizer.json', bytes: 20, sha256: 'b'.repeat(64) },
    { path: 'tokenizer_config.json', bytes: 5, sha256: 'c'.repeat(64) },
    { path: 'onnx/model_quantized.onnx', bytes: 1_000, sha256: 'd'.repeat(64) },
    { path: 'ort/ort-wasm-simd-threaded.asyncify.wasm', bytes: 100, sha256: 'e'.repeat(64) },
    { path: 'ort/ort-wasm-simd-threaded.asyncify.mjs', bytes: 100, sha256: 'f'.repeat(64) },
    { path: 'voices/af_heart.bin', bytes: 500, sha256: '1'.repeat(64) }
  ]
};

const supertonicManifest = {
  revision: 'st1',
  variants: ['fp32'],
  files: [
    'unicode_indexer.json',
    'voices/F1.json',
    'onnx/duration_predictor.onnx',
    'onnx/text_encoder.onnx',
    'onnx/vector_estimator.onnx',
    'onnx/vocoder.onnx'
  ].map((path) => ({ path, bytes: 7, sha256: '2'.repeat(64) }))
};

const phononManifest = {
  revision: 'ph1',
  variants: ['q8'],
  files: [
    'config.json',
    'tokenizer.json',
    'model.q8.gguf',
    'voices/hugh.safetensors',
    'runtime/index.js',
    'runtime/wasm/phonon_tts_simd_bg.wasm'
  ].map((path) => ({ path, bytes: 7, sha256: '3'.repeat(64) }))
};

const realFetch = globalThis.fetch;

function stubFetch(): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : String(input);
    let body: unknown;
    if (url.includes('models/kokoro/MANIFEST.json')) {
      body = modelManifest;
    } else if (url.includes('models/supertonic/MANIFEST.json')) {
      body = supertonicManifest;
    } else if (url.includes('models/phonon/MANIFEST.json')) {
      body = phononManifest;
    } else if (url.endsWith('python/MANIFEST.json')) {
      body = {
        coreVersion: 'test',
        files: [{ path: 'pandrator-core.zip', bytes: 100, sha256: 'a'.repeat(64) }]
      };
    } else if (url.endsWith('runtime/MANIFEST.json')) {
      body = {
        coreVersion: 'test',
        files: [{ path: 'pyodide.asm.wasm', bytes: 100, sha256: 'a'.repeat(64) }]
      };
    } else {
      return { ok: false, status: 404, json: async () => ({}) } as Response;
    }
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body)
    } as Response;
  }) as typeof fetch;
}

let restoreNavigator: (() => void) | null = null;

beforeEach(() => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  restoreNavigator = () => {
    if (original) {
      Object.defineProperty(globalThis, 'navigator', original);
    }
  };
  state.shellCached = true;
  state.cached.clear();
  state.adoptFail = false;
  postedMessages.length = 0;
  stubFetch();
});

afterEach(() => {
  restoreNavigator?.();
  restoreNavigator = null;
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

describe('offline readiness phases (M09.8)', () => {
  it('walks pending → cached-not-validated → offline-ready', async () => {
    installFakeNavigator(true);

    // Nothing cached yet, but the manifests seed the required set.
    await refreshOfflineStatus();
    const report = getRequiredAssets();
    expect(report.urls.length).toBeGreaterThan(3);
    expect(report.manifestRevision).toBe('rev1');
    expect(report.bytes).toBe(10 + 20 + 5 + 1_000 + 100 + 100 + 500 + 100 + 100);
    expect(getOfflineSnapshot().phase).toBe('assets-pending');

    // With every required URL cached, the indicator must still stop short of
    // "Offline ready": the offline path has not been validated yet.
    for (const url of report.urls) {
      state.cached.add(url);
    }
    await refreshOfflineStatus();
    expect(getOfflineSnapshot().assetFraction).toBe(1);
    expect(getOfflineSnapshot().phase).toBe('awaiting-offline-validation');

    // A boot with the network disabled flips the validated flag and phase.
    const fake = globalThis.navigator as unknown as { onLine: boolean };
    fake.onLine = false;
    await refreshOfflineStatus(); // refreshOfflineStatus marks validation itself when offline
    const snap = getOfflineSnapshot();
    expect(snap.validatedOffline).toBe(true);
    expect(snap.phase).toBe('offline-ready');
    expect(await kvGet<boolean>('offline:validated')).toBe(true);
  });

  it('reports shell-not-cached before any asset accounting', async () => {
    installFakeNavigator(true);
    state.shellCached = false;
    await refreshOfflineStatus();
    expect(getOfflineSnapshot().phase).toBe('shell-caching');
  });

  it('adopt failure leaves the phase pending (M09.5)', async () => {
    installFakeNavigator(true);
    await refreshOfflineStatus();
    state.adoptFail = true;
    // Adoption is best-effort (the SW reply failure is swallowed) and must
    // never move the indicator toward ready while nothing was cached.
    await adoptAssets(['models/kokoro/config.json']);
    expect(state.cached.has('models/kokoro/config.json')).toBe(false);
    expect(getOfflineSnapshot().phase).toBe('assets-pending');
  });

  it('clearModelCache empties only the asset cache and reports it (M09.5)', async () => {
    installFakeNavigator(true);
    await refreshOfflineStatus();
    state.cached.add('models/kokoro/config.json');
    const epoch = getAssetEpoch();
    const removed = await clearModelCache();
    expect(getAssetEpoch()).toBe(epoch + 1);
    expect(removed).toBe('pandrator-assets-test');
    expect(state.cached.size).toBe(0);
    expect(getOfflineSnapshot().phase).toBe('assets-pending');
    // Projects (separate key) are untouched.
    await kvSet('projects:probe', 'alive');
    expect(await kvGet<string>('projects:probe')).toBe('alive');
  });

  it('subscribers receive snapshots and can unsubscribe', async () => {
    installFakeNavigator(true);
    const seen: OfflineSnapshot[] = [];
    const unsubscribe = subscribeOffline((snapshot) => seen.push(snapshot));
    expect(seen.length).toBeGreaterThan(0);
    const before = seen.length;
    unsubscribe();
    await refreshOfflineStatus();
    expect(seen.length).toBe(before);
  });

  it('an uncontrolled page keeps a non-ready phase and posts status only', async () => {
    installFakeNavigator(true);
    const fake = globalThis.navigator as unknown as {
      serviceWorker: { controller: unknown };
    };
    fake.serviceWorker.controller = null;
    await refreshOfflineStatus();
    expect(getOfflineSnapshot().phase).toBe('no-controller');
    expect(postedMessages).toHaveLength(0);
  });
});

it('shares overlapping adoption, retries failures and invalidates success after removal', async () => {
  installFakeNavigator(true);
  const config = 'models/kokoro/config.json';
  const voice = 'models/kokoro/voices/af_heart.bin';
  await Promise.all([adoptAssets([config, voice]), adoptAssets([config])]);
  const adoptions = () => postedMessages.filter((message) => message.type === 'pandrator-adopt');
  expect(adoptions()).toHaveLength(1);
  await adoptAssets([config, voice]);
  expect(adoptions()).toHaveLength(1);
  await clearModelCache();
  state.adoptFail = true;
  await adoptAssets([config]);
  expect(state.cached.has(config)).toBe(false);
  state.adoptFail = false;
  await adoptAssets([config]);
  expect(state.cached.has(config)).toBe(true);
  expect(adoptions()).toHaveLength(3);
});

it('waits for prior adoption before deleting assets', async () => {
  installFakeNavigator(true);
  const adoption = adoptAssets(['models/kokoro/config.json']);
  const removal = clearModelCache();
  await Promise.all([adoption, removal]);
  expect(state.cached.size).toBe(0);
  const operations = postedMessages.map((message) => message.type);
  expect(operations.indexOf('pandrator-adopt')).toBeLessThan(
    operations.indexOf('pandrator-clear-assets')
  );
});

it('cannot report ready when a required manifest is unavailable, and can retry', async () => {
  vi.resetModules();
  const fresh = await import('../../src/lib/offline');
  installFakeNavigator(true);
  const workingFetch = globalThis.fetch;
  globalThis.fetch = (async (input, init) =>
    String(input).includes('python/MANIFEST.json')
      ? new Response('', { status: 503 })
      : workingFetch(input, init)) as typeof fetch;
  await fresh.refreshOfflineStatus();
  for (const url of fresh.getRequiredAssets().urls) state.cached.add(url);
  await fresh.refreshOfflineStatus();
  expect(fresh.getOfflineSnapshot().phase).toBe('assets-pending');
  globalThis.fetch = workingFetch;
  await fresh.refreshOfflineStatus();
  expect(fresh.getRequiredAssets().urls).toContain('python/pandrator-core.zip');
});

it('a GPU user becomes ready without the CPU model, and still is after a reload', async () => {
  const gpu = structuredClone(modelManifest);
  gpu.variants.push('fp32');
  gpu.files.push({ path: 'onnx/model_compact.onnx', bytes: 2_000, sha256: '3'.repeat(64) });
  const stubbed = globalThis.fetch;
  globalThis.fetch = (async (input, init) =>
    String(input).includes('models/kokoro/MANIFEST.json')
      ? new Response(JSON.stringify(gpu))
      : stubbed(input, init)) as typeof fetch;
  installFakeNavigator(true);
  vi.resetModules();
  const first = await import('../../src/lib/offline');
  await first.refreshOfflineStatus();
  expect(first.getRequiredAssets().urls).toContain('models/kokoro/onnx/model_quantized.onnx');
  await first.noteModelUse('webgpu', 'af_heart');
  await first.noteRuntimeUse();
  const check = (urls: string[]): void => {
    expect(urls).toContain('models/kokoro/onnx/model_compact.onnx');
    expect(urls).not.toContain('models/kokoro/onnx/model_quantized.onnx');
  };
  check(first.getRequiredAssets().urls);
  expect(first.getOfflineSnapshot().assetFraction).toBe(1);

  vi.resetModules();
  const reloaded = await import('../../src/lib/offline');
  await reloaded.refreshOfflineStatus();
  check(reloaded.getRequiredAssets().urls);
  expect(reloaded.getOfflineSnapshot().assetFraction).toBe(1);

  // Only Supertonic from the start: no Kokoro weights are asked for.
  await kvSet('offline:modelUse', undefined);
  vi.resetModules();
  const other = await import('../../src/lib/offline');
  await other.noteModelUse('webgpu', 'st_f1');
  const urls = other.getRequiredAssets().urls;
  expect(urls).toContain('models/supertonic/onnx/vocoder.onnx');
  expect(urls).toContain('models/supertonic/MANIFEST.json');
  expect(urls).toContain('models/kokoro/ort/ort-wasm-simd-threaded.asyncify.wasm');
  expect(urls.filter((url) => url.startsWith('models/kokoro/onnx'))).toEqual([]);

  await kvSet('offline:modelUse', undefined);
  vi.resetModules();
  const third = await import('../../src/lib/offline');
  await third.noteModelUse('webgpu', 'ph_hugh');
  const phononUrls = third.getRequiredAssets().urls;
  expect(phononUrls).toContain('models/phonon/model.q8.gguf');
  expect(phononUrls).toContain('models/phonon/runtime/index.js');
  expect(phononUrls).toContain('models/phonon/MANIFEST.json');
  expect(phononUrls.filter((url) => /models\/kokoro\/(onnx|ort|voices)/.test(url))).toEqual([]);
  await kvSet('offline:modelUse', undefined);
});
