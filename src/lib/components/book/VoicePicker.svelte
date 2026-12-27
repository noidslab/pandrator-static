<script lang="ts">
  import { onMount } from 'svelte';
  import {
    loadStagedManifest,
    MANIFEST_PATH,
    PHONON_MANIFEST_PATH,
    SUPERTONIC_MANIFEST_PATH,
    SUPERTONIC_ROOT
  } from '../../assets/model-manifest';
  import type { BookSession } from '../../book/session.svelte';
  import { DEFAULT_SPEECH_SETTINGS } from '../../tts/settings';
  import {
    engineForVoice,
    PHONON_VOICES,
    speedFor,
    speedRange,
    SUPERTONIC_VOICES,
    voiceLabel
  } from '../../tts/voices';
  import SpeechPreview from '../SpeechPreview.svelte';

  let { session }: { session: BookSession } = $props();

  /** Voices in this build, grouped by engine; the voice alone picks the engine. */
  let groups = $state.raw<{ label: string; voices: string[] }[]>([]);
  const { settings } = $derived(session);
  const speeds = $derived(speedRange(settings.voice));
  const sample = $derived(
    session.narrated.find(({ id }) => id === session.current) ?? session.narrated[0]
  );

  onMount(() => {
    void loadVoices();
  });

  async function loadVoices(): Promise<void> {
    // The list is advisory: an engine missing from this build is left out, and
    // the select falls back to the current value.
    const [kokoro, supertonic, phonon] = await Promise.all(
      [MANIFEST_PATH, SUPERTONIC_MANIFEST_PATH, PHONON_MANIFEST_PATH].map((path) =>
        loadStagedManifest(fetch, path).catch(() => null)
      )
    );
    if (!kokoro) return;
    const kokoroVoices = kokoro.files
      .filter((file) => file.path.startsWith('voices/'))
      .map((file) => file.path.slice('voices/'.length, -'.bin'.length))
      .sort();
    groups = [
      { label: 'Kokoro', voices: kokoroVoices },
      ...(supertonic
        ? [{ label: 'Supertonic · much faster', voices: SUPERTONIC_VOICES.map(({ id }) => id) }]
        : []),
      ...(phonon
        ? [{ label: 'Phonon · fast, small download', voices: PHONON_VOICES.map(({ id }) => id) }]
        : [])
    ];
    if (!groups.some((group) => group.voices.includes(session.settings.voice)))
      await session.changeSettings({ voice: DEFAULT_SPEECH_SETTINGS.voice });
  }

  function changeSpeed(input: HTMLInputElement): void {
    const speed = speedFor(settings.voice, Number(input.value) || 1);
    input.value = String(speed);
    if (speed !== settings.speed) void session.changeSettings({ speed });
  }
</script>

<div class="controls">
  <label
    >Voice
    <select
      value={settings.voice}
      onchange={(event) => void session.changeSettings({ voice: event.currentTarget.value })}
    >
      {#each groups as group (group.label)}
        <optgroup label={group.label}>
          {#each group.voices as voice (voice)}
            <option value={voice}>{voiceLabel(voice)}</option>
          {/each}
        </optgroup>
      {:else}
        <option value={settings.voice}>{voiceLabel(settings.voice)}</option>
      {/each}
    </select>
  </label>
  <label
    >Speed
    <input
      type="number"
      min={speeds.min}
      max={speeds.max}
      step="0.05"
      value={settings.speed}
      onchange={(event) => changeSpeed(event.currentTarget)}
    />
  </label>
  {#if sample}
    <SpeechPreview
      segment={sample}
      {settings}
      disabled={session.recording || session.status !== 'paused'}
    />
  {/if}
</div>
{#if engineForVoice(settings.voice) === 'supertonic'}
  <p class="hint" data-testid="supertonic-licence">
    If you share this audio, say the voice is computer-generated. Supertonic’s
    <a href={`${SUPERTONIC_ROOT}LICENSE.txt`} target="_blank" rel="noopener">licence</a>
    requires it and lists uses that aren’t allowed.
  </p>
{/if}

<style>
  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 0.8rem;
    align-items: end;
  }
  label {
    display: grid;
    gap: 0.3rem;
    font-size: 0.85rem;
    max-width: 100%;
  }
  select,
  input {
    height: 2.5rem;
    padding: 0 0.6rem;
    max-width: 100%;
  }
  input {
    width: 5rem;
  }
  .hint {
    font-size: 0.8rem;
    opacity: 0.8;
    margin: 0.6rem 0 0;
  }
</style>
