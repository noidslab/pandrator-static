<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { encodeWavPcm16 } from '../audio/wav';
  import type { SegmentRecord, SegmentSettings } from '../storage/types';
  import { effectiveSettings } from '../jobs/manifest';
  import { sharedTts as ttsEngine } from '../tts/shared';
  import { describeTtsProgress } from '../tts/progress-label';
  import { speechInput } from '../tts/settings';
  let {
    segment,
    settings,
    disabled = false
  }: {
    segment: SegmentRecord;
    settings: SegmentSettings;
    disabled?: boolean;
  } = $props();
  const previewRunToken = `preview-${crypto.randomUUID()}`;
  let epoch = 0;
  let ready = $state(false);
  let ttsBusy = $state(false);
  let ttsProgressLabel = $state('');
  let ttsError = $state<string | null>(null);
  let audioUrl = $state<string | null>(null);
  let ttsInfo = $state<{
    backend: string;
    sampleRate: number;
    durationSeconds: number;
    engineLoadMs: number;
    synthesisMs: number;
    maxAbsSample: number;
    backendNote?: string;
  } | null>(null);
  onMount(() => {
    ready = true;
  });
  function clearTts(): void {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = null;
    ttsInfo = null;
    ttsError = null;
    ttsProgressLabel = '';
  }
  $effect(() => {
    // Editing text/voice/settings invalidates the old preview and any in-flight result.
    void [
      disabled,
      segment.id,
      segment.speechText,
      segment.voiceOverride,
      settings.voice,
      settings.speed,
      settings.quality
    ];
    untrack(() => {
      epoch++;
      ttsEngine.cancelRun(previewRunToken);
      ttsBusy = false;
      clearTts();
    });
  });
  onDestroy(() => {
    epoch++;
    ttsEngine.cancelRun(previewRunToken);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
  });
  function cancelPreview(): void {
    ttsEngine.cancelRun(previewRunToken);
  }
  async function generatePreview(): Promise<void> {
    if (!ready || ttsBusy || disabled) return;
    clearTts();
    ttsBusy = true;
    const current = ++epoch;
    const request = speechInput({
      projectId: segment.projectId,
      runToken: previewRunToken,
      text: segment.speechText,
      settings: effectiveSettings(segment, settings)
    });
    try {
      const outcome = await ttsEngine.synthesize({
        ...request,
        onProgress: (progress) => {
          if (current === epoch) ttsProgressLabel = describeTtsProgress(progress);
        }
      });
      if (current !== epoch) return;
      if (outcome.kind === 'error') {
        ttsError =
          outcome.errorType === 'AbortError'
            ? 'Cancelled.'
            : `${outcome.errorType}: ${outcome.error}`;
        return;
      }
      const result = outcome.result;
      const wav = encodeWavPcm16(result.pcm, result.sampleRate);
      audioUrl = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
      ttsInfo = { ...result, durationSeconds: result.pcm.length / result.sampleRate };
    } catch (error) {
      if (current === epoch) ttsError = String(error);
    } finally {
      if (current === epoch) {
        ttsBusy = false;
        ttsProgressLabel = '';
      }
    }
  }
</script>

<div class="preview" data-testid="tts-panel">
  {#if ttsBusy}
    <button type="button" data-testid="tts-cancel" onclick={cancelPreview}>Cancel</button>
    <span data-testid="tts-progress" role="status">{ttsProgressLabel}</span>
  {:else}
    <button
      type="button"
      onclick={generatePreview}
      disabled={!ready || disabled}
      title={disabled ? 'Pause playing and converting first' : 'Hear this passage in this voice'}
      data-testid="generate-preview">Try this voice</button
    >
  {/if}
  {#if ttsError}
    <span class="error" data-testid="tts-error" role="alert">{ttsError}</span>
  {/if}
  {#if audioUrl && ttsInfo}
    <audio controls autoplay src={audioUrl} data-testid="tts-audio" aria-label="Voice sample"
    ></audio>
    {#if ttsInfo.backendNote}
      <span class="note" data-testid="tts-fallback" role="status">{ttsInfo.backendNote}</span>
    {/if}
    <!-- Read by the measuring scripts. -->
    <span hidden data-testid="tts-diagnostics">
      backend {ttsInfo.backend} · {ttsInfo.sampleRate} Hz · audio {ttsInfo.durationSeconds.toFixed(
        2
      )} s · engine {ttsInfo.engineLoadMs} ms · synthesis {ttsInfo.synthesisMs} ms · peak {ttsInfo.maxAbsSample.toFixed(
        3
      )}
    </span>
  {/if}
</div>

<style>
  .preview {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem;
    font-size: 0.85rem;
  }
  button {
    height: 2.5rem;
  }
  audio {
    height: 2.5rem;
    max-width: 100%;
  }
  .error {
    color: var(--bad);
  }
  .note {
    opacity: 0.8;
  }
</style>
