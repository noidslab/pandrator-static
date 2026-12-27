<script lang="ts">
  import type { CapabilityResult } from '../capabilities';

  interface Props {
    results: CapabilityResult[];
    ondismiss?: () => void;
  }

  let { results, ondismiss }: Props = $props();

  const missing = $derived(results.filter((r) => r.required && !r.ok));
  const optionalMissing = $derived(results.filter((r) => !r.required && !r.ok));
</script>

{#if missing.length > 0}
  <section class="panel blocker" role="alert" aria-labelledby="cap-blocker-title">
    <h2 id="cap-blocker-title">This browser cannot run the studio yet</h2>
    <p>The following required capabilities are unavailable:</p>
    <ul>
      {#each missing as cap (cap.id)}
        <li>
          <strong>{cap.label}</strong> — {cap.detail}. {cap.explanation}
        </li>
      {/each}
    </ul>
    <p>
      Once fixed, reload this page. Your projects are stored on this device and nothing has been
      sent anywhere.
    </p>
  </section>
{:else}
  <details class="panel capabilities">
    <summary>
      Environment check: all required capabilities available{optionalMissing.length > 0
        ? ` (${optionalMissing.length} optional feature${optionalMissing.length === 1 ? '' : 's'} unavailable)`
        : ''}
    </summary>
    <ul>
      {#each results as cap (cap.id)}
        <li class:bad={!cap.ok}>
          <span class="status" aria-hidden="true">{cap.ok ? '✓' : '×'}</span>
          <strong>{cap.label}</strong>{cap.required ? '' : ' (optional)'} — {cap.detail}
          {#if !cap.ok}
            <div class="hint">{cap.explanation}</div>
          {/if}
        </li>
      {/each}
    </ul>
    {#if ondismiss}
      <button onclick={ondismiss}>Hide</button>
    {/if}
  </details>
{/if}

<style>
  .blocker {
    border-color: var(--bad);
  }
  .blocker ul {
    padding-left: 1.2rem;
  }
  .capabilities summary {
    cursor: pointer;
  }
  .capabilities ul {
    list-style: none;
    padding: 0;
    margin: 0.5rem 0;
  }
  .capabilities li {
    padding: 0.35rem 0;
    border-bottom: 1px solid var(--line);
  }
  .capabilities li:last-child {
    border-bottom: none;
  }
  .status {
    display: inline-block;
    width: 1.2rem;
    font-weight: 700;
  }
  .bad .status {
    color: var(--bad);
  }
  .hint {
    margin-left: 1.2rem;
    opacity: 0.85;
    font-size: 0.92em;
  }
</style>
