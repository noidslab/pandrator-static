import { extractBookMetadata } from './book-metadata';
import { chapterIsIncluded } from './narration-scope';
/**
 * M05 project creation and review operations.
 *
 * Owns the immutable source (M05.3), deterministic segmentation persistence
 * (M05.5–M05.9), stable segment identity across resegmentation (M05.11) and
 * the pronunciation rule list (M05.10). Edits bump only the affected
 * segment's `textRevision`, so unrelated desired signatures — and their
 * takes — stay valid.
 */
import {
  chaptersForRevision,
  deleteRecord,
  getRecord,
  getDb,
  kvGet,
  kvSet,
  putRecord,
  segmentsForRevision
} from '../storage/db';
import { getFileStore } from '../storage/files';
import type {
  BoundaryAfter,
  ChapterRecord,
  ProjectRecord,
  SegmentRecord,
  SourceRecord
} from '../storage/types';
import type { ExtractTask, SegmentOutcome, ExtractOutcome, SegmentTask } from './import';
import { consumePageMarkers } from './page-provenance';
import type { ExtractionResult, ExtractProgress, SegmentBudget, SegmentResult } from './protocol';

/**
 * The worker-backed engine contract, structural so tests can drive the real
 * persistence code with a deterministic engine that speaks the same message
 * shapes as text.worker.ts.
 */
export interface TextEngineLike {
  extract(task: ExtractTask): Promise<ExtractOutcome>;
  segment(task: SegmentTask): Promise<SegmentOutcome>;
}

/** M05.2 main-thread pre-checks (the Python worker re-checks both budgets). */
export const IMPORT_LIMITS = {
  txtMaxBytes: 10 * 1024 * 1024,
  epubMaxZipBytes: 64 * 1024 * 1024
} as const;

/**
 * Archives and PDFs carry images and fonts, so their size says little about
 * the amount of text; only plain-text formats get the tight budget.
 */
export function assertImportSize(fileName: string, mediaType: string, bytes: number): void {
  const container =
    /\.(epub|docx|odt|pdf)$/i.test(fileName) ||
    mediaType === 'application/epub+zip' ||
    mediaType === 'application/pdf';
  const limit = container ? IMPORT_LIMITS.epubMaxZipBytes : IMPORT_LIMITS.txtMaxBytes;
  if (bytes <= limit) return;
  const megabytes = (value: number): string => `${Math.ceil(value / 1024 / 1024)} MB`;
  throw new ImportRejectedError(
    'LimitExceeded',
    container ? 'epub_too_large' : 'txt_too_large',
    `${fileName} is ${megabytes(bytes)}; the limit is ${megabytes(limit)}.`
  );
}

export function sha256Hex(data: Uint8Array): Promise<string> {
  return crypto.subtle
    .digest('SHA-256', data as unknown as BufferSource)
    .then((digest) =>
      [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
    );
}

// ---------------------------------------------------------------------------
// Pronunciation (M05.10): literal replacements applied to speech text only.
// Rules run sequentially in list order. Matching is exact-literal for
// case-sensitive rules and case-insensitive-literal (user text escaped, so
// regular-expression syntax is never interpreted) otherwise.
// ---------------------------------------------------------------------------

export interface PronunciationRule {
  find: string;
  replace: string;
  caseSensitive: boolean;
}

export function pronunciationKey(projectId: string): string {
  return `pronunciation:${projectId}`;
}

export function pronunciationRevKey(projectId: string): string {
  return `pronunciation:${projectId}:rev`;
}

export function applyPronunciation(text: string, rules: PronunciationRule[]): string {
  let result = text;
  for (const rule of rules) {
    if (!rule.find) continue;
    if (rule.caseSensitive) {
      result = result.split(rule.find).join(rule.replace);
    } else {
      const pattern = rule.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Replacement stays literal too: '$'-patterns are escaped before the
      // regex replace so users never see interpreted substitutions.
      const replacement = rule.replace.replace(/\$/g, '$$$$');
      result = result.replace(new RegExp(pattern, 'gi'), replacement);
    }
  }
  return result;
}

export async function getPronunciationRules(projectId: string): Promise<PronunciationRule[]> {
  const rules = await kvGet<PronunciationRule[]>(pronunciationKey(projectId));
  return Array.isArray(rules) ? rules : [];
}

/**
 * Persist the rule list and recompute speech text for every segment. Each
 * segment's `pronunciationRevision` bumps (the rule list changed), so every
 * desired signature changes — regeneration follows where speech text
 * actually differs, because the signature also hashes the speech text.
 */
export async function setPronunciationRules(
  projectId: string,
  rules: PronunciationRule[]
): Promise<number> {
  await kvSet(pronunciationKey(projectId), rules);
  const project = await getRequiredProject(projectId);
  const segments = await segmentsForRevision(projectId, project.activeRevisionId);
  const nextRev = ((await kvGet<number>(pronunciationRevKey(projectId))) ?? 0) + 1;
  await kvSet(pronunciationRevKey(projectId), nextRev);
  for (const segment of segments) {
    const speechText = applyPronunciation(segment.sourceText, rules);
    await putRecord('segments', { ...segment, speechText, pronunciationRevision: nextRev });
  }
  return nextRev;
}

// ---------------------------------------------------------------------------
// Import -> project (M05.1–M05.3)
// ---------------------------------------------------------------------------

export class ImportRejectedError extends Error {
  readonly code: string;
  readonly errorType: string;
  constructor(errorType: string, code: string, message: string) {
    super(message);
    this.name = 'ImportRejectedError';
    this.errorType = errorType;
    this.code = code;
  }
}

export interface CreateProjectInput {
  engine: TextEngineLike;
  fileName: string;
  bytes: Uint8Array;
  mediaType: string;
  language?: string;
  projectId?: string;
  runToken?: string;
  onExtractProgress?: (progress: ExtractProgress) => void;
}

export interface CreateProjectResult {
  project: ProjectRecord;
  chapters: ChapterRecord[];
  segments: SegmentRecord[];
  budget: SegmentBudget;
  /** Full extracted (cleaned) text — the review/preview source of truth. */
  extractedText: string;
  extractMs: number;
  segmentMs: number;
}

function uniqueId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().replaceAll('-', '')}`;
}

function outcomeToError(
  outcome: ExtractOutcome | SegmentOutcome,
  fallbackCode: string
): ImportRejectedError {
  if (outcome.kind === 'error') {
    return new ImportRejectedError(outcome.errorType, 'worker_error', outcome.error);
  }
  const result = outcome.result as ExtractionResult;
  if ('ok' in result && !result.ok) {
    return new ImportRejectedError(
      result.errorType ?? 'Rejected',
      result.errorCode ?? fallbackCode,
      result.message || `${result.category}: import rejected`
    );
  }
  return new ImportRejectedError('Rejected', fallbackCode, 'Import was rejected.');
}

export async function createProjectFromImport(
  input: CreateProjectInput
): Promise<CreateProjectResult> {
  const lowerName = input.fileName.toLowerCase();
  const isEpub = lowerName.endsWith('.epub') || input.mediaType === 'application/epub+zip';
  const isPdf = lowerName.endsWith('.pdf') || input.mediaType === 'application/pdf';
  assertImportSize(input.fileName, input.mediaType, input.bytes.byteLength);
  if (input.bytes.byteLength === 0) {
    throw new ImportRejectedError('EmptyInput', 'empty', `${input.fileName} is empty.`);
  }

  const projectId = input.projectId ?? uniqueId('proj');
  const runToken = input.runToken ?? crypto.randomUUID();
  const now = Date.now();
  const sourceSha256 = await sha256Hex(input.bytes);

  // Immutable source: original bytes go to OPFS; IDB holds only the reference
  // (M05.3). A later re-import creates a new source record, never edits this.
  const sourceId = uniqueId('src');
  const opfsPath = `sources/${sourceId}`;
  await getFileStore().write(opfsPath, input.bytes);
  const source: SourceRecord = {
    id: sourceId,
    projectId,
    fileName: input.fileName,
    mediaType: input.mediaType,
    byteSize: input.bytes.byteLength,
    sha256: sourceSha256,
    opfsPath,
    createdAt: now
  };
  await putRecord('sources', source);

  const extractOutcome = await input.engine.extract({
    projectId,
    runToken,
    fileName: input.fileName,
    buffer: input.bytes.buffer.slice(
      input.bytes.byteOffset,
      input.bytes.byteOffset + input.bytes.byteLength
    ) as ArrayBuffer,
    options: { kind: isEpub ? 'epub' : isPdf ? 'pdf' : 'text' },
    onProgress: input.onExtractProgress
  });
  if (extractOutcome.kind === 'error') {
    throw outcomeToError(extractOutcome, 'worker_error');
  }
  if (!extractOutcome.result.ok) {
    throw outcomeToError(
      extractOutcome,
      isEpub ? 'epub_extraction_failed' : isPdf ? 'pdf_extraction_failed' : 'txt_not_utf8'
    );
  }

  const language = input.language ?? 'en';
  const segmentOutcome = await input.engine.segment({
    projectId,
    runToken,
    text: extractOutcome.result.text,
    options: { language }
  });
  if (segmentOutcome.kind === 'error') {
    throw outcomeToError(segmentOutcome, 'worker_error');
  }

  const segmentation: SegmentResult = segmentOutcome.result;
  const revisionId = uniqueId('rev');
  const rules = await getPronunciationRules(projectId);
  const pronunciationRevision = 1;

  // PDF page provenance (M11.4): `[[Page]]` markers ride through the
  // segmenter as ordinary blocks. Consume them here — splitting at
  // embedded markers, dropping marker-only segments (keeping their
  // boundary pause), and recording the source page — and drop chapters
  // that only ever contained a marker (the phantom "Introduction" before
  // page 1's heading). Other formats are passed through untouched.
  type SegInput = { chapter: number; text: string; boundaryAfter: BoundaryAfter };
  const inputSegments: SegInput[] = segmentation.segments.map((entry) => ({
    chapter: entry.chapter,
    text: entry.text,
    boundaryAfter: entry.boundary_after
  }));
  const consumed: (SegInput & { sourcePage?: number })[] = isPdf
    ? consumePageMarkers(inputSegments).map((entry) => ({
        chapter: entry.source.chapter,
        text: entry.text,
        boundaryAfter: entry.boundaryAfter,
        sourcePage: entry.sourcePage
      }))
    : inputSegments;

  const metadata = await extractBookMetadata(input.bytes, input.fileName);
  const project: ProjectRecord = {
    id: projectId,
    schemaVersion: 1,
    title:
      metadata.title ||
      input.fileName.replace(/\.(epub|txt|pdf|html?|markdown|md|fb2|docx|odt)$/i, '') ||
      'Untitled',
    author: metadata.author,
    coverDataUrl: metadata.coverDataUrl,
    language,
    sourceSha256,
    sourceId,
    activeRevisionId: revisionId,
    createdAt: now,
    updatedAt: now
  };
  await putRecord('projects', project);

  const orderedChapterInputs = [...segmentation.chapters].sort((a, b) => a.ordinal - b.ordinal);
  const referencedChapters = new Set(consumed.map((entry) => entry.chapter));
  const survivingChapterInputs = isPdf
    ? orderedChapterInputs.filter((chapter) => referencedChapters.has(chapter.ordinal))
    : orderedChapterInputs;
  const renumberedOrdinal = new Map<number, number>();
  survivingChapterInputs.forEach((chapter, index) => {
    renumberedOrdinal.set(chapter.ordinal, isPdf ? index : chapter.ordinal);
  });

  const chapterByOrdinal = new Map<number, ChapterRecord>();
  for (const chapter of survivingChapterInputs) {
    const record: ChapterRecord = {
      id: uniqueId('chap'),
      projectId,
      revisionId,
      ordinal: renumberedOrdinal.get(chapter.ordinal) ?? chapter.ordinal,
      title: chapter.title
    };
    chapterByOrdinal.set(chapter.ordinal, record);
    await putRecord('chapters', record);
  }

  const chapters = [...chapterByOrdinal.values()].sort((a, b) => a.ordinal - b.ordinal);
  const segments: SegmentRecord[] = [];
  for (const [index, entry] of consumed.entries()) {
    const chapter = chapterByOrdinal.get(entry.chapter) ?? chapters[0];
    if (!chapter) throw new Error('Segmentation produced no chapters');
    const record: SegmentRecord = {
      id: uniqueId('seg'),
      projectId,
      revisionId,
      chapterId: chapter.id,
      ordinal: index,
      sourceText: entry.text,
      speechText: applyPronunciation(entry.text, rules),
      textRevision: 1,
      boundaryAfter: entry.boundaryAfter,
      pronunciationRevision,
      ...(entry.sourcePage !== undefined ? { sourcePage: entry.sourcePage } : {})
    };
    segments.push(record);
    await putRecord('segments', record);
  }

  return {
    project,
    chapters,
    segments,
    budget: segmentation.budget,
    extractedText: extractOutcome.result.text,
    extractMs: extractOutcome.ms,
    segmentMs: segmentOutcome.ms
  };
}

// ---------------------------------------------------------------------------
// Review reads (M05.4)
// ---------------------------------------------------------------------------

export interface ReviewState {
  project: ProjectRecord;
  chapters: ChapterRecord[];
  segments: SegmentRecord[];
}

export async function getRequiredProject(projectId: string): Promise<ProjectRecord> {
  const project = await getRecord('projects', projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);
  return project;
}

export async function loadReviewState(projectId: string): Promise<ReviewState> {
  const project = await getRequiredProject(projectId);
  const chapters = await chaptersForRevision(projectId, project.activeRevisionId);
  const segments = await segmentsForRevision(projectId, project.activeRevisionId);
  return { project, chapters, segments };
}

export function segmentsOfChapter(state: ReviewState, chapterId: string): SegmentRecord[] {
  return state.segments.filter((segment) => segment.chapterId === chapterId);
}

// ---------------------------------------------------------------------------
// Review edits (M05.4, M05.11)
// ---------------------------------------------------------------------------

async function touchProject(project: ProjectRecord): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('projects', 'readwrite');
  const fresh = await tx.store.get(project.id);
  if (fresh) await tx.store.put({ ...fresh, updatedAt: Date.now() });
  await tx.done;
}

/** Persist a reversible narration choice without changing text or saved takes. */
export async function setChapterNarration(
  projectId: string,
  chapterId: string,
  include: boolean
): Promise<void> {
  const project = await getRequiredProject(projectId);
  const chapter = (await chaptersForRevision(projectId, project.activeRevisionId)).find(
    (entry) => entry.id === chapterId
  );
  if (!chapter) throw new Error(`Chapter not found: ${chapterId}`);
  await putRecord('chapters', { ...chapter, narration: include ? 'include' : 'exclude' });
  await touchProject(project);
}

export async function renameChapter(
  projectId: string,
  chapterId: string,
  title: string
): Promise<void> {
  const project = await getRequiredProject(projectId);
  const chapters = await chaptersForRevision(projectId, project.activeRevisionId);
  const chapter = chapters.find((entry) => entry.id === chapterId);
  if (!chapter) throw new Error(`Chapter not found: ${chapterId}`);
  await putRecord('chapters', { ...chapter, title });
  await touchProject(project);
}

/** Edit one segment's source text; only this segment's signature changes. */
export async function editSegmentText(
  projectId: string,
  segmentId: string,
  newText: string
): Promise<SegmentRecord> {
  const project = await getRequiredProject(projectId);
  const segments = await segmentsForRevision(projectId, project.activeRevisionId);
  const segment = segments.find((entry) => entry.id === segmentId);
  if (!segment) throw new Error(`Segment not found: ${segmentId}`);
  const normalized = newText.replace(/\s+$/, '');
  if (normalized === segment.sourceText) return segment;
  const rules = await getPronunciationRules(projectId);
  const updated: SegmentRecord = {
    ...segment,
    sourceText: normalized,
    speechText: applyPronunciation(normalized, rules),
    textRevision: segment.textRevision + 1
  };
  await putRecord('segments', updated);
  await touchProject(project);
  return updated;
}

/**
 * M12.1: assign a preset voice to one segment (or clear it with `null`).
 * Text and revisions are untouched; the override enters each take's
 * desired signature through `effectiveSettings`, so older takes are
 * reported stale honestly rather than silently reused.
 */
export async function setSegmentVoice(
  projectId: string,
  segmentId: string,
  voice: string | null
): Promise<SegmentRecord> {
  const project = await getRequiredProject(projectId);
  const segments = await segmentsForRevision(projectId, project.activeRevisionId);
  const segment = segments.find((entry) => entry.id === segmentId);
  if (!segment) throw new Error(`Segment not found: ${segmentId}`);
  const desired = voice ?? null;
  if ((segment.voiceOverride ?? null) === desired) return segment;
  const updated: SegmentRecord = { ...segment };
  if (voice) updated.voiceOverride = voice;
  else delete updated.voiceOverride;
  await putRecord('segments', updated);
  await touchProject(project);
  return updated;
}

/**
 * M12.1: assign a preset voice to every segment of one chapter (or clear
 * them with `null`). Returns how many segments changed.
 */
export async function setChapterVoice(
  projectId: string,
  chapterId: string,
  voice: string | null
): Promise<number> {
  const project = await getRequiredProject(projectId);
  const segments = await segmentsForRevision(projectId, project.activeRevisionId);
  const targets = segments.filter((entry) => entry.chapterId === chapterId);
  if (targets.length === 0) throw new Error(`No segments in chapter: ${chapterId}`);
  const desired = voice ?? null;
  let changed = 0;
  for (const segment of targets) {
    if ((segment.voiceOverride ?? null) === desired) continue;
    const next: SegmentRecord = { ...segment };
    if (voice) next.voiceOverride = voice;
    else delete next.voiceOverride;
    await putRecord('segments', next);
    changed += 1;
  }
  if (changed > 0) await touchProject(project);
  return changed;
}

/**
 * Start a new chapter at `segmentId`: the segment and everything after it in
 * its chapter move into a fresh sibling chapter. Segment ids never change,
 * so takes and selections follow the move.
 */
export async function startChapterAtSegment(
  projectId: string,
  segmentId: string
): Promise<ChapterRecord> {
  const project = await getRequiredProject(projectId);
  const chapters = await chaptersForRevision(projectId, project.activeRevisionId);
  const segments = await segmentsForRevision(projectId, project.activeRevisionId);
  const target = segments.find((entry) => entry.id === segmentId);
  if (!target) throw new Error(`Segment not found: ${segmentId}`);
  const sourceChapter = chapters.find((entry) => entry.id === target.chapterId);
  if (!sourceChapter) throw new Error(`Chapter not found: ${target.chapterId}`);

  const newChapter: ChapterRecord = {
    id: uniqueId('chap'),
    projectId,
    revisionId: project.activeRevisionId,
    ordinal: sourceChapter.ordinal + 1,
    narration: chapterIsIncluded(sourceChapter) ? 'include' : 'exclude',
    title: `Chapter ${sourceChapter.ordinal + 2}`
  };
  const shifted: ChapterRecord[] = chapters
    .filter((chapter) => chapter.ordinal >= newChapter.ordinal)
    .map((chapter) => ({ ...chapter, ordinal: chapter.ordinal + 1 }));
  await putRecord('chapters', newChapter);
  for (const chapter of shifted) {
    await putRecord('chapters', chapter);
  }

  const chapterSegments = segments.filter((entry) => entry.chapterId === sourceChapter.id);
  const splitIndex = chapterSegments.findIndex((entry) => entry.id === segmentId);
  const moved = chapterSegments.slice(splitIndex);
  for (const [offset, segment] of moved.entries()) {
    const isLast = offset === moved.length - 1;
    await putRecord('segments', {
      ...segment,
      chapterId: newChapter.id,
      boundaryAfter: isLast ? 'chapter' : segment.boundaryAfter
    });
  }
  const remaining = chapterSegments.slice(0, splitIndex);
  if (remaining.length > 0) {
    const last = remaining[remaining.length - 1];
    await putRecord('segments', { ...last, boundaryAfter: 'chapter' });
  }
  await touchProject(project);
  return newChapter;
}

/**
 * Absorb `chapterId` into the chapter before it (M05.4 manual boundary
 * change, the merge counterpart of `startChapterAtSegment`). Segments move
 * with their ids intact — takes follow — and the emptied chapter record is
 * deleted with later ordinals renumbered down. The junction degrades from
 * `chapter` to `paragraph`; the absorbed chapter's former end keeps `chapter`
 * only when it still ends the book.
 */
export async function mergeChapterIntoPrevious(
  projectId: string,
  chapterId: string
): Promise<void> {
  const project = await getRequiredProject(projectId);
  const chapters = (await chaptersForRevision(projectId, project.activeRevisionId)).sort(
    (a, b) => a.ordinal - b.ordinal
  );
  const targetIndex = chapters.findIndex((chapter) => chapter.id === chapterId);
  if (targetIndex < 0) throw new Error(`Chapter not found: ${chapterId}`);
  if (targetIndex === 0)
    throw new Error('The first chapter has no previous chapter to merge into.');
  const target = chapters[targetIndex];
  const previous = chapters[targetIndex - 1];
  if (chapterIsIncluded(target) !== chapterIsIncluded(previous)) {
    throw new Error('Set both chapters to the same Narrate choice before merging them.');
  }
  const segments = await segmentsForRevision(projectId, project.activeRevisionId);
  const targetSegments = segments
    .filter((segment) => segment.chapterId === target.id)
    .sort((a, b) => a.ordinal - b.ordinal);
  const previousSegments = segments.filter((segment) => segment.chapterId === previous.id);
  const targetIsLast = targetIndex === chapters.length - 1;

  const junction = previousSegments.find(
    (segment) =>
      segment.boundaryAfter === 'chapter' &&
      !targetSegments.some((moved) => moved.id === segment.id)
  );
  if (targetSegments.length > 0 && junction) {
    await putRecord('segments', { ...junction, boundaryAfter: 'paragraph' });
  }
  for (const [offset, segment] of targetSegments.entries()) {
    const isAbsorbedEnd = offset === targetSegments.length - 1;
    await putRecord('segments', {
      ...segment,
      chapterId: previous.id,
      ordinal: previousSegments.length + offset,
      boundaryAfter:
        segment.boundaryAfter === 'chapter' && isAbsorbedEnd && !targetIsLast
          ? 'paragraph'
          : segment.boundaryAfter
    });
  }
  await deleteRecord('chapters', target.id);
  for (const chapter of chapters.slice(targetIndex + 1)) {
    await putRecord('chapters', { ...chapter, ordinal: chapter.ordinal - 1 });
  }
  await touchProject(project);
}

/**
 * Snap a character cut point to the nearest word boundary (M05.9): the
 * returned index never lands inside a word, so a split preserves every word.
 * Throws when the text has no usable boundary (a single unbroken token).
 */
export function snapSplitOffset(text: string, offset: number): number {
  const clamped = Math.max(1, Math.min(text.length - 1, Math.round(offset)));
  if (/\s/.test(text[clamped] ?? '') || /\s/.test(text[clamped - 1] ?? '')) {
    return clamped;
  }
  for (let index = clamped; index > 0; index -= 1) {
    if (/\s/.test(text[index - 1] ?? '')) return index;
  }
  for (let index = clamped + 1; index < text.length; index += 1) {
    if (/\s/.test(text[index - 1] ?? '')) return index;
  }
  throw new Error('No word boundary near the split point — the segment cannot be split.');
}

/**
 * Split one segment at a character offset (M05.4/M05.11): the cut snaps to a
 * word boundary, and BOTH halves are fresh ids carrying `derivedFrom` links
 * to the original, so older takes stay attributable to the text they voiced.
 */
export async function splitSegmentAt(
  projectId: string,
  segmentId: string,
  offset: number
): Promise<[SegmentRecord, SegmentRecord]> {
  const project = await getRequiredProject(projectId);
  const segments = await segmentsForRevision(projectId, project.activeRevisionId);
  const target = segments.find((entry) => entry.id === segmentId);
  if (!target) throw new Error(`Segment not found: ${segmentId}`);
  const cut = snapSplitOffset(target.sourceText, offset);
  const leftText = target.sourceText.slice(0, cut).trimEnd();
  const rightText = target.sourceText.slice(cut).trimStart();
  if (!leftText || !rightText) throw new Error('Split would produce an empty segment.');

  const rules = await getPronunciationRules(projectId);
  const pronunciationRevision = (await kvGet<number>(pronunciationRevKey(projectId))) ?? 1;
  const siblings = segments
    .filter((entry) => entry.chapterId === target.chapterId)
    .sort((a, b) => a.ordinal - b.ordinal);
  for (const sibling of siblings) {
    if (sibling.ordinal > target.ordinal) {
      await putRecord('segments', { ...sibling, ordinal: sibling.ordinal + 1 });
    }
  }
  await deleteRecord('segments', target.id);
  const left: SegmentRecord = {
    ...target,
    id: uniqueId('seg'),
    ordinal: target.ordinal,
    sourceText: leftText,
    speechText: applyPronunciation(leftText, rules),
    textRevision: 1,
    boundaryAfter: 'none',
    pronunciationRevision,
    derivedFrom: [target.id]
  };
  const right: SegmentRecord = {
    ...target,
    id: uniqueId('seg'),
    ordinal: target.ordinal + 1,
    sourceText: rightText,
    speechText: applyPronunciation(rightText, rules),
    textRevision: 1,
    boundaryAfter: target.boundaryAfter,
    pronunciationRevision,
    derivedFrom: [target.id]
  };
  await putRecord('segments', left);
  await putRecord('segments', right);
  await touchProject(project);
  return [left, right];
}

/**
 * Join a segment with the next one in its chapter (M05.4): the result is a
 * fresh id with `derivedFrom` links to both inputs; both originals are
 * removed. Only adjacent segments can merge, so no text is ever reordered.
 */
export async function mergeSegmentWithNext(
  projectId: string,
  segmentId: string
): Promise<SegmentRecord> {
  const project = await getRequiredProject(projectId);
  const segments = await segmentsForRevision(projectId, project.activeRevisionId);
  const target = segments.find((entry) => entry.id === segmentId);
  if (!target) throw new Error(`Segment not found: ${segmentId}`);
  const siblings = segments
    .filter((entry) => entry.chapterId === target.chapterId)
    .sort((a, b) => a.ordinal - b.ordinal);
  const index = siblings.findIndex((entry) => entry.id === segmentId);
  const next = siblings[index + 1];
  if (!next) throw new Error('This segment has no following segment in its chapter.');

  const joiner = target.boundaryAfter === 'none' ? ' ' : '\n\n';
  const joined = `${target.sourceText}${joiner}${next.sourceText}`;
  const rules = await getPronunciationRules(projectId);
  const pronunciationRevision = (await kvGet<number>(pronunciationRevKey(projectId))) ?? 1;
  for (const sibling of siblings.slice(index + 2)) {
    await putRecord('segments', { ...sibling, ordinal: sibling.ordinal - 1 });
  }
  await deleteRecord('segments', target.id);
  await deleteRecord('segments', next.id);
  const merged: SegmentRecord = {
    id: uniqueId('seg'),
    projectId,
    revisionId: target.revisionId,
    chapterId: target.chapterId,
    ordinal: target.ordinal,
    sourceText: joined,
    speechText: applyPronunciation(joined, rules),
    textRevision: 1,
    boundaryAfter: next.boundaryAfter,
    pronunciationRevision,
    derivedFrom: [target.id, next.id]
  };
  await putRecord('segments', merged);
  await touchProject(project);
  return merged;
}

/** Rebuild a chapter's source text from its current segments (paragraph-aware). */
export function rebuildChapterText(segments: SegmentRecord[]): string {
  return segments
    .map((segment) => segment.sourceText + (segment.boundaryAfter === 'none' ? ' ' : '\n\n'))
    .join('')
    .trim();
}

/**
 * Re-run deterministic segmentation for one chapter and reconcile with the
 * existing records: identical text keeps its id and revision (signature — and
 * takes — unchanged), surviving text keeps its id with a bumped revision,
 * and only genuinely new text gets fresh ids (M05.11).
 */
export async function resegmentChapter(
  projectId: string,
  chapterId: string,
  engine: TextEngineLike
): Promise<{ kept: number; updated: number; created: number; removed: number }> {
  const project = await getRequiredProject(projectId);
  const chapters = await chaptersForRevision(projectId, project.activeRevisionId);
  const chapter = chapters.find((entry) => entry.id === chapterId);
  if (!chapter) throw new Error(`Chapter not found: ${chapterId}`);
  const oldSegments = (await segmentsForRevision(projectId, project.activeRevisionId)).filter(
    (entry) => entry.chapterId === chapterId
  );
  if (oldSegments.length === 0) throw new Error('Chapter has no segments');

  const sourceText = rebuildChapterText(oldSegments);
  const outcome = await engine.segment({
    projectId,
    runToken: crypto.randomUUID(),
    text: sourceText,
    options: { language: project.language }
  });
  if (outcome.kind === 'error') {
    throw outcomeToError(outcome, 'worker_error');
  }
  const segmentation: SegmentResult = outcome.result;
  const rules = await getPronunciationRules(projectId);
  const pronunciationRevision = (await kvGet<number>(pronunciationRevKey(projectId))) ?? 1;

  type Kind = 'kept' | 'updated' | 'created';
  const plans: { id: string; kind: Kind; record: SegmentRecord }[] = [];
  const matchedOldIds = new Set<string>();

  // Pass 1: exact text matches keep id and revision (signature unchanged).
  for (const [index, entry] of segmentation.segments.entries()) {
    const match = oldSegments.find(
      (old) => !matchedOldIds.has(old.id) && old.sourceText === entry.text
    );
    if (match) {
      matchedOldIds.add(match.id);
      plans.push({
        id: match.id,
        kind: 'kept',
        record: { ...match, ordinal: index, boundaryAfter: entry.boundary_after }
      });
      continue;
    }
    plans.push({
      id: '',
      kind: 'created',
      record: {
        id: uniqueId('seg'),
        projectId,
        revisionId: project.activeRevisionId,
        chapterId,
        ordinal: index,
        sourceText: entry.text,
        speechText: applyPronunciation(entry.text, rules),
        textRevision: 1,
        boundaryAfter: entry.boundary_after,
        pronunciationRevision
      }
    });
  }

  // Pass 2: pair leftover new entries with leftover old segments in order —
  // the id survives, the text change bumps textRevision only.
  const unmatchedOld = oldSegments.filter((old) => !matchedOldIds.has(old.id));
  let donorCursor = 0;
  for (const plan of plans) {
    if (plan.kind !== 'created') continue;
    if (donorCursor >= unmatchedOld.length) continue;
    const donor = unmatchedOld[donorCursor];
    donorCursor += 1;
    matchedOldIds.add(donor.id);
    plan.id = donor.id;
    plan.kind = 'updated';
    plan.record = {
      ...donor,
      ordinal: plan.record.ordinal,
      sourceText: plan.record.sourceText,
      speechText: plan.record.speechText,
      textRevision: donor.textRevision + 1,
      boundaryAfter: plan.record.boundaryAfter
    };
  }

  let kept = 0;
  let updated = 0;
  let created = 0;
  for (const plan of plans) {
    await putRecord('segments', plan.record);
    if (plan.kind === 'kept') kept += 1;
    else if (plan.kind === 'updated') updated += 1;
    else created += 1;
  }

  let removed = 0;
  for (const old of oldSegments) {
    if (!plans.some((plan) => plan.record.id === old.id)) {
      await deleteRecord('segments', old.id);
      removed += 1;
    }
  }

  await touchProject(project);
  return { kept, updated, created, removed };
}
