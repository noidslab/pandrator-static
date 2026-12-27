<script lang="ts">
  import type { BookSession } from '../../book/session.svelte';

  let { session }: { session: BookSession } = $props();

  const total = $derived(session.narrated.length);
  const index = $derived(session.narrated.findIndex(({ id }) => id === session.current));
  const passage = $derived(session.narrated[index]);
  const chapter = $derived(session.chapters.find(({ id }) => id === passage?.chapterId));
  const playable = $derived(session.status !== 'paused' || session.canPlay(session.current));
</script>

<section class="listen" aria-label="Listen">
  <div class="transport">
    <button
      class="primary play"
      data-testid="play"
      disabled={!playable}
      title={playable ? undefined : 'This passage is not converted yet'}
      onclick={() => session.toggle()}
    >
      {session.status === 'paused' ? '▶ Play' : '⏸ Pause'}
    </button>
    <button
      aria-label="Previous passage"
      title="Previous passage"
      disabled={!session.canStep(-1)}
      onclick={() => session.step(-1)}>⏮</button
    >
    <button
      aria-label="Next passage"
      title="Next passage"
      disabled={!session.canStep(1)}
      onclick={() => session.step(1)}>⏭</button
    >
    {#if passage}
      <p class="place" data-testid="place">
        <strong>{chapter?.title}</strong>
        <span>Passage {index + 1} of {total}</span>
      </p>
    {/if}
  </div>

  {#if passage}
    <p class="current" class:waiting={session.status === 'waiting'} data-testid="current-text">
      {passage.speechText}
    </p>
  {/if}

  {#if session.notice}<p class="notice" role="alert" data-testid="notice">{session.notice}</p>{/if}
</section>

<style>
  .listen {
    padding: 1.1rem;
    border: 1px solid var(--line);
    border-radius: 0.7rem;
  }
  .transport {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }
  .play {
    font-size: 1.15rem;
    font-weight: 600;
    min-width: 7.5rem;
    padding: 0.65rem 1.2rem;
  }
  .transport button:not(.play) {
    padding: 0.65rem 0.8rem;
  }
  .place {
    flex: 1 1 12rem;
    display: grid;
    margin: 0 0 0 0.5rem;
    font-size: 0.9rem;
    overflow-wrap: anywhere;
  }
  .place span {
    font-size: 0.8rem;
    opacity: 0.7;
  }
  .current {
    max-height: 9rem;
    overflow: auto;
    margin: 1rem 0;
    font-family: Georgia, serif;
    font-size: 1.05rem;
    line-height: 1.7;
    white-space: pre-wrap;
  }
  .current.waiting {
    opacity: 0.6;
  }
  .notice {
    margin: 0.8rem 0 0;
    padding: 0.5rem 0.75rem;
    border-left: 3px solid var(--accent);
    font-size: 0.9rem;
  }
</style>
