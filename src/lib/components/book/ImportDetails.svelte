<script lang="ts">
  import type { ImportSummary } from '../start/import-summary';
  let { summary }: { summary: ImportSummary } = $props();
</script>

<section class="import-details" data-testid="import-summary">
  <h4>Imported from {summary.fileName}</h4>
  <dl>
    <div>
      <dt>Characters</dt>
      <dd data-testid="import-chars">{summary.chars.toLocaleString()}</dd>
    </div>
    <div>
      <dt>Chapters</dt>
      <dd data-testid="import-chapters">{summary.chapters}</dd>
    </div>
    <div>
      <dt>Segments</dt>
      <dd data-testid="import-segments">{summary.segments.toLocaleString()}</dd>
    </div>
    <div>
      <dt>Extraction</dt>
      <dd data-testid="import-ms">{summary.extractMs} ms</dd>
    </div>
    <div>
      <dt>Segmentation</dt>
      <dd data-testid="import-segment-ms">{summary.segmentMs} ms</dd>
    </div>
    <div>
      <dt>Segment budget</dt>
      <dd data-testid="import-budget">
        {summary.budget.target_chars} target / {summary.budget.cap_chars} max chars
      </dd>
    </div>
  </dl>
  <pre class="preview" data-testid="import-preview">{summary.preview}</pre>
</section>

<style>
  .import-details {
    margin-top: 1rem;
  }
  dl {
    display: flex;
    gap: 1.5rem;
    margin: 0.5rem 0 0.75rem;
    flex-wrap: wrap;
  }
  dt {
    font-size: 0.8rem;
    opacity: 0.7;
  }
  dd {
    margin: 0;
    font-weight: 600;
  }
  .preview {
    max-height: 14rem;
    overflow: auto;
    white-space: pre-wrap;
    background: color-mix(in srgb, var(--fg) 8%, transparent);
    padding: 0.75rem;
    border-radius: 6px;
  }
</style>
