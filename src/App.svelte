<script lang="ts">
  import { onMount } from 'svelte';
  import { BookSession } from './lib/book/session.svelte';
  import {
    busyInOtherTab,
    openedBook,
    otherBooks,
    rememberOpened,
    removeBook
  } from './lib/book/workspace';
  import { formatBytes } from './lib/assets/model-manifest';
  import Book from './lib/components/book/Book.svelte';
  import CapabilityReport from './lib/components/CapabilityReport.svelte';
  import ClearBook from './lib/components/ClearBook.svelte';
  import ImportBook from './lib/components/start/ImportBook.svelte';
  import OtherBooks from './lib/components/start/OtherBooks.svelte';
  import type { ImportSummary } from './lib/components/start/import-summary';
  import OfflineStatus from './lib/components/OfflineStatus.svelte';
  import { runCapabilityCheck, type CapabilityResult } from './lib/capabilities';
  import { activeRecording } from './lib/jobs/recorder';
  import { getRecord, kvGet, kvSet } from './lib/storage/db';
  import { estimateStorage, requestPersistence } from './lib/storage/quota';
  import { reconcileOnStartup } from './lib/storage/recovery';
  import type { ProjectRecord } from './lib/storage/types';
  import { initOfflineTracking } from './lib/offline';

  let session = $state.raw<BookSession | null>(null);
  let imported = $state.raw<ImportSummary | null>(null);
  /** Books left from versions that kept several; only the start page shows them. */
  let others = $state.raw<ProjectRecord[]>([]);
  /** The book the user is asked about, and the file they dropped on it, if any. */
  let clearing = $state.raw<{ project: ProjectRecord; dropped?: string } | null>(null);
  let capabilities = $state<CapabilityResult[] | null>(null);
  let capabilitiesHidden = $state(false);
  let recovering = $state(true);
  let storage = $state('');

  async function openBook(project: ProjectRecord, unfinished: string[] = []): Promise<void> {
    const opened = new BookSession(project);
    session = opened;
    try {
      await rememberOpened(project);
      await opened.load();
      opened.resume(unfinished);
    } catch (error) {
      opened.notice = `Could not open this book completely: ${String(error)}`;
      opened.loaded = true;
    }
  }

  async function closeBook(): Promise<void> {
    await session?.leave();
    session = null;
    imported = null;
    others = await otherBooks();
  }

  async function bookAdded(summary: ImportSummary): Promise<void> {
    imported = summary;
    void openBook(summary.project);
    // Ask once that the browser does not throw books away when the disk is full.
    if (await kvGet('settings:askedToKeep')) return;
    await kvSet('settings:askedToKeep', true);
    await requestPersistence();
  }

  async function clearBook(project: ProjectRecord): Promise<void> {
    if (await busyInOtherTab(session?.saving != null))
      throw new Error('Another tab is converting or saving. Close that tab first.');
    if (session?.project.id === project.id) await session.leave();
    await removeBook(project.id);
    await closeBook();
    clearing = null;
    window.scrollTo(0, 0);
  }

  /** Another tab may have cleared this book or added one. */
  async function followOtherTab(): Promise<void> {
    if (document.hidden || recovering || clearing || activeRecording() || session?.saving) return;
    const opened = await openedBook();
    if (opened?.id === session?.project.id) return;
    await closeBook();
    if (opened) await openBook(opened);
  }

  async function start(): Promise<void> {
    try {
      const { interruptedJobs } = await reconcileOnStartup();
      const project = await openedBook();
      if (project) {
        // After a reload, recording goes on as if nothing had happened. After the
        // tab was closed it waits for the user.
        const [navigation] = performance.getEntriesByType('navigation');
        const reloaded = (navigation as PerformanceNavigationTiming | undefined)?.type === 'reload';
        const jobs = reloaded
          ? await Promise.all(interruptedJobs.map((id) => getRecord('jobs', id)))
          : [];
        const job = jobs.find((entry) => entry?.projectId === project.id);
        void openBook(project, job?.manifestSegmentIds);
      } else others = await otherBooks();
    } catch (error) {
      console.warn('startup recovery failed', error);
    } finally {
      recovering = false;
    }
  }

  onMount(() => {
    // Addresses of earlier versions named a screen.
    if (window.location.hash)
      history.replaceState(null, '', window.location.pathname + window.location.search);
    initOfflineTracking();
    runCapabilityCheck()
      .then((results) => {
        capabilities = results;
      })
      .catch(() => {
        capabilities = [];
      });
    void start();
  });

  const blocked = $derived(
    capabilities !== null && capabilities.some((entry) => entry.required && !entry.ok)
  );

  async function showStorage(): Promise<void> {
    const { usageBytes, quotaBytes } = await estimateStorage();
    storage =
      usageBytes === null || quotaBytes === null
        ? ''
        : `Storage in use: ${formatBytes(usageBytes)} of ${formatBytes(quotaBytes)}`;
  }
</script>

<svelte:document onvisibilitychange={() => void followOtherTab()} />
<!-- Without this, a file dropped beside the target would replace the page. -->
<svelte:window
  ondragover={(event) => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  }}
  ondrop={(event) => {
    const file = event.dataTransfer?.files[0];
    if (!file) return;
    event.preventDefault();
    if (session) clearing = { project: session.project, dropped: file.name };
  }}
/>

<div class="shell">
  <header class="topbar">
    <h1>Pandrator <span class="edition">Browser</span></h1>
    {#if session}
      <button
        class="clear"
        data-testid="clear-book"
        onclick={() => (clearing = session && { project: session.project })}
        >Clear and start over</button
      >
    {:else}
      <p class="tagline">Your books, read aloud. Made on this device.</p>
    {/if}
  </header>

  {#if capabilities !== null && blocked}
    <CapabilityReport results={capabilities} />
  {:else}
    <main class="panel" id="main">
      {#if recovering}
        <p role="status">Restoring saved progress…</p>
      {:else if session}
        {#key session}<Book {session} {imported} />{/key}
      {:else}
        <ImportBook onCreated={(summary) => void bookAdded(summary)} onRestored={openBook} />
        {#if others.length > 0}
          <OtherBooks
            books={others}
            onopen={(project) => void openBook(project)}
            onremove={(project) => (clearing = { project })}
          />
        {/if}
      {/if}
    </main>
  {/if}

  <footer class="foot">
    <p>
      Everything happens on this device. Keep this tab open while a book is being converted. Your
      book, its audio and your place stay here when you close or refresh the page.
    </p>
    <details class="device-settings" ontoggle={() => void showStorage()}>
      <summary>Device &amp; offline</summary>
      <OfflineStatus />
      {#if storage}<p data-testid="storage">{storage}</p>{/if}
      {#if capabilities !== null && !blocked && !capabilitiesHidden}<CapabilityReport
          results={capabilities}
          ondismiss={() => (capabilitiesHidden = true)}
        />{/if}
    </details>
  </footer>
</div>

{#if clearing}
  {@const { project, dropped } = clearing}
  <ClearBook
    {project}
    {dropped}
    onclear={() => clearBook(project)}
    onclose={() => (clearing = null)}
  />
{/if}

<style>
  .shell {
    max-width: 52rem;
    margin: 0 auto;
    padding: 1.25rem 1rem 3rem;
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }
  .topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.3rem 1rem;
    min-height: 2.6rem;
  }
  .topbar h1 {
    margin: 0;
    font-size: 1.35rem;
  }
  .edition {
    color: var(--accent);
    font-weight: 600;
  }
  .tagline {
    margin: 0;
    opacity: 0.8;
    font-size: 0.95rem;
  }
  .clear:not(:disabled):hover {
    border-color: var(--bad);
    color: var(--bad);
  }
  main {
    min-height: 14rem;
  }
  .foot {
    font-size: 0.85rem;
    opacity: 0.8;
  }
  .foot p {
    margin: 0 0 0.6rem;
  }
  .device-settings summary {
    cursor: pointer;
    margin-bottom: 0.4rem;
  }
</style>
