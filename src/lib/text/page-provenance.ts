/**
 * Page provenance for PDF imports (M11.4).
 *
 * `buildMarkedText` injects `[[Page]]N` blocks between pages; the shared
 * Python segmenter keeps them as ordinary blocks (it only special-cases
 * `[[Chapter]]`), so by the time segmentation returns they sit either as
 * marker-only segments or — defensively — embedded in a segment's text.
 * This pass consumes them: it splits segments where a marker lands
 * mid-segment, drops marker-only segments, promotes their boundary pause
 * onto the previous output segment (so a paragraph/chapter pause is never
 * lost), and records the 1-based source page every following segment came
 * from. Only PDF imports run it; other formats never see the marker.
 */
import type { BoundaryAfter } from '../storage/types';
import { PAGE_MARKER } from './pdf-text';

/** The segmenter normalizes marker lines like sentences (`[[Page]]2.`). */
const PAGE_MARKER_RE = /\[\[Page\]\]\s*(\d+)[.!?]*/g;

export interface SourceSegment {
  text: string;
  boundaryAfter: BoundaryAfter;
}

export interface ProvenancedSegment<T> {
  text: string;
  boundaryAfter: BoundaryAfter;
  sourcePage?: number;
  /** The input segment this output came from (splits share one source). */
  source: T;
}

const RANK: Record<BoundaryAfter, number> = { none: 0, paragraph: 1, chapter: 2 };

function stronger(a: BoundaryAfter, b: BoundaryAfter): BoundaryAfter {
  return RANK[a] >= RANK[b] ? a : b;
}

export function hasPageMarkers(text: string): boolean {
  PAGE_MARKER_RE.lastIndex = 0;
  return PAGE_MARKER_RE.test(text);
}

/**
 * Consume `[[Page]]` markers across a chapter-ordered list of segments.
 * Output order and cardinality follow the input except where a segment
 * splits at an embedded marker; every output keeps its original source
 * object so chapter membership survives the pass.
 */
export function consumePageMarkers<T extends SourceSegment>(
  segments: readonly T[]
): ProvenancedSegment<T>[] {
  const out: ProvenancedSegment<T>[] = [];
  let cursor: number | undefined;

  for (const segment of segments) {
    PAGE_MARKER_RE.lastIndex = 0;
    const matches = [...segment.text.matchAll(PAGE_MARKER_RE)];
    if (matches.length === 0) {
      out.push({
        text: segment.text,
        boundaryAfter: segment.boundaryAfter,
        sourcePage: cursor,
        source: segment
      });
      continue;
    }

    interface Part {
      text: string;
      page: number | undefined;
    }
    const parts: Part[] = [];
    let lastIndex = 0;
    for (const match of matches) {
      const before = segment.text.slice(lastIndex, match.index ?? 0);
      if (before.trim() !== '') parts.push({ text: before, page: cursor });
      cursor = Number(match[1]);
      lastIndex = (match.index ?? 0) + match[0].length;
    }
    const tail = segment.text.slice(lastIndex);
    if (tail.trim() !== '') parts.push({ text: tail, page: cursor });

    if (parts.length === 0) {
      // Marker-only segment: drop it, but keep its pause on the previous
      // output segment so boundary-based spacing is unchanged.
      if (out.length > 0) {
        const prev = out[out.length - 1];
        prev.boundaryAfter = stronger(prev.boundaryAfter, segment.boundaryAfter);
      }
      continue;
    }

    parts.forEach((part, index) => {
      out.push({
        text: part.text,
        // Internal splits replace what was one segment: no pause inside.
        // The final part keeps the original trailing boundary.
        boundaryAfter: index === parts.length - 1 ? segment.boundaryAfter : 'none',
        sourcePage: part.page,
        source: segment
      });
    });
  }
  return out;
}

/** Marker-only segments produced by the segmenter, for capability checks. */
export const PAGE_MARKER_PREFIX = PAGE_MARKER;
