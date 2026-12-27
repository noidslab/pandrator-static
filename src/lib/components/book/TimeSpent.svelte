<script lang="ts">
  import type { GenerationProgress } from '../../jobs/engine';
  import { timeSpent } from '../../jobs/time-spent';

  let { progress }: { progress: GenerationProgress } = $props();

  const parts = $derived(timeSpent(progress));
  const percent = (share: number): string => `${Math.round(share * 100)}%`;
  const savingEach = $derived(
    progress.throughput && progress.throughput.passages > 0
      ? Math.round(progress.throughput.savingMs / progress.throughput.passages)
      : null
  );
</script>

{#if parts.length > 0}
  <div class="time-spent" data-testid="time-spent">
    <p class="title">Where the time goes</p>
    <div
      class="bar"
      role="img"
      aria-label={parts.map(({ label, share }) => `${label} ${percent(share)}`).join(', ')}
    >
      {#each parts as { id, label, share } (id)}
        <span class={id} style:flex-grow={share} title={`${label}: ${percent(share)}`}></span>
      {/each}
    </div>
    <ul>
      {#each parts as { id, label, share } (id)}
        <li><span class={`key ${id}`}></span>{label} <strong>{percent(share)}</strong></li>
      {/each}
    </ul>
    {#if savingEach !== null}
      <p>Saving takes {savingEach} ms per passage and runs alongside.</p>
    {/if}
  </div>
{/if}

<style>
  .time-spent {
    --gpu: #257de0;
    --around: #f47230;
    --waiting: #00b894;
    --loading: #f2a600;
    max-width: 34rem;
    margin: 0.8rem 0;
  }
  @media (prefers-color-scheme: dark) {
    .time-spent {
      --gpu: #338ced;
      --around: #e76624;
      --waiting: #00a888;
      --loading: #d28e05;
    }
  }
  p {
    margin: 0.3rem 0;
  }
  .title {
    font-weight: 600;
  }
  .bar {
    display: flex;
    gap: 2px;
    height: 8px;
  }
  .bar span {
    flex-basis: 0;
    min-width: 2px;
    border-radius: 4px;
  }
  .gpu {
    background: var(--gpu);
  }
  .around {
    background: var(--around);
  }
  .waiting {
    background: var(--waiting);
  }
  .loading {
    background: var(--loading);
  }
  ul {
    display: flex;
    flex-wrap: wrap;
    gap: 0.2rem 1.1rem;
    list-style: none;
    margin: 0.5rem 0;
    padding: 0;
  }
  .key {
    display: inline-block;
    width: 0.6rem;
    height: 0.6rem;
    border-radius: 2px;
    margin-right: 0.35rem;
  }
</style>
