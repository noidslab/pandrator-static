<script lang="ts">
  import type { BookSession } from '../../book/session.svelte';
  import type { ImportSummary } from '../start/import-summary';
  import BookDetails from '../BookDetails.svelte';
  import AdvancedOptions from './AdvancedOptions.svelte';
  import ChapterList from './ChapterList.svelte';
  import ConvertCard from './ConvertCard.svelte';
  import ListenCard from './ListenCard.svelte';
  import SaveCard from './SaveCard.svelte';

  let { session, imported }: { session: BookSession; imported: ImportSummary | null } = $props();
</script>

{#if !session.loaded}
  <p role="status">Opening your book…</p>
{:else}
  <BookDetails projectId={session.project.id} onchange={() => session.refreshProject()} />
  <ConvertCard {session} />
  <ListenCard {session} />
  <SaveCard {session} />
  <ChapterList {session} />
  <AdvancedOptions {session} {imported} />
{/if}
