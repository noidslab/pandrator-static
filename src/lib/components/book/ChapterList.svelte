<script lang="ts">
  import type { BookSession } from '../../book/session.svelte';
  import type { ChapterRecord, SegmentRecord } from '../../storage/types';
  import { chapterIsIncluded, defaultSkipReason } from '../../text/narration-scope';
  import { engineForVoice } from '../../tts/voices';
  import { groupBy } from '../../util/group-by';

  let { session }: { session: BookSession } = $props();

  const PAGE_SIZE = 6;
  const MAX_FOUND = 20;
  let openChapter = $state<string | null>(null);
  let page = $state(0);
  let query = $state('');
  let busy = $state(false);
  let error = $state('');

  const passages = $derived(groupBy(session.segments, (segment) => segment.chapterId));
  const included = $derived(session.chapters.filter(chapterIsIncluded).length);
  const wanted = $derived(query.trim().toLowerCase());
  const chapters = $derived(
    session.chapters.filter((chapter) => chapter.title.toLowerCase().includes(wanted))
  );
  const found = $derived(
    wanted.length < 3
      ? []
      : session.segments.filter((segment) => segment.speechText.toLowerCase().includes(wanted))
  );
  // Kokoro reads the same text the same way every time.
  const canRepeat = $derived(engineForVoice(session.settings.voice) !== 'kokoro');

  const currentChapter = $derived(
    session.segments.find(({ id }) => id === session.current)?.chapterId
  );

  function toggle(chapter: ChapterRecord): void {
    openChapter = openChapter === chapter.id ? null : chapter.id;
    page = 0;
  }

  async function narrate(chapter: ChapterRecord, include: boolean): Promise<void> {
    busy = true;
    error = '';
    try {
      await session.narrateChapter(chapter.id, include);
    } catch (cause) {
      error = String(cause);
    } finally {
      busy = false;
    }
  }

  function readyIn(chapterId: string): number {
    return (passages.get(chapterId) ?? []).filter(({ id }) => session.takes.has(id)).length;
  }
</script>

{#snippet passageRow(segment: SegmentRecord, narrated: boolean)}
  <div
    class="passage"
    class:current={segment.id === session.current}
    data-testid="passage"
    data-segment-id={segment.id}
  >
    <button
      class="icon"
      aria-label={`Play from passage ${segment.ordinal + 1}`}
      title="Play from here"
      disabled={!narrated || !session.canPlay(segment.id)}
      onclick={() => session.play(segment.id)}>▶</button
    >
    <p>{segment.speechText}</p>
    {#if canRepeat && session.takes.has(segment.id)}
      <button
        class="quiet"
        disabled={session.wantedAgain.has(segment.id)}
        onclick={() => session.recordPassageAgain(segment.id)}
        >{session.wantedAgain.has(segment.id) ? 'Converting…' : 'Convert again'}</button
      >
    {/if}
  </div>
{/snippet}

<section aria-labelledby="chapters-heading">
  <div class="heading">
    <h3 id="chapters-heading">Chapters</h3>
    <span data-testid="chapters-meta"
      >{included === session.chapters.length
        ? 'Untick a chapter to leave it out'
        : `${included} of ${session.chapters.length} will be read`}</span
    >
    {#if session.chapters.length > 5 || session.segments.length > 30}
      <input
        type="search"
        aria-label="Find in this book"
        placeholder="Find in this book…"
        bind:value={query}
      />
    {/if}
  </div>
  {#if error}<p class="error" role="alert">{error}</p>{/if}

  {#if found.length > 0}
    <div class="reading" data-testid="found-passages">
      {#each found.slice(0, MAX_FOUND) as segment (segment.id)}
        {@render passageRow(
          segment,
          session.narrated.some(({ id }) => id === segment.id)
        )}
      {/each}
      {#if found.length > MAX_FOUND}
        <p class="hint">
          Showing the first {MAX_FOUND} of {found.length}. Add a word to narrow it down.
        </p>
      {/if}
    </div>
  {:else if wanted && chapters.length === 0}
    <p>Nothing matches “{query}”.</p>
  {/if}

  <div class="chapters" data-testid="chapters">
    {#each chapters as chapter (chapter.id)}
      {@const narrated = chapterIsIncluded(chapter)}
      {@const rows = passages.get(chapter.id) ?? []}
      {@const ready = readyIn(chapter.id)}
      {@const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))}
      <article
        class:skipped={!narrated}
        class:current={chapter.id === currentChapter}
        data-testid="chapter"
      >
        <div class="chapter-header">
          <button
            class="icon"
            aria-label={`Play ${chapter.title}`}
            title="Play this chapter"
            disabled={!session.canPlayChapter(chapter.id)}
            onclick={() => session.playChapter(chapter.id)}>▶</button
          >
          <button
            class="title"
            data-testid="chapter-toggle"
            aria-expanded={openChapter === chapter.id}
            onclick={() => toggle(chapter)}
          >
            <span>{chapter.title}</span>
            <small
              >{#if !narrated}Left out · {defaultSkipReason(chapter.title) ??
                  'your choice'}{:else if ready === 0}{rows.length}
                {rows.length === 1 ? 'passage' : 'passages'}{:else if ready < rows.length}{ready} of {rows.length}
                converted{:else}✓ Converted{/if}</small
            >
          </button>
          <input
            type="checkbox"
            aria-label={`Narrate ${chapter.title}`}
            title="Read this chapter aloud"
            checked={narrated}
            disabled={busy}
            onchange={(event) => void narrate(chapter, event.currentTarget.checked)}
          />
        </div>
        {#if openChapter === chapter.id}
          <div class="reading">
            {#each rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) as segment (segment.id)}
              {@render passageRow(segment, narrated)}
            {/each}
            {#if pages > 1}
              <nav aria-label="Chapter text pages">
                <button disabled={page === 0} onclick={() => page--}>Previous</button>
                <span>{page + 1} / {pages}</span>
                <button disabled={page >= pages - 1} onclick={() => page++}>Next</button>
              </nav>
            {/if}
          </div>
        {/if}
      </article>
    {/each}
  </div>
</section>

<style>
  .heading {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.4rem 0.8rem;
    margin: 1.6rem 0 0.8rem;
  }
  h3 {
    font-size: 1.1rem;
    margin: 0;
  }
  .heading span,
  .hint {
    font-size: 0.85rem;
    opacity: 0.7;
  }
  input[type='search'] {
    margin-left: auto;
    flex: 0 1 16rem;
    min-width: 0;
    padding: 0.45rem 0.6rem;
    border: 1px solid var(--line);
    border-radius: 0.4rem;
  }
  .chapters {
    border: 1px solid var(--line);
    border-radius: 0.6rem;
    overflow: hidden;
  }
  .chapters:empty {
    display: none;
  }
  article {
    min-width: 0;
  }
  article + article {
    border-top: 1px solid var(--line);
  }
  article.current > .chapter-header {
    background: color-mix(in srgb, var(--accent) 9%, transparent);
  }
  .skipped .title {
    opacity: 0.6;
  }
  .chapter-header {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.1rem 0.8rem 0.1rem 0.3rem;
  }
  .icon {
    flex: none;
    border-color: transparent;
    background: none;
    color: var(--accent);
    padding: 0.4rem 0.6rem;
  }
  .title {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 0.8rem;
    text-align: left;
    border-color: transparent;
    background: none;
    padding: 0.35rem 0.3rem;
    overflow-wrap: anywhere;
  }
  .title span {
    flex: 1 1 12rem;
  }
  .current .title span {
    font-weight: 600;
  }
  .title small {
    opacity: 0.7;
  }
  .title small::after {
    content: ' ▾';
    color: var(--accent);
  }
  .title[aria-expanded='true'] small::after {
    content: ' ▴';
  }
  input[type='checkbox'] {
    accent-color: var(--accent);
    width: 1rem;
    height: 1rem;
  }
  .reading {
    padding: 0.4rem 0.6rem 0.8rem;
    border-top: 1px solid var(--line);
  }
  .passage {
    display: flex;
    align-items: flex-start;
    gap: 0.4rem;
    padding: 0.4rem 0;
    border-radius: 0.4rem;
  }
  .passage.current {
    background: color-mix(in srgb, var(--accent) 9%, transparent);
  }
  .passage p {
    flex: 1;
    min-width: 0;
    margin: 0.25rem 0;
    font-family: Georgia, serif;
    font-size: 1.02rem;
    line-height: 1.7;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .passage .quiet {
    flex: none;
    margin: 0.35rem 0.4rem 0 0;
  }
  nav {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-top: 0.6rem;
    font-size: 0.85rem;
  }
  .error {
    color: var(--bad);
  }
</style>
