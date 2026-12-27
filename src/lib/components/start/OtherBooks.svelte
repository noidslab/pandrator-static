<script lang="ts">
  /** Books from versions that kept several. It disappears with the last of them. */
  import type { ProjectRecord } from '../../storage/types';

  interface Props {
    books: ProjectRecord[];
    onopen: (project: ProjectRecord) => void;
    onremove: (project: ProjectRecord) => void;
  }
  let { books, onopen, onremove }: Props = $props();
</script>

<section aria-labelledby="others-heading" data-testid="other-books">
  <h3 id="others-heading">Still here from before</h3>
  <p>Books you added earlier. Open one to go on with it, or remove it to free the space.</p>
  <ul>
    {#each books as book (book.id)}
      <li>
        <span><strong>{book.title}</strong>{book.author ? ` · ${book.author}` : ''}</span>
        <button onclick={() => onopen(book)}>Open</button>
        <button onclick={() => onremove(book)}>Remove</button>
      </li>
    {/each}
  </ul>
</section>

<style>
  section {
    margin-top: 1.4rem;
    font-size: 0.9rem;
  }
  h3 {
    margin: 0;
    font-size: 1rem;
  }
  p {
    margin: 0.2rem 0 0.5rem;
    opacity: 0.75;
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
    gap: 0.5rem;
    padding: 0.5rem 0;
    border-top: 1px solid var(--line);
  }
  li span {
    flex: 1 1 14rem;
    overflow-wrap: anywhere;
  }
</style>
