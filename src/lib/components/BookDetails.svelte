<script lang="ts">
  import { onMount } from 'svelte';
  import { getRecord } from '../storage/db';
  import { getFileStore } from '../storage/files';
  import { saveBookMetadata } from '../storage/book-metadata';
  import { coverDataUrl, extractBookMetadata, MAX_COVER_BYTES } from '../text/book-metadata';
  let { projectId, onchange }: { projectId: string; onchange?: () => void | Promise<void> } =
    $props();
  let editing = $state(false);
  let title = $state('');
  let author = $state('');
  let cover = $state('');
  let ready = $state(false);
  let busy = $state(false);
  let notice = $state('');
  let dirty = $state(false);
  onMount(() => {
    void (async () => {
      try {
        const project = await getRecord('projects', projectId);
        if (!project) throw new Error('Book not found');
        title = project.title;
        author = project.author ?? '';
        cover = project.coverDataUrl ?? '';
        ready = true;
      } catch (error) {
        notice = String(error);
      }
    })();
  });
  async function save() {
    busy = true;
    notice = '';
    try {
      await saveBookMetadata(projectId, { title, author, coverDataUrl: cover });
      dirty = false;
      notice = 'Book details saved.';
      editing = false;
      await onchange?.();
    } catch (error) {
      notice = String(error);
    } finally {
      busy = false;
    }
  }
  async function chooseCover(event: Event) {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      if (file.size > MAX_COVER_BYTES) throw new Error('Choose a cover smaller than 2 MB.');
      cover = coverDataUrl(new Uint8Array(await file.arrayBuffer()));
      dirty = true;
    } catch (error) {
      notice = String(error);
    }
  }
  async function fromSource() {
    busy = true;
    notice = '';
    try {
      const project = await getRecord('projects', projectId);
      const source = project && (await getRecord('sources', project.sourceId));
      if (!source) throw new Error('Original file not found.');
      const bytes = new Uint8Array(
        await (await getFileStore().readBlob(source.opfsPath)).arrayBuffer()
      );
      const metadata = await extractBookMetadata(bytes, source.fileName);
      if (!metadata.title && !metadata.author && !metadata.coverDataUrl) {
        notice = 'No embedded book details found. You can enter them here.';
        return;
      }
      title = metadata.title ?? title;
      author = metadata.author ?? author;
      cover = metadata.coverDataUrl ?? cover;
      dirty = true;
      notice = 'Read from the original file. Save to keep these details.';
    } catch (error) {
      notice = String(error);
    } finally {
      busy = false;
    }
  }
</script>

<section class="book-details" aria-label="Book details">
  <div class="identity">
    {#if cover}<img src={cover} alt="Book cover" />{:else}<div
        class="cover-placeholder"
        aria-hidden="true"
      >
        {title.slice(0, 1) || 'B'}
      </div>{/if}
    <div class="identity-text">
      <h2 data-testid="book-display-title">{title || 'Opening book…'}</h2>
      {#if author}<p class="author" data-testid="book-display-author">{author}</p>{/if}
      <button class="edit-link" onclick={() => (editing = !editing)} disabled={!ready || busy}
        >{editing ? 'Close details' : 'Edit book details'}{dirty ? ' · unsaved' : ''}</button
      >
    </div>
  </div>
  {#if editing}
    <form
      onsubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={!ready || busy}>
        <label
          >Title <input
            data-testid="book-title"
            bind:value={title}
            oninput={() => (dirty = true)}
            required
            maxlength="500"
          /></label
        >
        <label
          >Author <input
            data-testid="book-author"
            bind:value={author}
            oninput={() => (dirty = true)}
            maxlength="500"
          /></label
        >
        <label
          >Cover <input
            type="file"
            accept="image/png,image/jpeg"
            onchange={(event) => void chooseCover(event)}
          /></label
        >
        <small>PNG or JPEG, up to 2 MB. Saved with the book and reused for M4B/M4A exports.</small>
        <div class="actions">
          <button type="submit" disabled={!dirty}>Save book details</button>
          <button type="button" class="secondary" onclick={() => void fromSource()}
            >Read from original file</button
          >
          {#if cover}<button
              type="button"
              class="secondary"
              onclick={() => {
                cover = '';
                dirty = true;
              }}>Remove cover</button
            >{/if}
        </div>
      </fieldset>
    </form>
  {/if}
  {#if notice}<p role="status">{notice}</p>{/if}
</section>

<style>
  .book-details {
    margin-bottom: 1rem;
  }
  .identity {
    display: flex;
    align-items: center;
    gap: 1.1rem;
  }
  .identity-text {
    min-width: 0;
  }
  h2 {
    font-family: Georgia, serif;
    font-size: clamp(1.35rem, 4vw, 1.9rem);
    margin: 0;
    overflow-wrap: anywhere;
  }
  .author {
    margin: 0.2rem 0 0;
    opacity: 0.75;
  }
  .edit-link {
    padding: 0.2rem 0;
    font-size: 0.8rem;
    background: none;
    border: 0;
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 0.2rem;
  }
  .cover-placeholder {
    width: 4rem;
    height: 6rem;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--accent) 12%, var(--panel));
    color: var(--accent);
    border-radius: 0.3rem 0.6rem 0.6rem 0.3rem;
    font-family: Georgia, serif;
    font-size: 2.4rem;
    border-left: 0.3rem solid color-mix(in srgb, var(--accent) 40%, transparent);
  }
  form {
    display: flex;
    gap: 1rem;
    margin-top: 1rem;
    flex-wrap: wrap;
  }
  img {
    width: 4rem;
    height: 6rem;
    flex-shrink: 0;
    border-radius: 0.25rem;
    object-fit: contain;
    align-self: flex-start;
  }
  fieldset {
    border: 0;
    padding: 0;
    margin: 0;
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 0.7rem;
  }
  label {
    display: grid;
    gap: 0.3rem;
  }
  input {
    min-width: 0;
    width: 100%;
    box-sizing: border-box;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  small {
    opacity: 0.75;
  }
</style>
