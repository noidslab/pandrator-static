import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { stampCacheVersions } from '../../scripts/cache-versions.mjs';

const SOURCE = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');

/** Execute the shipped worker script against a small CacheStorage substitute.
 * Browser e2e separately covers real storage, offline loading and activation. */
function harness() {
  const stores = new Map<string, Map<string, Response>>();
  const requests: string[] = [];
  let failShell = false;
  let redirectIndex = false;
  let claims = 0;
  /** When set, cache writes finish only after this promise. */
  let slowWrites: Promise<void> | null = null;
  let failWrites = false;
  const network = async (raw: Request | URL | string) => {
    const url = raw instanceof Request ? raw.url : String(raw);
    requests.push(url);
    if (url.endsWith('precache-manifest.json')) {
      return new Response(JSON.stringify(['./assets/app-v1.js']));
    }
    if (redirectIndex && url.endsWith('/index.html'))
      return Object.defineProperty(new Response('the page'), 'redirected', { value: true });
    if (failShell && url.includes('/assets/')) throw new Error('missing chunk');
    return new Response(`network:${url}`);
  };
  function worker(python: string, scope = 'https://site.test/books/') {
    const key = (raw: Request | URL | string) =>
      new URL(raw instanceof Request ? raw.url : String(raw), scope).href;
    const caches = {
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
      open: async (name: string) => {
        if (!stores.has(name)) stores.set(name, new Map());
        const data = stores.get(name)!;
        const put = async (raw: Request | URL | string, response: Response) => {
          if (slowWrites) await slowWrites;
          if (failWrites) throw new Error('QuotaExceededError');
          if (response.redirected) throw new Error('a redirected page cannot be opened');
          data.set(key(raw), response.clone());
        };
        const add = async (raw: Request | URL | string) => {
          await put(raw, await network(raw));
        };
        return {
          match: async (raw: Request | URL | string) => data.get(key(raw))?.clone(),
          put,
          add,
          addAll: async (urls: Request[]) => {
            for (const url of urls) await add(url);
          }
        };
      }
    };
    const listeners = new Map<string, (event: Record<string, unknown>) => void>();
    const source = SOURCE.replaceAll('__PANDRATOR_SW_VERSION__', 'shell-v1')
      .replaceAll('__PANDRATOR_MODEL_VERSION__', 'model-v1')
      .replaceAll('__PANDRATOR_SUPERTONIC_VERSION__', 'supertonic-v1')
      .replaceAll('__PANDRATOR_PHONON_VERSION__', 'phonon-v1')
      .replaceAll('__PANDRATOR_PYTHON_VERSION__', python)
      .replaceAll('__PANDRATOR_RUNTIME_VERSION__', 'runtime-v1');
    runInNewContext(source, {
      URL,
      Request,
      Response,
      caches,
      fetch: network,
      self: {
        registration: { scope },
        location: new URL(scope),
        clients: {
          claim: async () => {
            claims += 1;
          }
        },
        addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) =>
          listeners.set(type, fn)
      }
    });
    const background: Promise<unknown>[] = [];
    async function dispatch(type: string, fields: Record<string, unknown> = {}) {
      let result: Promise<unknown> = Promise.resolve();
      listeners.get(type)!({
        ...fields,
        waitUntil: (value: Promise<unknown>) => {
          if (type === 'fetch') background.push(value);
          else result = value;
        },
        respondWith: (value: Promise<unknown>) => {
          result = value;
        }
      });
      return result;
    }
    const respond = (path: string, method = 'GET') =>
      dispatch('fetch', {
        request: new Request(new URL(path, scope), { method })
      }) as Promise<Response>;
    return {
      dispatch,
      respond,
      get: async (path: string, method = 'GET') => {
        const response = await respond(path, method);
        await Promise.all(background);
        return response;
      }
    };
  }
  return {
    worker,
    stores,
    requests,
    claims: () => claims,
    holdWrites: () => {
      let release!: () => void;
      slowWrites = new Promise((resolve) => (release = resolve));
      return release;
    },
    rejectWrites: () => {
      failWrites = true;
    },
    redirectIndex: () => {
      redirectIndex = true;
    },
    failInstall: () => {
      failShell = true;
    }
  };
}

describe('service-worker asset versions', () => {
  it('updates Python without discarding model/runtime caches or another deployment', async () => {
    const h = harness();
    const old = h.worker('python-v1');
    await old.dispatch('install');
    await old.dispatch('activate');
    await old.get('python/pandrator-core.zip');
    await old.get('models/kokoro/onnx/model.onnx');
    await old.get('runtime/pyodide.asm.wasm');
    const other = h.worker('python-other', 'https://site.test/other/');
    await other.get('python/pandrator-core.zip');
    const updated = h.worker('python-v2');
    await updated.dispatch('install');
    // Installation cannot remove files used by the active worker.
    expect([...h.stores.keys()].some((key) => key.endsWith('python-v1'))).toBe(true);
    await updated.dispatch('activate');
    expect([...h.stores.keys()].some((key) => key.endsWith('python-v1'))).toBe(false);
    expect([...h.stores.keys()].some((key) => key.endsWith('python-other'))).toBe(true);
    const before = h.requests.length;
    await updated.get('models/kokoro/onnx/model.onnx');
    await updated.get('runtime/pyodide.asm.wasm');
    await updated.get('models/kokoro/onnx/model.onnx', 'HEAD');
    expect(h.requests).toHaveLength(before);
    await updated.get('python/pandrator-core.zip');
    expect(h.requests).toHaveLength(before + 1);
  });

  it('answers before the copy is saved and shares one download between workers', async () => {
    const h = harness();
    const sw = h.worker('v1');
    const release = h.holdWrites();
    const first = await sw.respond('models/kokoro/onnx/model_compact.onnx');
    expect(await first.text()).toContain('network:');
    const second = sw.respond('models/kokoro/onnx/model_compact.onnx');
    release();
    expect(await (await second).text()).toContain('network:');
    expect(h.requests.filter((url) => url.endsWith('.onnx'))).toHaveLength(1);
  });

  it('serves the page even when the copy cannot be saved', async () => {
    const h = harness();
    h.rejectWrites();
    const response = await h.worker('v1').get('models/kokoro/onnx/model_compact.onnx');
    expect(await response.text()).toContain('network:');
  });

  it('takes over first-visit pages on activation', async () => {
    const h = harness();
    await h.worker('v1').dispatch('activate');
    expect(h.claims()).toBe(1);
  });

  it('saves a page that can be opened offline from hosts that redirect index.html', async () => {
    const h = harness();
    h.redirectIndex();
    await h.worker('v1').dispatch('install');
    const [shell] = [...h.stores.values()];
    expect(await shell.get('https://site.test/books/index.html')?.text()).toBe('the page');
  });

  it('rejects installation when a required shell chunk is missing', async () => {
    const h = harness();
    h.failInstall();
    await expect(h.worker('v1').dispatch('install')).rejects.toThrow('missing chunk');
  });
});

it('build stamps change for Python-only updates while retaining model/runtime versions', () => {
  const inputs = {
    shell: 'same shell',
    model: 'same model',
    supertonic: 'same voices',
    phonon: 'same small model',
    python: 'core v1',
    runtime: 'same interpreter'
  };
  const first = stampCacheVersions(SOURCE, inputs);
  const second = stampCacheVersions(SOURCE, { ...inputs, python: 'core v2' });
  expect(first).not.toBe(second);
  const version = (source: string, name: string) =>
    source.match(new RegExp(`${name}: '([^']+)'`))?.[1];
  expect(version(first, 'python')).not.toBe(version(second, 'python'));
  expect(version(first, 'model')).toBe(version(second, 'model'));
  expect(version(first, 'runtime')).toBe(version(second, 'runtime'));
  expect(first).not.toContain('__PANDRATOR_');
  // New Supertonic files must not throw away a downloaded Kokoro model, or the reverse.
  const third = stampCacheVersions(SOURCE, { ...inputs, supertonic: 'new voices' });
  expect(version(third, 'supertonic')).not.toBe(version(first, 'supertonic'));
  expect(version(third, 'model')).toBe(version(first, 'model'));
  expect(version(third, 'phonon')).toBe(version(first, 'phonon'));
  expect(() => stampCacheVersions('missing placeholders', inputs)).toThrow('Missing');
});
