/**
 * Service-worker registration and offline readiness (M09.5–M09.8).
 *
 * The app shell is cached by `public/sw.js`; the model asset set is versioned
 * by the staged MANIFEST revision and can be removed independently of project
 * storage. "Offline ready" is only reported once the shell + required assets
 * are cached AND the offline path has actually been validated (a page boot
 * that completed while `navigator.onLine` was false) — per M09.8 a model-cache
 * hit alone is not enough.
 */
import { deliveredFiles, parseManifestFiles } from './assets/manifest-files';
import { kvGet, kvSet } from './storage/db';
import * as manifest from './assets/model-manifest';
import type { EngineManifests } from './assets/model-manifest';
import type { TtsBackend } from './tts/protocol';

export type OfflinePhase =
  | 'unsupported'
  | 'registering'
  | 'no-controller'
  | 'shell-caching'
  | 'assets-pending'
  | 'awaiting-offline-validation'
  | 'offline-ready';

export interface SwStatus {
  shellVersion: string;
  assetCache: string;
  shellCached: boolean;
}

export interface OfflineSnapshot {
  phase: OfflinePhase;
  swStatus: SwStatus | null;
  /** Fraction (0..1) of required URLs currently in the asset cache. */
  assetFraction: number | null;
  /** True once a page boot completed with the network disabled (M09.8). */
  validatedOffline: boolean;
}

const VALIDATED_KEY = 'offline:validated';
/** Device and voice of the latest speech, so readiness means "this keeps working". */
const MODEL_USE_KEY = 'offline:modelUse';
let assetEpoch = 0;

/** In-memory engines reinitialize before their next request after assets change. */
export function getAssetEpoch(): number {
  return assetEpoch;
}

type Listener = (snapshot: OfflineSnapshot) => void;

const listeners = new Set<Listener>();
let snapshot: OfflineSnapshot = {
  phase: 'registering',
  swStatus: null,
  assetFraction: null,
  validatedOffline: false
};

function emit(): void {
  for (const listener of listeners) {
    listener({ ...snapshot });
  }
}

function setPhase(phase: OfflinePhase): void {
  if (snapshot.phase !== phase) {
    snapshot = { ...snapshot, phase };
    emit();
  }
}

export function subscribeOffline(listener: Listener): () => void {
  listeners.add(listener);
  listener({ ...snapshot });
  return () => {
    listeners.delete(listener);
  };
}

export function getOfflineSnapshot(): OfflineSnapshot {
  return { ...snapshot };
}

function getController(): ServiceWorker | null {
  return navigator.serviceWorker?.controller ?? null;
}

function swRequest<T>(message: Record<string, unknown>, timeoutMs = 30_000): Promise<T> {
  const controller = getController();
  if (!controller) {
    return Promise.reject(new Error('no active service worker controller'));
  }
  return new Promise<T>((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      reject(new Error('service worker message timed out'));
    }, timeoutMs);
    channel.port1.onmessage = (event: MessageEvent) => {
      clearTimeout(timer);
      channel.port1.close();
      const data = event.data as { ok?: boolean; error?: string };
      if (data && data.ok) {
        resolve(event.data as T);
      } else {
        reject(new Error(data?.error ?? 'service worker rejected the request'));
      }
    };
    controller.postMessage(message, [channel.port2]);
  });
}

/**
 * A download failed. Every download passes through the service worker, and that
 * can get stuck: a browser that was updated while running cannot start it any
 * more, and then nothing loads. Drop it in that case, so that a reload gets
 * everything directly. A worker that answers is kept, because offline use
 * depends on it; saved downloads are kept either way.
 * @returns whether the worker was stuck, so that reloading helps
 */
export async function dropStuckWorker(timeoutMs = 5_000): Promise<boolean> {
  if (!getController()) return false;
  try {
    await swRequest({ type: 'pandrator-status' }, timeoutMs);
    return false;
  } catch {
    const registration = await navigator.serviceWorker.getRegistration();
    return (await registration?.unregister()) ?? false;
  }
}

export interface RequiredAssetsReport {
  urls: string[];
  bytes: number;
  manifestRevision: string | null;
}

let requiredAssetsCache: RequiredAssetsReport = {
  urls: [],
  bytes: 0,
  manifestRevision: null
};
let requiredAssetsPromise: Promise<void> | null = null;
let inventoryReady = false;
/** Model files listed only as a guess, before any speech was generated. */
let guessedModelUrls: string[] = [];
const requiredUrlSet = new Set<string>();
const assetSizes = new Map<string, number>();

interface RuntimeManifest {
  files: { path: string; sha256: string }[];
}

function baseRoot(): string {
  // Page URL is the deployment base (hash routing never changes the path),
  // so relative asset URLs stay correct below a subdirectory (M09.9).
  return './';
}

function recomputeModelBytes(): void {
  const bytes = [...requiredUrlSet].reduce((total, url) => total + (assetSizes.get(url) ?? 0), 0);
  requiredAssetsCache = { ...requiredAssetsCache, bytes };
}

function addUrl(url: string): void {
  if (requiredUrlSet.has(url)) return;
  requiredUrlSet.add(url);
  requiredAssetsCache = { ...requiredAssetsCache, urls: [...requiredUrlSet] };
}

/**
 * The model files one device and voice need, with their manifests: those are
 * the first thing an offline boot reads. Kokoro keeps its default voice too,
 * because new books start with it.
 */
async function modelFilesFor(device: TtsBackend, voice: string): Promise<string[]> {
  const manifests: EngineManifests = await manifest.loadManifestsFor(voice, (path) =>
    manifest.loadStagedManifest(fetch, path)
  );
  const other = manifests.supertonic ?? manifests.phonon;
  const voices = other ? [voice] : [voice, manifest.DEFAULT_VOICE];
  const files = deliveredFiles(
    voices.flatMap((entry) => manifest.requiredModelFiles(manifests, device, entry))
  );
  for (const file of files) assetSizes.set(file.path, file.bytes);
  return [
    ...new Set([
      manifest.MANIFEST_PATH,
      ...(manifests.supertonic ? [manifest.SUPERTONIC_MANIFEST_PATH] : []),
      ...(manifests.phonon ? [manifest.PHONON_MANIFEST_PATH] : []),
      ...files.map((file) => file.path)
    ])
  ];
}

/** What this browser last spoke with; the CPU model until it has spoken. */
async function initialModelUrls(): Promise<{ urls: string[]; guessed: boolean }> {
  const used = await kvGet<{ device: TtsBackend; voice: string }>(MODEL_USE_KEY).catch(
    () => undefined
  );
  if (used) {
    try {
      return { urls: await modelFilesFor(used.device, used.voice), guessed: false };
    } catch {
      // That voice or engine is no longer part of this build.
    }
  }
  return { urls: await modelFilesFor('wasm', manifest.DEFAULT_VOICE), guessed: true };
}

/**
 * Seed the required-asset set from the staged manifests: the model files in
 * use, plus every portable-Python and Pyodide runtime file needed to import a
 * book (M09.2).
 */
async function ensureRequiredAssets(): Promise<void> {
  if (requiredAssetsPromise) return requiredAssetsPromise;
  const epoch = assetEpoch;
  const attempt = (async () => {
    const [[kokoro, model], trees] = await Promise.all([
      Promise.all([manifest.loadStagedManifest(), initialModelUrls()]),
      Promise.all(
        ['python', 'runtime'].map(async (tree) => {
          const response = await fetch(`${baseRoot()}${tree}/MANIFEST.json`);
          if (!response.ok) throw new Error(`Asset manifest unavailable: ${tree}`);
          const body = (await response.json()) as RuntimeManifest;
          return { tree, files: parseManifestFiles(body.files) };
        })
      )
    ]);
    if (epoch !== assetEpoch) throw new Error('Asset inventory changed while loading');
    // Publish only a complete inventory; partial downloads cannot imply ready.
    requiredUrlSet.clear();
    guessedModelUrls = model.guessed ? model.urls : [];
    for (const url of model.urls) addUrl(url);
    for (const { tree, files } of trees) {
      addUrl(`${tree}/MANIFEST.json`);
      for (const file of files) {
        const url = `${tree}/${file.path}`;
        assetSizes.set(url, file.bytes);
        addUrl(url);
      }
    }
    recomputeModelBytes();
    requiredAssetsCache = { ...requiredAssetsCache, manifestRevision: kokoro.revision };
    inventoryReady = true;
  })();
  requiredAssetsPromise = attempt;
  void attempt.catch(() => {
    if (requiredAssetsPromise === attempt) requiredAssetsPromise = null;
  });
  return attempt;
}

/** URLs that must be present for an offline import+synthesis+export cycle. */
export function getRequiredAssets(): RequiredAssetsReport {
  return { ...requiredAssetsCache, urls: [...requiredAssetsCache.urls] };
}

/** The use already recorded, so the call after every passage costs nothing. */
let notedUse = '';
let notedUrls: string[] = [];

/** Called after a successful synthesis: adopt the device's model set. */
export async function noteModelUse(device: TtsBackend, voice: string): Promise<void> {
  const use = `${device}:${voice}`;
  if (use === notedUse) return adoptAssets(notedUrls);
  try {
    await ensureRequiredAssets();
    const urls = await modelFilesFor(device, voice);
    const before = [...requiredUrlSet].join();
    // Real use replaces the guess: a GPU never needs the CPU model.
    for (const url of guessedModelUrls) if (!urls.includes(url)) requiredUrlSet.delete(url);
    guessedModelUrls = [];
    for (const url of urls) requiredUrlSet.add(url);
    notedUse = use;
    notedUrls = urls;
    await kvSet(MODEL_USE_KEY, { device, voice });
    if ([...requiredUrlSet].join() !== before) {
      requiredAssetsCache = { ...requiredAssetsCache, urls: [...requiredUrlSet] };
      recomputeModelBytes();
      await refreshAssetFraction();
    }
    await adoptAssets(urls);
  } catch {
    // Offline readiness refresh will surface any remaining gaps.
  }
}

/** The voice last heard on this device; its engine is already downloaded. */
export async function lastVoiceUsed(): Promise<string | undefined> {
  return (await kvGet<{ voice: string }>(MODEL_USE_KEY))?.voice;
}

/** Called after a successful text-import boot: adopt python + runtime. */
export async function noteRuntimeUse(): Promise<void> {
  try {
    await ensureRequiredAssets();
    await adoptAssets(requiredAssetsCache.urls.filter((url) => !url.startsWith('models/')));
    await refreshAssetFraction();
  } catch {
    // Best effort; status refresh retries.
  }
}

async function refreshAssetFraction(): Promise<void> {
  if (!getController() || requiredAssetsCache.urls.length === 0) {
    return;
  }
  try {
    const result = await swRequest<{ cached: boolean[] }>({
      type: 'pandrator-asset-status',
      urls: requiredAssetsCache.urls
    });
    result.cached.forEach((cached, index) => {
      if (!cached) adoptedUrls.delete(requiredAssetsCache.urls[index]);
    });
    const hits = result.cached.filter(Boolean).length;
    const fraction = hits / requiredAssetsCache.urls.length;
    if (fraction !== snapshot.assetFraction) {
      snapshot = { ...snapshot, assetFraction: fraction };
      emit();
    }
    recomputePhase();
  } catch {
    // Controller went away mid-flight; status refresh will retry later.
  }
}

function recomputePhase(): void {
  if (snapshot.phase === 'unsupported') {
    return;
  }
  if (!snapshot.swStatus || !snapshot.swStatus.shellCached) {
    setPhase(snapshot.swStatus ? 'shell-caching' : 'no-controller');
    return;
  }
  const allAssets =
    inventoryReady &&
    snapshot.assetFraction !== null &&
    snapshot.assetFraction >= 1 &&
    requiredAssetsCache.urls.length > 0;
  if (!allAssets) {
    setPhase('assets-pending');
    return;
  }
  setPhase(snapshot.validatedOffline ? 'offline-ready' : 'awaiting-offline-validation');
}

export async function refreshOfflineStatus(): Promise<void> {
  if (!('serviceWorker' in navigator)) {
    setPhase('unsupported');
    return;
  }
  if (!getController()) {
    // A lost/absent controller invalidates the last known SW status.
    if (snapshot.swStatus !== null) {
      snapshot = { ...snapshot, swStatus: null };
      emit();
    }
    recomputePhase();
    return;
  }
  try {
    const status = await swRequest<SwStatus>({ type: 'pandrator-status' });
    snapshot = { ...snapshot, swStatus: status };
    emit();
    // Seed the required-asset list from the staged manifests, then measure
    // how much of it is already in the model cache.
    await ensureRequiredAssets().catch(() => undefined);
    await refreshAssetFraction();
    recomputePhase();
    if (navigator.onLine === false) {
      await markOfflineBootValidated();
    }
  } catch {
    setPhase('no-controller');
  }
}

const adoptedUrls = new Set<string>();
const inFlightAdoptions = new Map<string, Promise<void>>();
/** Files used before the first service worker took control of this page. */
const awaitingController = new Set<string>();
let adoptionController: ServiceWorker | null = null;
let clearingAssets = false;

/** Share overlapping work; only successful URLs remain memoized. */
export async function adoptAssets(urls: string[]): Promise<void> {
  const controller = getController();
  if (clearingAssets || urls.length === 0) return;
  if (!controller) {
    // First visit: the worker is still installing. Adopt once it takes over.
    for (const url of urls) awaitingController.add(url);
    return;
  }
  if (controller !== adoptionController) {
    adoptedUrls.clear();
    inFlightAdoptions.clear();
    adoptionController = controller;
  }
  const pending = [...new Set(urls)].filter((url) => !adoptedUrls.has(url));
  const fresh = pending.filter((url) => !inFlightAdoptions.has(url));
  if (fresh.length > 0) {
    const epoch = assetEpoch;
    const task = (async () => {
      try {
        const result = await swRequest<{ cached: string[] }>({
          type: 'pandrator-adopt',
          urls: fresh
        });
        if (epoch !== assetEpoch || controller !== getController()) return;
        for (const url of result.cached) {
          if (fresh.includes(url)) adoptedUrls.add(url);
        }
        await refreshAssetFraction();
      } catch {
        // Failed or partially adopted files remain eligible for retry.
      }
    })();
    for (const url of fresh) inFlightAdoptions.set(url, task);
    void task.then(() => {
      for (const url of fresh) {
        if (inFlightAdoptions.get(url) === task) inFlightAdoptions.delete(url);
      }
    });
  }
  await Promise.all(pending.map((url) => inFlightAdoptions.get(url)));
}

/** Remove staged asset caches, never project storage (M09.5). */
export async function clearModelCache(): Promise<string> {
  clearingAssets = true;
  try {
    // Finish prior adoption before deleting, preventing a late write from
    // recreating the cache while removal is being reported to the user.
    await Promise.all(inFlightAdoptions.values());
    const result = await swRequest<{ removed: string }>({ type: 'pandrator-clear-assets' });
    assetEpoch += 1;
    adoptedUrls.clear();
    snapshot = { ...snapshot, assetFraction: 0, phase: 'assets-pending' };
    emit();
    return result.removed;
  } finally {
    clearingAssets = false;
  }
}

/**
 * Register the shell service worker (production builds only). On a first visit
 * it takes control as soon as it is installed, so that visit's model download
 * is already saved for later.
 */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) {
    setPhase('unsupported');
    return;
  }
  snapshot = { ...snapshot, phase: 'registering' };
  emit();
  void navigator.serviceWorker
    .register(new URL('sw.js', window.location.href), { scope: './' })
    .then(() => refreshOfflineStatus())
    .catch(() => setPhase('no-controller'));

  let controlled = getController() !== null;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!controlled) {
      // First control of a first visit: the assets in use are the same ones,
      // so loaded engines stay warm.
      controlled = true;
      const earlier = [...awaitingController];
      awaitingController.clear();
      void refreshOfflineStatus().then(() => adoptAssets(earlier));
      return;
    }
    assetEpoch += 1;
    adoptedUrls.clear();
    requiredAssetsPromise = null;
    inventoryReady = false;
    notedUse = '';
    requiredUrlSet.clear();
    requiredAssetsCache = { urls: [], bytes: 0, manifestRevision: null };
    void refreshOfflineStatus();
  });

  // Poll lightly so a waiting worker that activates on reload is picked up
  // even without user interaction.
  window.addEventListener('load', () => {
    void refreshOfflineStatus();
  });
}

/**
 * Record that a page boot completed while the network was disabled — this is
 * the "offline path validated" half of M09.8. Called once per boot; the flag
 * persists in the app's own key-value storage (project-independent settings).
 */
export async function markOfflineBootValidated(): Promise<void> {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    return;
  }
  try {
    if ((await kvGet<boolean>(VALIDATED_KEY)) !== true) {
      await kvSet(VALIDATED_KEY, true);
    }
    if (!snapshot.validatedOffline) {
      snapshot = { ...snapshot, validatedOffline: true };
      emit();
      recomputePhase();
    }
  } catch {
    // Storage unavailable (private mode); the indicator stays conservative.
  }
}

async function loadValidatedFlag(): Promise<void> {
  try {
    const value = (await kvGet<boolean>(VALIDATED_KEY)) === true;
    if (value !== snapshot.validatedOffline) {
      snapshot = { ...snapshot, validatedOffline: value };
      emit();
    }
  } catch {
    // Ignore; treated as not validated.
  }
}

/** One-time startup wiring: validated flag + first status refresh. */
export function initOfflineTracking(): void {
  registerServiceWorker();
  void loadValidatedFlag().then(() => refreshOfflineStatus());
  window.addEventListener('online', () => void refreshOfflineStatus());
}
