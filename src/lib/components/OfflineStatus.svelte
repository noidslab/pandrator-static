<script lang="ts">
  /**
   * Offline readiness indicator (M09.5, M09.8).
   *
   * "Offline ready" appears only when the shell is cached, every required
   * asset (portable Python, Pyodide runtime, staged model set) is in the
   * versioned asset cache, AND a page boot has completed with the network
   * disabled — a cache hit alone is not enough.
   */
  import { clearModelCache, getRequiredAssets, subscribeOffline } from '../offline';
  import { formatBytes } from '../assets/model-manifest';

  let phase = $state<string>('registering');
  let assetFraction = $state<number | null>(null);
  let swStatus = $state<boolean>(false);
  let cacheNotice = $state<string | null>(null);
  let busy = $state(false);

  const statusText = $derived.by(() => {
    // Re-read the required set on every phase change so counts stay current
    // after the manifests seed (module state is not itself reactive).
    const req = getRequiredAssets();
    const count =
      assetFraction === null || req.urls.length === 0
        ? 0
        : Math.round(assetFraction * req.urls.length);
    switch (phase) {
      case 'unsupported':
        return 'Offline status: service workers unavailable';
      case 'registering':
        return 'Offline status: starting…';
      case 'no-controller':
        return 'Offline status: not active yet (reload once to finish installing)';
      case 'shell-caching':
        return 'Offline status: caching app shell…';
      case 'assets-pending':
        return `Offline status: assets missing (${count}/${req.urls.length} files${
          req.bytes > 0 ? `, ~${formatBytes(req.bytes)}` : ''
        })`;
      case 'awaiting-offline-validation':
        return 'Offline status: assets cached — offline not yet verified';
      case 'offline-ready':
        return 'Offline status: Offline ready';
      default:
        return 'Offline status: unknown';
    }
  });

  $effect(() => {
    return subscribeOffline((snapshot) => {
      phase = snapshot.phase;
      assetFraction = snapshot.assetFraction;
      swStatus = snapshot.swStatus !== null;
    });
  });

  async function removeModelCache(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      const removed = await clearModelCache();
      cacheNotice = `Model cache removed (${removed}). Projects and takes were not touched.`;
    } catch (error) {
      cacheNotice = `Model cache removal failed: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      busy = false;
    }
  }
</script>

<div class="offline" data-testid="offline-block">
  <p class="status" data-testid="offline-status" role="status">{statusText}</p>
  {#if swStatus}
    <button
      type="button"
      class="clear-cache"
      data-testid="clear-model-cache"
      onclick={() => void removeModelCache()}
      disabled={busy}
    >
      Remove model cache
    </button>
  {/if}
  {#if cacheNotice}
    <p class="notice" data-testid="model-cache-notice">{cacheNotice}</p>
  {/if}
</div>

<style>
  .offline {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.6rem;
    font-size: 0.85rem;
  }
  .status {
    margin: 0;
    opacity: 0.85;
  }
  .clear-cache {
    font-size: 0.8rem;
    padding: 0.2rem 0.55rem;
  }
  .notice {
    margin: 0;
    opacity: 0.9;
    color: var(--accent);
  }
</style>
