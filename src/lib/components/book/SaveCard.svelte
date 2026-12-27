<script lang="ts">
  import { exportsForProject, type ExportRecord } from '../../audio/export';
  import { downloadExport, type BookSession, type SaveOptions } from '../../book/session.svelte';
  import { kvSet } from '../../storage/db';
  import { getFileStore } from '../../storage/files';
  import { createBackupBlob } from '../../storage/project-backup';
  import { buildNarrationText } from '../../text/narration-export';
  import { chapterIsIncluded } from '../../text/narration-scope';
  import { buildSubtitles } from '../../text/subtitles';
  import { downloadBlob } from '../../util/download';

  let { session }: { session: BookSession } = $props();

  let chapterId = $state('');
  let records = $state.raw<ExportRecord[]>([]);
  let notice = $state('');

  const included = $derived(session.chapters.filter(chapterIsIncluded));
  const { saving, saveOptions } = $derived(session);
  const what = $derived(chapterId ? 'chapter' : 'audiobook');

  $effect(() => {
    void session.savesVersion;
    void exportsForProject(session.project.id).then((saved) => (records = saved));
  });

  function save(): void {
    notice = '';
    void session.save({ ...saveOptions, chapterId: chapterId || null });
  }

  /** The narration as plain text; needs no audio. */
  async function saveText(): Promise<void> {
    const built = await buildNarrationText(
      session.project.id,
      chapterId ? { chapterId } : undefined
    );
    notice = built ? '' : 'There is no narration text to save.';
    if (built) downloadBlob(new Blob([built.text], { type: 'text/plain' }), built.fileName);
  }

  async function saveSubtitles(): Promise<void> {
    if (!session.recording) await session.selectCurrent();
    const { export: built } = await buildSubtitles(
      session.project.id,
      chapterId ? { chapterId } : undefined
    );
    notice = built ? '' : `Subtitles need the whole ${what} converted first.`;
    if (built) downloadBlob(new Blob([built.text], { type: 'text/plain' }), built.fileName);
  }

  /** The book with its recordings; "Choose a file" opens it again anywhere. */
  async function saveBackup(): Promise<void> {
    const { id, title } = session.project;
    downloadBlob(await createBackupBlob(id), `${title}.pandrator-backup.zip`);
  }

  async function remove(record: ExportRecord): Promise<void> {
    await getFileStore().remove(record.filePath);
    const rest = (await exportsForProject(record.projectId)).filter(({ id }) => id !== record.id);
    await kvSet(`exports:${record.projectId}`, rest);
    records = rest;
  }

  const attempt = (action: Promise<void>): void =>
    void action.catch((error: unknown) => (notice = `That did not work: ${String(error)}`));

  function formatBytes(bytes: number): string {
    return bytes > 1_000_000
      ? `${(bytes / 1_000_000).toFixed(1)} MB`
      : `${Math.ceil(bytes / 1_000)} kB`;
  }
</script>

<section class="save" aria-label="Save">
  <div class="row">
    {#if saving}
      <p role="status" data-testid="save-state">
        {saving.phase === 'recording'
          ? `Your ${what} is saved as soon as it is all converted.`
          : `Saving… ${saving.percent}%`}
      </p>
      <button class="quiet" onclick={() => session.cancelSave()}>Cancel saving</button>
      {#if saving.phase === 'encoding'}
        <progress aria-label="Saving" max="100" value={saving.percent}></progress>
      {/if}
    {:else}
      <button
        class:primary={session.narrated.length > 0 && session.missing.length === 0}
        data-testid="save"
        disabled={session.narrated.length === 0}
        onclick={save}>Save {what}</button
      >
      <label
        >as
        <select
          aria-label="Format"
          bind:value={
            () => saveOptions.format,
            (format: SaveOptions['format']) => session.setSaveOptions({ format })
          }
        >
          <option value="m4b">M4B · audiobook with chapters</option>
          <option value="mp3">MP3 · plays anywhere</option>
          <option value="m4a">M4A · without chapters</option>
          <option value="wav">WAV · uncompressed</option>
        </select>
      </label>
    {/if}
  </div>
  {#if session.saveWhenDone && !saving}
    <p class="hint" data-testid="save-when-done">
      The audiobook downloads by itself when everything is converted.
    </p>
  {/if}
  {#if notice}<p role="alert" class="hint">{notice}</p>{/if}
  <details>
    <summary>More ways to save</summary>
    <div class="row">
      <label
        >What
        <select aria-label="What to save" bind:value={chapterId} disabled={saving !== null}>
          <option value="">Whole book</option>
          {#each included as chapter (chapter.id)}
            <option value={chapter.id}>{chapter.title}</option>
          {/each}
        </select>
      </label>
      {#if saveOptions.format !== 'wav'}
        <label
          >Quality
          <select
            aria-label="Quality"
            bind:value={
              () => saveOptions.bitrateKbps,
              (bitrateKbps: number) => session.setSaveOptions({ bitrateKbps })
            }
            disabled={saving !== null}
          >
            <option value={64}>64 kbps · good for speech</option>
            <option value={96}>96 kbps</option>
            <option value={128}>128 kbps</option>
          </select>
        </label>
      {/if}
      <button data-testid="save-text" onclick={() => attempt(saveText())}>Text (TXT)</button>
      <button data-testid="save-subtitles" onclick={() => attempt(saveSubtitles())}
        >Subtitles (SRT)</button
      >
      <button
        title="The book with its audio, to go on with it on another computer"
        data-testid="save-backup"
        onclick={() => attempt(saveBackup())}>Backup (ZIP)</button
      >
    </div>
    {#if records.length > 0}
      <h3>Saved before</h3>
      <ul data-testid="saved-files">
        {#each [...records].reverse() as record (record.id)}
          <li data-state={record.state}>
            <span
              >{record.manifest.scope.kind === 'chapter'
                ? record.manifest.scope.title
                : 'Whole book'} · {record.manifest.format.toUpperCase()} · {record.state === 'ready'
                ? formatBytes(record.byteLength ?? 0)
                : record.state} · {new Date(record.createdAt).toLocaleString()}</span
            >
            {#if record.state === 'ready'}
              <button onclick={() => attempt(downloadExport(record))}>Download</button>
            {/if}
            {#if record.state !== 'running'}
              <button class="quiet" onclick={() => attempt(remove(record))}>Remove</button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </details>
</section>

<style>
  .save {
    margin: 1rem 0;
    padding: 0.9rem 1.1rem;
    border: 1px solid var(--line);
    border-radius: 0.7rem;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem;
  }
  .row p {
    margin: 0;
    font-variant-numeric: tabular-nums;
  }
  label {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.9rem;
    max-width: 100%;
  }
  select {
    height: 2.35rem;
    padding: 0 0.5rem;
    max-width: min(22rem, 100%);
    min-width: 0;
  }
  progress {
    flex-basis: 100%;
    height: 0.5rem;
    accent-color: var(--accent);
  }
  details {
    margin-top: 0.7rem;
    font-size: 0.9rem;
  }
  summary {
    cursor: pointer;
    margin-bottom: 0.6rem;
  }
  h3 {
    font-size: 0.9rem;
    margin: 1rem 0 0.3rem;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem;
    padding: 0.4rem 0;
    border-top: 1px solid var(--line);
    font-size: 0.85rem;
  }
  li span {
    flex: 1 1 14rem;
  }
  .hint {
    font-size: 0.85rem;
  }
</style>
