<script lang="ts">
  import type { BookSession, GpuWorkers } from '../../book/session.svelte';
  import { engineForVoice, gainsFromWorkers } from '../../tts/voices';
  import type { SegmentSettings } from '../../storage/types';
  import type { ImportSummary } from '../start/import-summary';
  import ImportDetails from './ImportDetails.svelte';
  import TimeSpent from './TimeSpent.svelte';

  let { session, imported }: { session: BookSession; imported: ImportSummary | null } = $props();

  const voiceEngine = $derived(engineForVoice(session.settings.voice));
  const own = $derived(session.run.projectId === session.project.id);
  const engine = $derived((own ? session.run.lastEngine : null) ?? session.savedEngine);
  const progress = $derived(own ? session.run.progress : null);
  const speed = $derived(progress?.throughput);

  function seconds(ms: number): string {
    const total = Math.round(ms / 1000);
    return total < 60 ? `${total}s` : `${Math.floor(total / 60)}m ${total % 60}s`;
  }
</script>

<details class="advanced">
  <summary>Advanced</summary>
  <div class="controls">
    <label
      >Engine
      <select
        value={session.settings.quality}
        onchange={(event) =>
          void session.changeSettings({
            quality: event.currentTarget.value as SegmentSettings['quality']
          })}
      >
        <option value="auto">Automatic (prefer GPU)</option>
        <option value="webgpu-fp32">GPU · full precision</option>
        <option value="wasm-q8">CPU only</option>
      </select>
    </label>
    <label
      >GPU workers
      <select
        data-testid="gpu-workers"
        value={String(session.gpuWorkers)}
        disabled={session.recording ||
          session.settings.quality === 'wasm-q8' ||
          !gainsFromWorkers(session.settings.voice)}
        onchange={(event) =>
          void session.changeGpuWorkers(Number(event.currentTarget.value) as GpuWorkers)}
      >
        <option value="1">1 · default</option>
        <option value="2">2 · parallel</option>
        <option value="3">3 · experimental</option>
        <option value="4">4 · experimental</option>
      </select>
    </label>
  </div>
  <p>
    Each worker loads its own model. More workers use more GPU memory and may be slower. Only Kokoro
    voices on the GPU can use more than one; the others already keep the GPU supplied with one.
  </p>
  {#if engine}
    <p data-testid="recording-engine">
      Engine: {engine.backend}/{engine.precision} · {engine.voice}{#if engine.note}
        · {engine.note}{/if}
    </p>
  {/if}
  {#if progress && speed}
    <p>
      <span data-testid="recording-throughput"
        >{speed.realtimeFactor?.toFixed(1) ?? '—'}× real time</span
      >
      ·
      <span data-testid="recording-token-rate"
        >{speed.tokensPerSecond?.toFixed(1) ?? '—'}
        {voiceEngine === 'kokoro' ? 'Kokoro tokens/s' : 'characters/s'}</span
      >
      · {seconds(progress.elapsedMs)} in all
    </p>
    <TimeSpent {progress} />
  {/if}
  {#if session.run.failures.length > 0 && own}
    <ul>
      {#each session.run.failures as failure (failure.segmentId)}<li>{failure.message}</li>{/each}
    </ul>
  {/if}
  {#if imported?.project.id === session.project.id}<ImportDetails summary={imported} />{/if}
</details>

<style>
  .advanced {
    margin-top: 1.4rem;
    font-size: 0.85rem;
  }
  summary {
    cursor: pointer;
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 0.8rem;
    margin: 0.8rem 0;
  }
  label {
    display: grid;
    gap: 0.3rem;
  }
  select {
    padding: 0.45rem;
  }
</style>
