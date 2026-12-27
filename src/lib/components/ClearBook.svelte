<script lang="ts">
  /** Asks before a book and its recordings are removed. */
  import { onMount } from 'svelte';
  import { contentsOf, type BookContents } from '../book/workspace';
  import type { ProjectRecord } from '../storage/types';
  import { aboutTime } from '../util/about-time';

  interface Props {
    project: ProjectRecord;
    /** The file the user dropped while this book was open. */
    dropped?: string;
    onclear: () => Promise<void>;
    onclose: () => void;
  }
  let { project, dropped, onclear, onclose }: Props = $props();

  let dialog: HTMLDialogElement;
  let contents = $state.raw<BookContents | null>(null);
  let busy = $state(false);
  let error = $state('');

  onMount(() => {
    dialog.showModal();
    void contentsOf(project.id).then((found) => (contents = found));
  });

  async function clear(): Promise<void> {
    busy = true;
    error = '';
    try {
      await onclear();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
      busy = false;
    }
  }
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="clear-heading"
  oncancel={(event) => {
    if (busy) event.preventDefault();
  }}
  {onclose}
>
  <h2 id="clear-heading">Clear “{project.title}”?</h2>
  {#if dropped}
    <p>There is room for one book at a time. Clear this one, then add “{dropped}”.</p>
  {/if}
  <p>
    This removes the book{contents && contents.recordings > 0
      ? ` and its audio (${aboutTime(contents.audioMs)})`
      : ''} from this browser. It cannot be undone. Files you downloaded stay where they are.
  </p>
  {#if contents && contents.recordings > 0 && !contents.saved}
    <p class="unsaved" data-testid="clear-unsaved">
      You have not saved this one as an audiobook yet.
    </p>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <div class="actions">
    <button disabled={busy} onclick={() => dialog.close()}>Keep it</button>
    <button class="danger" data-testid="clear-confirm" disabled={busy} onclick={() => void clear()}
      >{busy ? 'Clearing…' : 'Clear book'}</button
    >
  </div>
</dialog>

<style>
  dialog {
    width: min(30rem, calc(100vw - 2rem));
    padding: 1.3rem;
    border: 1px solid var(--line);
    border-radius: 0.8rem;
    background: var(--panel);
    color: var(--fg);
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 45%);
  }
  h2 {
    margin: 0 0 0.8rem;
    font-size: 1.2rem;
    overflow-wrap: anywhere;
  }
  p {
    margin: 0 0 0.8rem;
    overflow-wrap: anywhere;
  }
  .unsaved {
    padding: 0.5rem 0.75rem;
    border-left: 3px solid var(--warn);
    font-weight: 600;
  }
  .error {
    color: var(--bad);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.6rem;
    margin-top: 1.2rem;
  }
  .danger {
    background: var(--bad);
    border-color: var(--bad);
    color: var(--accent-text);
  }
</style>
