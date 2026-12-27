<script lang="ts">
  /**
   * The start page (M05): a file or pasted text is validated against the import
   * budgets (M05.2), run through the Pyodide text worker (extract + segment),
   * and persisted as an immutable-source project (M05.3). The new book then
   * opens by itself. A backup file is restored the same way.
   */
  import { onDestroy } from 'svelte';
  import { TextEngine } from '../../text/import';
  import { createProjectFromImport, assertImportSize } from '../../text/review';
  import { loadSpeechSettings } from '../../jobs/recorder';
  import { dropStuckWorker, lastVoiceUsed } from '../../offline';
  import { getRecord } from '../../storage/db';
  import { importBackup } from '../../storage/project-backup';
  import type { ProjectRecord } from '../../storage/types';
  import { warmUpVoice } from '../../tts/shared';
  import { engineForVoice } from '../../tts/voices';
  import type { ImportSummary } from './import-summary';
  import type { ExtractProgress } from '../../text/protocol';

  interface Props {
    onCreated: (summary: ImportSummary) => void;
    onRestored: (project: ProjectRecord) => void | Promise<void>;
  }

  let { onCreated, onRestored }: Props = $props();

  const engine = new TextEngine();

  let busy = $state(false);
  let progressLabel = $state('');
  let dragging = $state(false);
  let importError = $state<string | null>(null);
  let pasteText = $state('');

  onDestroy(() => engine.dispose());

  function describeProgress(progress: ExtractProgress): string {
    switch (progress.stage) {
      case 'package':
        return progress.loaded !== undefined && progress.total !== undefined
          ? `Getting ready (${progress.loaded} of ${progress.total})…`
          : 'Getting ready…';
      case 'runtime':
        return 'Getting ready…';
      default:
        return 'Reading your book…';
    }
  }

  async function reportError(error: unknown): Promise<void> {
    const text = String(error);
    // Browsers word a failed download differently: Firefox, Chromium, Safari.
    if (/NetworkError|Failed to fetch|Load failed/.test(text)) {
      importError = (await dropStuckWorker())
        ? 'Part of the app could not be loaded. Reload this page and try again. If that does not help, restart your browser.'
        : 'Part of the app could not be loaded. Check your connection and try again.';
    } else if (/QuotaExceeded/.test(text)) {
      importError =
        'There is no space left for this site in your browser. Free some space on this device and try again.';
    } else {
      importError = (error instanceof Error && error.message) || text;
    }
  }

  async function runImport(bytes: Uint8Array, fileName: string, mediaType: string): Promise<void> {
    begin();
    try {
      const result = await createProjectFromImport({
        engine,
        fileName,
        bytes,
        mediaType,
        onExtractProgress: (progress) => {
          progressLabel = describeProgress(progress);
          // Everything for reading the book has arrived, so loading the voice
          // no longer competes with it.
          if (progress.stage === 'interpreter') void loadSpeechSettings(null).then(warmUpVoice);
        }
      });
      onCreated({
        project: result.project,
        fileName,
        chars: result.extractedText.length,
        chapters: result.chapters.length,
        segments: result.segments.length,
        extractMs: result.extractMs,
        segmentMs: result.segmentMs,
        budget: result.budget,
        preview: result.extractedText.slice(0, 400)
      });
    } catch (error: unknown) {
      await reportError(error);
    } finally {
      busy = false;
    }
  }

  function begin(): void {
    busy = true;
    importError = null;
    progressLabel = 'Reading your book…';
  }

  async function restore(file: File): Promise<void> {
    begin();
    try {
      const { projectId } = await importBackup(file);
      const project = await getRecord('projects', projectId);
      if (project) await onRestored(project);
    } catch (error: unknown) {
      importError = `This backup cannot be restored: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      busy = false;
    }
  }

  async function importFile(file: File | undefined): Promise<void> {
    if (!file || busy) return;
    if (/\.zip$/i.test(file.name)) return restore(file);
    try {
      // M05.2: enforce the import budget from file metadata BEFORE the read
      // allocates a buffer (the worker re-checks the same limits after transfer).
      assertImportSize(file.name, file.type, file.size);
      const buffer = await file.arrayBuffer();
      await runImport(new Uint8Array(buffer), file.name, file.type || 'application/octet-stream');
    } catch (error: unknown) {
      await reportError(error);
    }
  }

  /**
   * A book is about to be chosen, so load the voice during those seconds. Only
   * when it is on this device already: opening a file dialog is no reason to
   * download a model.
   */
  async function expectBook(): Promise<void> {
    const [settings, used] = await Promise.all([loadSpeechSettings(null), lastVoiceUsed()]);
    if (used && engineForVoice(used) === engineForVoice(settings.voice)) warmUpVoice(settings);
  }

  async function chooseFile(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    input.value = ''; // Choosing the same file again must count as a change.
    await importFile(file);
  }

  function drop(event: DragEvent): void {
    event.preventDefault();
    dragging = false;
    void importFile(event.dataTransfer?.files[0]);
  }

  async function handlePaste(): Promise<void> {
    const text = pasteText;
    if (!text.trim()) return;
    const bytes = new TextEncoder().encode(text);
    await runImport(bytes, 'Pasted text.txt', 'text/plain');
  }
</script>

<svelte:window
  ondragenter={() => void expectBook()}
  ondragover={(event) => (dragging = event.dataTransfer?.types.includes('Files') ?? false)}
  ondragleave={(event) => {
    if (event.relatedTarget === null) dragging = false;
  }}
  ondrop={drop}
/>

<section class="import-panel" class:dragging aria-labelledby="import-heading">
  <h2 id="import-heading">Add a book</h2>
  {#if busy}
    <p class="busy" data-testid="import-busy" role="status" aria-busy="true">{progressLabel}</p>
    <progress aria-label="Adding your book"></progress>
  {:else}
    <label class="choose">
      Choose a file
      <input
        type="file"
        accept=".epub,.txt,.pdf,.html,.htm,.md,.markdown,.fb2,.docx,.odt,.zip,application/epub+zip,text/plain,application/pdf,text/html,text/markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.oasis.opendocument.text,application/zip"
        onclick={() => void expectBook()}
        onchange={(event) => void chooseFile(event.currentTarget)}
        data-testid="import-file"
      />
    </label>
    <p>or drop it here</p>
    <p class="formats">EPUB, PDF, DOCX, ODT, HTML, Markdown, FB2 or TXT</p>
  {/if}
  {#if importError}
    <p class="error" data-testid="import-error" role="alert">{importError}</p>
  {/if}
</section>

{#if !busy}
  <details class="paste">
    <summary>Paste text instead</summary>
    <textarea
      rows="6"
      aria-label="Text to read aloud"
      bind:value={pasteText}
      placeholder="Blank lines separate paragraphs. A line starting with [[Chapter]] starts a new chapter."
      data-testid="import-paste"></textarea>
    <button
      type="button"
      onclick={handlePaste}
      disabled={pasteText.trim().length === 0}
      data-testid="import-paste-button"
    >
      Use this text
    </button>
  </details>
{/if}

<style>
  .import-panel {
    display: grid;
    justify-items: center;
    gap: 0.6rem;
    padding: 3rem 1rem;
    border: 2px dashed var(--line);
    border-radius: 0.7rem;
    text-align: center;
  }
  .import-panel.dragging {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 8%, transparent);
  }
  h2,
  p {
    margin: 0;
  }
  h2 {
    margin-bottom: 0.4rem;
  }
  .choose {
    position: relative;
    padding: 0.75rem 1.6rem;
    border-radius: 0.5rem;
    background: var(--accent);
    color: var(--accent-text);
    font-size: 1.1rem;
    font-weight: 600;
    cursor: pointer;
  }
  .choose:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }
  .choose input {
    position: absolute;
    inset: 0;
    width: 100%;
    opacity: 0;
    cursor: pointer;
  }
  .formats {
    font-size: 0.85rem;
    opacity: 0.7;
  }
  .busy {
    font-size: 1.05rem;
    font-variant-numeric: tabular-nums;
  }
  progress {
    width: min(20rem, 100%);
    accent-color: var(--accent);
  }
  .paste {
    margin-top: 1rem;
  }
  summary {
    cursor: pointer;
  }
  textarea {
    display: block;
    width: 100%;
    margin: 0.7rem 0;
    padding: 0.6rem;
    resize: vertical;
    border: 1px solid var(--line);
    border-radius: 0.4rem;
  }
  .error {
    color: var(--bad);
    white-space: pre-wrap;
  }
</style>
