<script lang="ts">
  import type { BookSession } from '../../book/session.svelte';
  import { aboutTime } from '../../util/about-time';
  import VoicePicker from './VoicePicker.svelte';

  let { session }: { session: BookSession } = $props();

  const total = $derived(session.narrated.length);
  const ready = $derived(total - session.missing.length);

  const recordingState = $derived(
    session.recording
      ? 'recording'
      : session.elsewhere
        ? 'other-tab'
        : total > 0 && ready === total
          ? 'complete'
          : ready > 0
            ? 'partial'
            : 'empty'
  );

  /** One line that always says what is going on. */
  const statusText = $derived.by(() => {
    if (total === 0) return 'No chapter is ticked. Tick one below.';
    const count = `${ready} of ${total} passages converted`;
    switch (recordingState) {
      case 'recording': {
        if (session.voiceLoading) return `Getting the voice ready. ${session.voiceLoading}`;
        const eta = session.run.progress?.remainingEtaMs;
        return `Converting: ${count}${eta ? `, about ${aboutTime(eta)} left` : ''}`;
      }
      case 'other-tab':
        return `Another tab is converting. ${count}.`;
      case 'complete':
        return `All converted: ${aboutTime(audioMs())} of audio`;
      default:
        if (session.voiceLoading) return `Getting the voice ready. ${session.voiceLoading}`;
        return ready > 0 ? `${count}.` : 'Choose a voice, then turn the book into audio.';
    }
  });

  function audioMs(): number {
    let ms = 0;
    for (const { id } of session.narrated) {
      const take = session.takes.get(id);
      if (take) ms += (1000 * take.sampleCount) / take.sampleRate;
    }
    return ms;
  }
</script>

<section class="convert" aria-label="Convert">
  <VoicePicker {session} />

  <div class="recording">
    {#if recordingState === 'recording'}
      <button class="action" data-testid="convert-pause" onclick={() => session.pauseRecording()}
        >Pause converting</button
      >
    {:else if recordingState === 'empty' || recordingState === 'partial'}
      <button
        class="primary action"
        data-testid="convert"
        disabled={total === 0}
        onclick={() => session.convert()}
        >{ready > 0 ? 'Continue converting' : 'Start converting'}</button
      >
    {/if}
    <p role="status" data-testid="recording-state" data-state={recordingState}>{statusText}</p>
    {#if ready < total && (ready > 0 || session.recording)}
      <progress aria-label="Passages converted" max={total} value={ready}></progress>
    {/if}
  </div>
</section>

<style>
  .convert {
    margin-bottom: 1rem;
    padding: 1.1rem;
    border: 1px solid var(--line);
    border-radius: 0.7rem;
    background: color-mix(in srgb, var(--accent) 6%, transparent);
  }
  .action {
    padding: 0.65rem 1.2rem;
    font-size: 1.05rem;
    font-weight: 600;
  }
  .recording {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.3rem 0.8rem;
    margin-top: 0.9rem;
    font-size: 0.85rem;
    font-variant-numeric: tabular-nums;
  }
  .recording p {
    margin: 0;
  }
  progress {
    flex-basis: 100%;
    height: 0.5rem;
    accent-color: var(--accent);
  }
</style>
