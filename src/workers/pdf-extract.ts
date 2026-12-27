/**
 * Text-native PDF extraction (M11.1).
 *
 * pdf.js is imported lazily (dynamic import from text.worker.ts) so EPUB/TXT
 * imports never download or parse it. The pdf.js worker runs as a nested
 * worker through `GlobalWorkerOptions.workerPort`; its URL comes from a
 * Vite `?url` import, which stays correct under a relative base like every
 * other worker asset (M09.9).
 *
 * Extracted pages become plain text that enters the shared Python text
 * path (`extract_text` → `segment_text`) exactly like a TXT import, which
 * is what makes this a single extractor interface (M11.5):
 *   EPUB → python extract_epub
 *   TXT  → python extract_text
 *   PDF  → pdf.js here → python extract_text (same normalizer/segmenter)
 *
 * Pure geometry/paragraph/marker logic lives in `../lib/text/pdf-text.ts`.
 */
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  assemblePdfPage,
  assemblePdfText,
  buildMarkedText,
  countMarkers,
  isLikelyScanned,
  isPredominantlyRotated,
  rotatedShare,
  stripRunningEdgeLines,
  type PdfTextItem
} from '../lib/text/pdf-text';

export interface PdfExtractResult {
  text: string;
  pages: number;
  chars: number;
  chapters: number;
}

// pdf.js proxy types are structural; outline entries are loosely typed.
type PdfDocProxy = Awaited<ReturnType<typeof getDocument>['promise']>;

async function resolveOutline(doc: PdfDocProxy): Promise<Map<number, string>> {
  const byPage = new Map<number, string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let outline: any[];
  try {
    outline = (await doc.getOutline()) ?? [];
  } catch {
    return byPage;
  }
  for (const entry of outline) {
    const title = typeof entry?.title === 'string' ? entry.title.trim() : '';
    if (title === '') continue;
    try {
      const dest =
        typeof entry.dest === 'string' ? await doc.getDestination(entry.dest) : entry.dest;
      if (!Array.isArray(dest) || dest.length === 0) continue;
      const pageIndex = await doc.getPageIndex(dest[0]);
      if (!byPage.has(pageIndex)) byPage.set(pageIndex, title);
    } catch {
      // Unresolvable destination: skip this entry, keep the rest.
    }
  }
  return byPage;
}

export async function extractPdfText(buffer: ArrayBuffer): Promise<PdfExtractResult> {
  const port = new Worker(pdfWorkerUrl, { type: 'module', name: 'pandrator-pdfjs' });
  GlobalWorkerOptions.workerPort = port;
  // pdf.js does not own an externally provided port; we terminate it below.
  let task: ReturnType<typeof getDocument> | null = null;
  try {
    task = getDocument({
      data: new Uint8Array(buffer.slice(0)),
      // Untrusted input: never load embedded/system fonts during extraction.
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0
    });
    const doc = await task.promise;
    const outlineByPage = await resolveOutline(doc);

    const pages: PdfTextItem[][] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent({ includeMarkedContent: false });
      const items: PdfTextItem[] = [];
      for (const raw of content.items) {
        if (!('str' in raw)) continue;
        const transform = raw.transform as number[];
        const fontSize = Math.hypot(transform[0], transform[1]) || 10;
        items.push({
          str: raw.str,
          x: transform[4],
          y: transform[5],
          fontSize,
          width: raw.width,
          rotation: (Math.atan2(transform[1], transform[0]) * 180) / Math.PI
        });
      }
      pages.push(items);
      page.cleanup();
    }

    if (isPredominantlyRotated(pages)) {
      const error = new Error(
        `${Math.round(rotatedShare(pages) * 100)}% of this PDF's text is rotated ` +
          '(sideways); upright text only is supported. Rotate/flatten the pages ' +
          'or import a text-based EPUB/TXT/PDF.'
      );
      error.name = 'RotatedPdfError';
      throw error;
    }
    const cleaned = stripRunningEdgeLines(pages);
    const rawText = assemblePdfText(cleaned);
    if (isLikelyScanned(rawText.length, cleaned.length)) {
      const error = new Error(
        `This PDF has no extractable text (${rawText.length} characters across ` +
          `${cleaned.length} page${cleaned.length === 1 ? '' : 's'}); it looks like a scan. ` +
          'Run OCR on it first, or import a text-based EPUB/TXT/PDF.'
      );
      error.name = 'ScannedPdfError';
      throw error;
    }
    const text = buildMarkedText(
      cleaned.map((page) => assemblePdfPage(page)),
      outlineByPage
    );
    return {
      text,
      pages: pages.length,
      chars: text.length,
      chapters: countMarkers(text)
    };
  } finally {
    if (task !== null) {
      await task.destroy().catch(() => {});
    }
    GlobalWorkerOptions.workerPort = null;
    port.terminate();
  }
}
