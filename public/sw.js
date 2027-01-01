/**
 * Pandrator static shell service worker (M09.6, M09.7).
 *
 * Responsibilities, deliberately narrow:
 *   - Precache ONLY the application shell (index.html) on install. Optional
 *     model files are never precached during installation (M09.6).
 *   - Runtime-cache same-origin GET responses the app actually uses:
 *     hashed bundles (immutable), the portable Python tree, the Pyodide
 *     runtime, and staged models. Each manifest versions its own cache, so
 *     changes to Python or runtime assets cannot reuse stale files and do
 *     not discard unchanged model downloads (M09.2/M09.7).
 *   - Versioned upgrades: activation deletes only pandrator-* caches from
 *     other versions. Project storage (IndexedDB/OPFS) is never touched, and
 *     there is no skipWaiting — a new version waits until all tabs are
 *     closed, so an update can never activate during generation (M09.7).
 *     clients.claim only reaches pages that have no worker yet: the first
 *     visit, whose model download must be saved like any later one.
 *   - Report cache status, adopt verified assets into the cache, and remove
 *     ONLY the model-asset cache — a model-cache removal action that is
 *     independent of project deletion (M09.5).
 *
 * __PANDRATOR_SW_VERSION__ is replaced at build time with a content hash of
 * the shell (see vite.config.ts); the literal remains in dev, where the app
 * never registers this worker.
 */
const SHELL_VERSION = '__PANDRATOR_SW_VERSION__';
// Each manifest is hashed at build time. Python/runtime updates leave unchanged
// model caches intact, and different deployments on one origin stay isolated.
const CACHE_PREFIX = `pandrator-${encodeURIComponent(new URL(self.registration.scope).pathname)}-`;
const SHELL_CACHE = `${CACHE_PREFIX}shell-${SHELL_VERSION}`;
const ASSET_VERSIONS = {
  model: '__PANDRATOR_MODEL_VERSION__',
  supertonic: '__PANDRATOR_SUPERTONIC_VERSION__',
  phonon: '__PANDRATOR_PHONON_VERSION__',
  python: '__PANDRATOR_PYTHON_VERSION__',
  runtime: '__PANDRATOR_RUNTIME_VERSION__'
};
const ASSET_CACHES = Object.fromEntries(
  Object.entries(ASSET_VERSIONS).map(([group, version]) => [
    group,
    `${CACHE_PREFIX}assets-${group}-${version}`
  ])
);

/** @param {string} raw */
function assetGroup(raw) {
  const url = new URL(raw, self.registration.scope);
  if (url.origin !== self.location.origin) return null;
  const scope = new URL(self.registration.scope).pathname;
  if (!url.pathname.startsWith(scope)) return null;
  const path = url.pathname.slice(scope.length);
  if (path.startsWith('models/kokoro/')) return 'model';
  if (path.startsWith('models/supertonic/')) return 'supertonic';
  if (path.startsWith('models/phonon/')) return 'phonon';
  if (path.startsWith('python/')) return 'python';
  if (path.startsWith('runtime/')) return 'runtime';
  return null;
}

/** @param {string} raw */
function assetCacheName(raw) {
  const group = assetGroup(raw);
  if (!group) throw new Error(`Not a staged asset URL: ${raw}`);
  return ASSET_CACHES[group];
}

async function cacheNames() {
  return { shell: SHELL_CACHE, asset: ASSET_CACHES.model };
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // Precache the shell only — never models (M09.6). 'reload' bypasses a
      // stale HTTP cache so a fresh install always pins the current shell.
      const indexUrl = new URL('index.html', self.registration.scope);
      const index = await fetch(new Request(indexUrl, { cache: 'reload' }));
      if (!index.ok) throw new Error('Page unavailable');
      // Some hosts (Cloudflare Pages) redirect index.html to its folder. Browsers
      // refuse to open a page from a redirected response, so save a plain copy.
      await cache.put(
        indexUrl,
        index.redirected ? new Response(index.body, { headers: index.headers }) : index
      );
      // Hashed shell assets (entry, CSS, workers, lazily imported chunks like
      // the MP3 encoder) so every code path resolves offline — dynamic
      // imports and `new Worker(...)` script fetches included (M09.6). The
      // file is emitted at build time; incomplete installs must fail so an
      // update cannot claim offline readiness with missing code.
      const response = await fetch(new URL('precache-manifest.json', self.registration.scope), {
        cache: 'reload'
      });
      if (!response.ok) throw new Error('Shell manifest unavailable');
      const urls = await response.json();
      if (
        !Array.isArray(urls) ||
        urls.length === 0 ||
        urls.some((path) => typeof path !== 'string' || !/^\.\/assets\/[A-Za-z0-9_.-]+$/.test(path))
      ) {
        throw new Error('Invalid shell manifest');
      }
      await cache.addAll(
        urls.map((path) => new Request(new URL(path, self.registration.scope), { cache: 'reload' }))
      );
      // No skipWaiting: the waiting update cannot replace a live generation
      // session (M09.7).
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await cacheNames();
      const keep = new Set([names.shell, ...Object.values(ASSET_CACHES)]);
      for (const key of await caches.keys()) {
        if (key.startsWith(CACHE_PREFIX) && !keep.has(key)) {
          await caches.delete(key);
        }
      }
      // Without skipWaiting, no tab can still be running an older version
      // here, so this only adopts first-visit pages (M09.7).
      await self.clients.claim();
    })()
  );
});

/** @param {Request} request */
function isImmutableAsset(request) {
  const { pathname } = new URL(request.url);
  return pathname.includes('/assets/') || /\.[0-9a-f]{8,}\.[a-z0-9]+$/i.test(pathname);
}

/** @param {Request} request */
function shouldRuntimeCache(request) {
  const { pathname } = new URL(request.url);
  // Anything same-origin is potentially useful offline: python tree, runtime,
  // models, voices, favicon. HTML navigations are handled separately.
  return !pathname.endsWith('/sw.js');
}

/** @param {string} pathname */
function isStagedAssetPath(pathname) {
  return assetGroup(new URL(pathname, self.location.origin).href) !== null;
}

/** Cache writes still receiving bytes, by absolute URL. */
const pendingWrites = new Map();

/**
 * Hand the response to the page at once and save a copy as it streams in, so
 * large downloads report progress and are never fetched twice. A failed write
 * (quota, aborted download) must not fail the page's own request.
 * @param {ExtendableEvent} event
 * @param {Request} request
 * @param {Response} response
 * @param {Cache} cache
 */
function saveInBackground(event, request, response, cache) {
  const write = cache
    .put(request, response.clone())
    .catch(() => {})
    .then(() => {
      if (pendingWrites.get(request.url) === write) pendingWrites.delete(request.url);
    });
  pendingWrites.set(request.url, write);
  event.waitUntil(write);
}

/**
 * Cache-first for content-hashed immutable bundles and for the staged
 * runtime assets (models, python, runtime) — the versioned asset cache is
 * authoritative once populated, and the TTS worker's integrity verification
 * must read exactly those bytes (M09.4/M09.6). Everything else is
 * network-first with cache fallback (revalidation stays cheap thanks to ETags,
 * and offline falls back to the cached copy).
 * @param {FetchEvent} event
 * @returns {Promise<Response>}
 */
async function handleFetch(event) {
  const { request } = event;
  const { pathname } = new URL(request.url);

  if (isImmutableAsset(request)) {
    const cached = await (await caches.open(SHELL_CACHE)).match(request, { ignoreSearch: false });
    if (cached) {
      return cached;
    }
    const response = await fetch(request);
    if (response.ok) {
      saveInBackground(event, request, response, await caches.open(SHELL_CACHE));
    }
    return response;
  }

  if (isStagedAssetPath(pathname)) {
    const cache = await caches.open(assetCacheName(request.url));
    // String URL queries as GET, which is what we store; HEAD requests
    // (large-file verification in the TTS worker) are answered from the same
    // entry so verification works offline (M09.4/M09.6).
    let cached = await cache.match(request.url);
    if (!cached && request.method === 'GET' && pendingWrites.has(request.url)) {
      // Another worker is downloading this file; share that copy.
      await pendingWrites.get(request.url);
      cached = await cache.match(request.url);
    }
    if (cached) {
      if (request.method === 'HEAD') {
        return new Response(null, {
          status: cached.status,
          statusText: cached.statusText,
          headers: cached.headers
        });
      }
      return cached;
    }
    try {
      const response = await fetch(request);
      if (request.method === 'GET' && response.ok && shouldRuntimeCache(request)) {
        saveInBackground(event, request, response, cache);
      }
      return response;
    } catch (networkError) {
      // Offline and never staged: the caller sees the failure it would have
      // seen without a service worker.
      throw networkError;
    }
  }

  try {
    const response = await fetch(request);
    if (request.method === 'GET' && response.ok && shouldRuntimeCache(request)) {
      saveInBackground(event, request, response, await caches.open(SHELL_CACHE));
    }
    return response;
  } catch (networkError) {
    const cached = await (await caches.open(SHELL_CACHE)).match(request, { ignoreSearch: true });
    if (cached) {
      return cached;
    }
    if (request.mode === 'navigate') {
      const shell = await (
        await caches.open(SHELL_CACHE)
      ).match(new Request(new URL('index.html', self.registration.scope)));
      if (shell) {
        return shell;
      }
    }
    throw networkError;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  // GET covers normal traffic; HEAD exists for staged-asset verification
  // (M09.4) and is served from the asset cache above.
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return; // Never proxy cross-origin requests.
  }
  if (request.headers.has('range')) {
    return; // Range/seek traffic bypasses the cache untouched.
  }
  event.respondWith(handleFetch(event));
});

/**
 * Request/response messaging with the page (MessageChannel round trip).
 * @typedef {{type: string, urls?: string[]}} PandratorMessage
 */

/** @param {string[]} urls */
async function assetStatus(urls) {
  const results = [];
  for (const url of urls) {
    const cache = await caches.open(assetCacheName(url));
    results.push((await cache.match(url)) !== undefined);
  }
  return results;
}

/** @param {string[]} urls */
async function adoptAssets(urls) {
  const cached = [];
  const failed = [];
  for (const url of urls) {
    try {
      const cache = await caches.open(assetCacheName(url));
      // The page may finish with a file moments before its copy is complete.
      await pendingWrites.get(new URL(url, self.registration.scope).href);
      const existing = await cache.match(url);
      if (existing) {
        cached.push(url);
        continue;
      }
      // force-cache: reuse the browser HTTP cache so adoption after a
      // successful synthesis does not re-download hundreds of megabytes.
      const response = await fetch(url, { cache: 'force-cache' });
      if (!response.ok) {
        failed.push({ url, reason: `HTTP ${response.status}` });
        continue;
      }
      await cache.put(url, response);
      cached.push(url);
    } catch (error) {
      failed.push({ url, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { cached, failed };
}

self.addEventListener('message', (event) => {
  const port = event.ports && event.ports[0];
  const data = /** @type {PandratorMessage} */ (event.data || {});
  if (!port) {
    return;
  }
  const reply = (payload) => {
    try {
      port.postMessage(payload);
    } catch {
      // The page may have gone away; nothing to do.
    }
  };

  let work;
  switch (data.type) {
    case 'pandrator-status':
      work = (async () => {
        const names = await cacheNames();
        const shell = await caches.open(names.shell);
        const index = await shell.match(
          new Request(new URL('index.html', self.registration.scope))
        );
        return {
          shellVersion: SHELL_VERSION,
          assetCache: names.asset,
          shellCached: index !== undefined
        };
      })();
      break;
    case 'pandrator-asset-status':
      work = assetStatus(Array.isArray(data.urls) ? data.urls : []).then((cached) => ({ cached }));
      break;
    case 'pandrator-adopt':
      work = adoptAssets(Array.isArray(data.urls) ? data.urls : []);
      break;
    case 'pandrator-clear-assets':
      work = (async () => {
        await Promise.all(Object.values(ASSET_CACHES).map((name) => caches.delete(name)));
        return { removed: ASSET_CACHES.model };
      })();
      break;
    default:
      work = Promise.reject(new Error(`unknown message: ${String(data.type)}`));
  }
  // Keep the worker alive until cache writes and the response complete.
  event.waitUntil(
    work
      .then((result) => reply({ ok: true, ...result }))
      .catch((error) => reply({ ok: false, error: String(error) }))
  );
});
