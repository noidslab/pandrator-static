/**
 * Pure text-native PDF helpers (M11.1–M11.5).
 *
 * Kept free of pdfjs-dist so the geometry/paragraph assembly and chapter
 * marking are unit-testable in Node and reusable by any extractor; the
 * pdf.js orchestration lives in `src/workers/pdf-extract.ts`, which
 * text.worker.ts loads lazily.
 *
 * Reading-order work (M11.2/M11.5): two-column pages are split at the
 * gutter and read left column then right, running edge lines (headers,
 * footers, page numbers) repeat-verified across pages are dropped, and
 * predominantly rotated documents are rejected rather than narrated in a
 * bogus order.
 */

export const CHAPTER_MARKER = '[[Chapter]]';

/**
 * Page provenance marker injected between PDF pages (M11.4). It travels
 * through `segment_text` as an ordinary block (never as a chapter), is
 * consumed by `createProjectFromImport`, and never reaches speech text.
 */
export const PAGE_MARKER = '[[Page]]';

export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  fontSize: number;
  width: number;
  /** Text angle in degrees (0 = upright); missing means upright. */
  rotation?: number;
}

/** Heading lines promoted to chapters when the document has no outline. */
const HEADING_LINE_RE = new RegExp(
  `^\\s*(chapter|part|book|section|prologue|epilogue|introduction|preface|afterword)\\b`,
  'i'
);
const HEADING_MAX_CHARS = 80;

/**
 * A PDF with (almost) no text layer is almost certainly a scan. OCR is
 * out of scope (M12.4), so fail early with a clear, actionable error.
 */
export function isLikelyScanned(chars: number, numPages: number): boolean {
  const minChars = numPages >= 3 ? numPages * 30 : 50;
  return chars < minChars;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** Fold a text angle into (-90, 90] so 180°-flipped text still counts as upright. */
function foldAngle(degrees: number): number {
  let angle = ((degrees % 180) + 180) % 180;
  if (angle > 90) angle -= 180;
  return angle;
}

/** Share of characters drawn sideways (beyond ±10° of upright). */
export function rotatedShare(pages: readonly PdfTextItem[][]): number {
  let total = 0;
  let rotated = 0;
  for (const page of pages) {
    for (const item of page) {
      const chars = item.str.length;
      if (chars === 0) continue;
      total += chars;
      if (Math.abs(foldAngle(item.rotation ?? 0)) > 10) rotated += chars;
    }
  }
  return total === 0 ? 0 : rotated / total;
}

/**
 * Sideways text yields meaningless reading order, and OCR/rotation
 * correction is out of scope — reject honestly instead of narrating a
 * scrambled page (M11.3/M11.5). Minority rotated fragments (watermarks,
 * stamps) are dropped during line grouping instead.
 */
export function isPredominantlyRotated(pages: readonly PdfTextItem[][]): boolean {
  return rotatedShare(pages) > 0.5;
}

interface ItemLine {
  y: number;
  fontSize: number;
  items: PdfTextItem[];
}

function groupItemLines(items: readonly PdfTextItem[]): ItemLine[] {
  const upright = items
    .filter((item) => item.str !== '' && Math.abs(foldAngle(item.rotation ?? 0)) <= 10)
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: ItemLine[] = [];
  for (const item of upright) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(item.y - last.y) <= Math.max(2, item.fontSize * 0.5)) {
      last.items.push(item);
      last.fontSize = Math.max(last.fontSize, item.fontSize);
    } else {
      lines.push({ y: item.y, fontSize: item.fontSize, items: [item] });
    }
  }
  for (const line of lines) line.items.sort((a, b) => a.x - b.x);
  return lines;
}

function renderLineText(line: ItemLine): string {
  let text = '';
  let prevEnd: number | null = null;
  for (const item of line.items) {
    if (prevEnd !== null) {
      const gap = item.x - prevEnd;
      if (gap > Math.max(1, item.fontSize * 0.22)) text += ' ';
    }
    text += item.str;
    prevEnd = item.x + item.width;
  }
  return text.trim();
}

/**
 * Detect a two-column layout: a wide gutter gap on at least 40% of the
 * multi-word lines (never fewer than two). Returns the lines split into
 * left and right columns, or null for a single-column page. Spanning
 * lines (titles) without a qualifying gap stay in the left column.
 */
function splitColumns(lines: readonly ItemLine[]): { left: ItemLine[]; right: ItemLine[] } | null {
  const candidates = lines.filter((line) => line.items.length >= 2);
  if (candidates.length < 2) return null;
  // A gutter is far wider than any justified word gap (≤~1.5em in practice).
  const threshold = Math.max(14, median(candidates.map((line) => line.fontSize)) * 2);
  const widestGap = (line: ItemLine): number => {
    let widest = 0;
    for (let i = 1; i < line.items.length; i += 1) {
      widest = Math.max(widest, line.items[i].x - (line.items[i - 1].x + line.items[i - 1].width));
    }
    return widest;
  };
  const evidence = candidates.filter((line) => widestGap(line) > threshold).length;
  if (evidence < Math.max(2, Math.ceil(candidates.length * 0.4))) return null;

  const left: ItemLine[] = [];
  const right: ItemLine[] = [];
  for (const line of lines) {
    let splitAt = -1;
    let best = threshold;
    for (let i = 1; i < line.items.length; i += 1) {
      const gap = line.items[i].x - (line.items[i - 1].x + line.items[i - 1].width);
      if (gap > best) {
        best = gap;
        splitAt = i;
      }
    }
    if (splitAt < 0) {
      left.push(line); // full-width line: heading/title spanning the columns
      continue;
    }
    const rest = line.items.slice(splitAt);
    left.push({ ...line, items: line.items.slice(0, splitAt) });
    right.push({
      y: line.y,
      fontSize: rest.reduce((max, item) => Math.max(max, item.fontSize), rest[0].fontSize),
      items: rest
    });
  }
  return { left, right };
}

/**
 * Group one page's text items into visual lines, split a two-column
 * layout at the gutter (left column read before right), then lines into
 * a paragraph string: single newline between consecutive lines, blank
 * line when the vertical gap jumps or the font size grows (headings),
 * which is the paragraph convention `extract_text` documents for TXT.
 */
export function assemblePdfPage(items: readonly PdfTextItem[]): string {
  const lines = groupItemLines(items);
  if (lines.length === 0) return '';
  const columns = splitColumns(lines);
  const ordered = columns !== null ? [...columns.left, ...columns.right] : lines;

  const rendered: { text: string; y: number; fontSize: number }[] = [];
  for (const line of ordered) {
    const text = renderLineText(line);
    if (text !== '') rendered.push({ text, y: line.y, fontSize: line.fontSize });
  }
  if (rendered.length === 0) return '';

  const gaps: number[] = [];
  for (let i = 1; i < rendered.length; i += 1) {
    gaps.push(rendered[i - 1].y - rendered[i].y);
  }
  const positiveGaps = gaps.filter((gap) => gap > 0);
  const medianGap = positiveGaps.length > 0 ? median(positiveGaps) : medianGapFallback(rendered);
  const medianFont = median(rendered.map((line) => line.fontSize));

  let out = rendered[0].text;
  for (let i = 1; i < rendered.length; i += 1) {
    const gap = rendered[i - 1].y - rendered[i].y;
    const blank =
      gap > medianGap * 1.7 ||
      rendered[i].fontSize > medianFont * 1.2 ||
      rendered[i - 1].fontSize > medianFont * 1.2;
    out += blank ? `\n\n${rendered[i].text}` : `\n${rendered[i].text}`;
  }
  return out;
}

function medianGapFallback(rendered: readonly { fontSize: number }[]): number {
  return rendered.length > 0 ? median(rendered.map((line) => line.fontSize)) * 1.3 : 12;
}

export function assemblePdfText(pages: readonly PdfTextItem[][]): string {
  return pages
    .map((page) => assemblePdfPage(page))
    .filter((text) => text !== '')
    .join('\n\n');
}

/**
 * Edge-line key. Punctuation drops and case folds, digits stay (so
 * "Chapter 1" and "Chapter 2" keep distinct keys — headings must never
 * collapse together); letterless lines (page numbers, rules) share one
 * sentinel so "— 12 —" and "13" strip together.
 */
function normalizeEdgeText(text: string): string {
  const cleaned = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned === '' || !/\p{L}/u.test(cleaned)) return ' pagenum';
  return cleaned;
}

/**
 * Drop running headers/footers/page numbers (M11.5): a line in the top
 * or bottom band of a page whose normalized text reappears as an edge
 * line on >= max(3, 40% of pages) distinct pages is removed everywhere.
 * Body text never qualifies because its wording differs per page.
 */
export function stripRunningEdgeLines(pages: readonly PdfTextItem[][]): PdfTextItem[][] {
  if (pages.length < 3) return pages.map((page) => [...page]);

  const counts = new Map<string, number>();
  const perPageEdge: { key: string; items: PdfTextItem[] }[][] = pages.map((page) => {
    const lines = groupItemLines(page);
    if (lines.length === 0) return [];
    const ys = lines.map((line) => line.y);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const band = Math.max(6, (maxY - minY) * 0.12);
    const edges: { key: string; items: PdfTextItem[] }[] = [];
    for (const line of lines) {
      if (line.y >= maxY - band || line.y <= minY + band) {
        const key = normalizeEdgeText(renderLineText(line)) || ' pagenum';
        edges.push({ key, items: line.items });
      }
    }
    return edges;
  });
  for (const edges of perPageEdge) {
    for (const key of new Set(edges.map((edge) => edge.key))) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const threshold = Math.max(3, Math.ceil(pages.length * 0.4));
  const strip = new Set<string>();
  for (const [key, count] of counts) {
    if (count >= threshold) strip.add(key);
  }
  if (strip.size === 0) return pages.map((page) => [...page]);

  return pages.map((page, index) => {
    const doomed = new Set<PdfTextItem>();
    for (const edge of perPageEdge[index]) {
      if (strip.has(edge.key)) for (const item of edge.items) doomed.add(item);
    }
    return page.filter((item) => !doomed.has(item));
  });
}

function normalizeTitle(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const WORD_RE = /\p{L}+(?:[-‐]\p{L}+)*/gu;
/** A word broken at a line end: "extraor-" + "dinary". U+00AD is always a break. */
const LINE_BREAK_WORD_RE = /(\p{L}+(?:[-‐]\p{L}+)*)([-‐\u00AD])\n(\p{Ll}[^\s]*)[ ]?/gu;

/**
 * Rejoin words that typesetting split across lines. The book itself decides
 * whether the hyphen was real: a spelling used elsewhere in the text wins
 * ("well-known"), otherwise the hyphen was only typographic.
 */
export function joinBrokenWords(text: string): string {
  const counts = new Map<string, number>();
  // Words touching a line-end hyphen are the question, not evidence.
  for (const match of text.replace(LINE_BREAK_WORD_RE, '\n').matchAll(WORD_RE)) {
    const word = match[0].toLowerCase().replaceAll('‐', '-');
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return text.replace(LINE_BREAK_WORD_RE, (_match, head: string, hyphen: string, tail: string) => {
    const rest = /^\p{L}+/u.exec(tail)?.[0] ?? '';
    const joined = counts.get((head + rest).toLowerCase()) ?? 0;
    const hyphenated = counts.get(`${head}-${rest}`.toLowerCase()) ?? 0;
    const keep = hyphen !== '\u00AD' && hyphenated > joined;
    return `${head}${keep ? '-' : ''}${tail}\n`;
  });
}

/** Lines at least this long came from running text, not from a heading. */
const RUNNING_LINE_CHARS = 40;

/** True when a sentence runs over the page turn between these two pages. */
function continuesOnNextPage(previous: string, next: string): boolean {
  const lastLine = previous.slice(previous.lastIndexOf('\n') + 1).trim();
  if (lastLine === '' || lastLine.startsWith(CHAPTER_MARKER)) return false;
  if (/[.!?…:]["'”’»)\]]*$/u.test(lastLine)) return false;
  if (/^["'“‘(]?\p{Ll}/u.test(next)) return true;
  return lastLine.length >= RUNNING_LINE_CHARS && /^["'“‘(]?\p{Lu}/u.test(next);
}

/**
 * Put the page marker where the page's first new sentence starts. A marker in
 * its own paragraph would end the running sentence with a false full stop.
 */
function markAfterRunningSentence(text: string, marker: string): string {
  const paragraphEnd = text.indexOf('\n\n');
  const paragraph = paragraphEnd < 0 ? text : text.slice(0, paragraphEnd);
  const sentence = /[.!?…]["'”’»)\]]*(?=\s+["'“‘(]?\p{Lu})/u.exec(paragraph);
  if (sentence) {
    const at = sentence.index + sentence[0].length;
    return `${text.slice(0, at)}\n${marker} ${text.slice(at).trimStart()}`;
  }
  return paragraphEnd < 0
    ? `${text}\n\n${marker}`
    : `${paragraph}\n\n${marker}${text.slice(paragraphEnd)}`;
}

/**
 * Insert `[[Chapter]]Title` marker lines: outline titles at the first
 * non-empty page at/after their target page (replacing a duplicate body
 * heading line), or, when there is no outline, conservative heading lines.
 */
export function buildMarkedText(
  pageTexts: readonly string[],
  outlineByPage: ReadonlyMap<number, string>
): string {
  const useOutline = outlineByPage.size > 0;
  let marked = '';
  let pendingTitle: string | null = null;

  for (let pageIndex = 0; pageIndex < pageTexts.length; pageIndex += 1) {
    let text = pageTexts[pageIndex];
    if (outlineByPage.has(pageIndex)) {
      pendingTitle = outlineByPage.get(pageIndex) ?? null;
    }
    if (text === '') continue;

    if (useOutline && pendingTitle !== null) {
      const lines = text.split('\n');
      const firstIndex = lines.findIndex((line) => line.trim() !== '');
      const firstLine = firstIndex >= 0 ? lines[firstIndex].trim() : '';
      if (firstLine !== '' && normalizeTitle(firstLine) === normalizeTitle(pendingTitle)) {
        lines[firstIndex] = `${CHAPTER_MARKER}${pendingTitle}`;
        text = lines.join('\n');
      } else {
        // Marker as its own paragraph, mirroring the EPUB block structure.
        text = `${CHAPTER_MARKER}${pendingTitle}\n\n${text}`;
      }
      pendingTitle = null;
    } else if (!useOutline) {
      text = text
        .split('\n')
        .map((line) => {
          const trimmed = line.trim();
          if (
            trimmed.startsWith(CHAPTER_MARKER) ||
            trimmed.length > HEADING_MAX_CHARS ||
            !HEADING_LINE_RE.test(trimmed)
          ) {
            return line;
          }
          return `${CHAPTER_MARKER}${trimmed}`;
        })
        .join('\n');
    }

    // Page marker first, after all chapter transformations, so heading
    // detection still sees the original first line of the page.
    const marker = `${PAGE_MARKER}${pageIndex + 1}`;
    marked +=
      marked !== '' && continuesOnNextPage(marked, text)
        ? `\n${markAfterRunningSentence(text, marker)}`
        : `${marked === '' ? '' : '\n\n'}${marker}\n\n${text}`;
  }

  if (pendingTitle !== null && marked !== '') {
    marked = `${CHAPTER_MARKER}${pendingTitle}\n\n${marked}`;
  }
  return `${joinBrokenWords(marked).replace(/\n{3,}/g, '\n\n')}\n`;
}

export function countMarkers(text: string): number {
  let count = 0;
  for (const line of text.split('\n')) {
    if (line.trim().startsWith(CHAPTER_MARKER)) count += 1;
  }
  return count;
}
