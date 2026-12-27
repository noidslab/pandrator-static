/**
 * M05 import → project → review operations on real storage (fake-indexeddb +
 * MemoryFileStore). The worker boundary is a deterministic engine speaking
 * the exact text.worker.ts message shapes; the Python behind it is covered
 * natively (tests/test_browser_text_pipeline.py) and in the wasm/e2e lanes.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  chaptersForRevision,
  getRecord,
  kvGet,
  putRecord,
  segmentsForRevision
} from '../../src/lib/storage/db';
import type { ChapterRecord, SegmentRecord } from '../../src/lib/storage/types';
import { effectiveSettings, segmentSignature } from '../../src/lib/jobs/manifest';
import type { SegmentSettings } from '../../src/lib/storage/types';
import {
  createProjectFromImport,
  editSegmentText,
  getPronunciationRules,
  IMPORT_LIMITS,
  assertImportSize,
  ImportRejectedError,
  pronunciationKey,
  rebuildChapterText,
  resegmentChapter,
  setChapterVoice,
  setPronunciationRules,
  setSegmentVoice,
  startChapterAtSegment,
  type TextEngineLike
} from '../../src/lib/text/review';
import type { ExtractOutcome, SegmentOutcome } from '../../src/lib/text/import';
import type { ExtractionResult, SegmentResult } from '../../src/lib/text/protocol';
import { freshState, makeSegment, makeSource, makeTake, sha256Hex } from './helpers';

const SETTINGS: SegmentSettings = { voice: 'af_heart', speed: 1, quality: 'wasm-q8' };
const MODEL = { modelId: 'onnx-community/Kokoro-82M-v1.0-ONNX', modelRevision: 'rev-1939' };

function okExtract(text: string): ExtractOutcome {
  const result: ExtractionResult = {
    ok: true,
    errorType: null,
    text,
    category: 'normal',
    errorCode: null,
    message: '',
    probe: { chars: text.length, lines: 1, file_name: 'fixture.txt' }
  };
  return { kind: 'result', projectId: 'p', runToken: 'r', result, ms: 5 };
}

function okSegment(result: SegmentResult): SegmentOutcome {
  return { kind: 'result', projectId: 'p', runToken: 'r', result, ms: 3 };
}

const DEFAULT_SEGMENTATION: SegmentResult = {
  chapters: [{ ordinal: 0, title: 'One' }],
  segments: [
    { chapter: 0, text: 'Hello world.', boundary_after: 'paragraph' },
    { chapter: 0, text: 'Second segment.', boundary_after: 'chapter' }
  ],
  budget: { mode: 'model', profile: 'kokoro', target_chars: 216, cap_chars: 240, reason: 'Kokoro' },
  stats: { chars: 26, segments: 2, chapters: 1 }
};

function makeEngine(options?: {
  extractText?: string;
  segmentation?: SegmentResult;
  extractResult?: ExtractOutcome;
}): TextEngineLike & { extractCalls: number } {
  const state = { extractCalls: 0 };
  return {
    get extractCalls() {
      return state.extractCalls;
    },
    extract: async () => {
      state.extractCalls += 1;
      return options?.extractResult ?? okExtract(options?.extractText ?? 'Extracted text.');
    },
    segment: async () => okSegment(options?.segmentation ?? DEFAULT_SEGMENTATION)
  } as TextEngineLike & { extractCalls: number };
}

function rejectedBy(fn: () => Promise<unknown>): Promise<ImportRejectedError> {
  return fn().then(
    () => Promise.reject(new Error('expected ImportRejectedError')),
    (error: unknown) => {
      expect(error).toBeInstanceOf(ImportRejectedError);
      return error as ImportRejectedError;
    }
  );
}

async function seedChapterAndSegments(
  texts: string[],
  boundaries: SegmentRecord['boundaryAfter'][]
): Promise<{ chapter: ChapterRecord; segments: SegmentRecord[] }> {
  const chapter: ChapterRecord = {
    id: 'ch-p1-0',
    projectId: 'p1',
    revisionId: 'rev-p1',
    ordinal: 0,
    title: 'Original'
  };
  await putRecord('chapters', chapter);
  const segments: SegmentRecord[] = texts.map((text, index) => ({
    ...makeSegment(index, 'p1'),
    sourceText: text,
    speechText: text,
    boundaryAfter: boundaries[index]
  }));
  for (const segment of segments) {
    await putRecord('segments', segment);
  }
  return { chapter, segments };
}

describe('import → project (M05.1–M05.3)', () => {
  beforeEach(async () => {
    await freshState();
  });

  it('persists an immutable source, then the segmented project records', async () => {
    const store = await freshState();
    const engine = makeEngine();
    const bytes = new TextEncoder().encode('Hello world.\n\nSecond segment.');
    const result = await createProjectFromImport({
      engine,
      fileName: 'book.txt',
      mediaType: 'text/plain',
      bytes
    });

    const source = await getRecord('sources', result.project.sourceId);
    expect(source).toBeDefined();
    expect(source?.fileName).toBe('book.txt');
    expect(source?.byteSize).toBe(bytes.byteLength);
    expect(source?.sha256).toBe(sha256Hex(bytes));
    expect(result.project.sourceSha256).toBe(sha256Hex(bytes));

    // Source bytes live in the file store, referenced by the record only.
    const stored = await store.read(source!.opfsPath);
    expect(sha256Hex(stored)).toBe(sha256Hex(bytes));

    const chapters = await chaptersForRevision(result.project.id, result.project.activeRevisionId);
    expect(chapters.map((chapter) => chapter.title)).toEqual(['One']);
    const segments = await segmentsForRevision(result.project.id, result.project.activeRevisionId);
    expect(segments.map((segment) => segment.sourceText)).toEqual([
      'Hello world.',
      'Second segment.'
    ]);
    expect(segments[0].speechText).toBe(segments[0].sourceText);
    expect(segments[1].boundaryAfter).toBe('chapter');
    expect(result.extractedText).toBe('Extracted text.');
    expect(result.budget.cap_chars).toBe(240);
    expect(result.chapters).toHaveLength(1);
    expect(result.segments).toHaveLength(2);
  });

  it('rejects oversized TXT and EPUB inputs before the engine runs (M05.2)', async () => {
    const engine = makeEngine();
    const txtError = await rejectedBy(() =>
      createProjectFromImport({
        engine,
        fileName: 'big.txt',
        mediaType: 'text/plain',
        bytes: new Uint8Array(IMPORT_LIMITS.txtMaxBytes + 1)
      })
    );
    expect(txtError.code).toBe('txt_too_large');

    const epubError = await rejectedBy(() =>
      createProjectFromImport({
        engine,
        fileName: 'big.epub',
        mediaType: 'application/epub+zip',
        bytes: new Uint8Array(IMPORT_LIMITS.epubMaxZipBytes + 1)
      })
    );
    expect(epubError.code).toBe('epub_too_large');
    expect(engine.extractCalls).toBe(0);
  });

  it('gives illustrated PDFs and ODT files the container budget, not the TXT one', () => {
    const size = IMPORT_LIMITS.txtMaxBytes + 1;
    for (const name of ['book.pdf', 'book.odt', 'book.docx', 'BOOK.EPUB'])
      expect(() => assertImportSize(name, '', size)).not.toThrow();
    expect(() => assertImportSize('book.md', '', size)).toThrow(
      'book.md is 11 MB; the limit is 10 MB'
    );
  });

  it('surfaces structured worker rejections with their stable codes (M05.2)', async () => {
    const engine = makeEngine({
      extractResult: {
        kind: 'result',
        projectId: 'p',
        runToken: 'r',
        ms: 2,
        result: {
          ok: false,
          errorType: 'LimitExceeded',
          text: '',
          category: 'error',
          errorCode: 'epub_too_many_entries',
          message: 'EPUB has 10001 entries; the limit is 10000.',
          probe: { chars: 0, lines: 0, file_name: 'x.epub' }
        }
      }
    });
    const error = await rejectedBy(() =>
      createProjectFromImport({
        engine,
        fileName: 'x.epub',
        mediaType: 'application/epub+zip',
        bytes: new Uint8Array([1, 2, 3])
      })
    );
    expect(error.errorType).toBe('LimitExceeded');
    expect(error.code).toBe('epub_too_many_entries');
    expect(error.message).toContain('10000');
  });
});

describe('review edits isolate desired signatures (M05.11)', () => {
  beforeEach(async () => {
    await freshState();
    const segment0 = { ...makeSegment(0, 'p1') };
    const segment1 = { ...makeSegment(1, 'p1') };
    await putRecord('projects', {
      id: 'p1',
      schemaVersion: 1,
      title: 'Project p1',
      language: 'en',
      sourceSha256: sha256Hex(new Uint8Array([1])),
      sourceId: 'src-p1',
      activeRevisionId: 'rev-p1',
      createdAt: 1,
      updatedAt: 1
    });
    await putRecord('sources', makeSource('p1'));
    await seedChapterAndSegments(
      [segment0.sourceText, segment1.sourceText],
      [segment0.boundaryAfter, segment1.boundaryAfter]
    );
    await putRecord('takes', makeTake({ id: 't0', projectId: 'p1', segmentId: 'seg-p1-0' }));
    await putRecord('takes', makeTake({ id: 't1', projectId: 'p1', segmentId: 'seg-p1-1' }));
  });

  it('editing one segment changes only that segment’s signature', async () => {
    const [before0, before1] = await Promise.all([
      segmentsForRevision('p1', 'rev-p1').then((segments) =>
        segmentSignature(segments[0], SETTINGS, MODEL)
      ),
      segmentsForRevision('p1', 'rev-p1').then((segments) =>
        segmentSignature(segments[1], SETTINGS, MODEL)
      )
    ]);

    await editSegmentText('p1', 'seg-p1-0', 'A brand new opening line.');

    const segments = await segmentsForRevision('p1', 'rev-p1');
    expect(segmentSignature(segments[0], SETTINGS, MODEL)).not.toBe(before0);
    expect(segmentSignature(segments[1], SETTINGS, MODEL)).toBe(before1);
    expect(segments[0].textRevision).toBe(2);
    expect(segments[1].textRevision).toBe(1);
    expect(segments[0].sourceText).toBe('A brand new opening line.');
    expect(segments[0].speechText).toBe('A brand new opening line.');

    // Takes for both segments stay stored; the untouched one keeps its
    // signature match, the edited one goes stale until regenerated.
    expect(await getRecord('takes', 't0')).toBeDefined();
    expect(await getRecord('takes', 't1')).toBeDefined();
  });

  it('a no-op edit does not bump the revision', async () => {
    const segments = await segmentsForRevision('p1', 'rev-p1');
    const updated = await editSegmentText('p1', 'seg-p1-0', segments[0].sourceText);
    expect(updated.textRevision).toBe(1);
  });
});

describe('pronunciation rules (M05.10)', () => {
  beforeEach(async () => {
    await freshState();
    await putRecord('projects', {
      id: 'p1',
      schemaVersion: 1,
      title: 'Project p1',
      language: 'en',
      sourceSha256: 'x',
      sourceId: 'src-p1',
      activeRevisionId: 'rev-p1',
      createdAt: 1,
      updatedAt: 1
    });
    await seedChapterAndSegments(
      ['README says hello.', 'Untouched paragraph.'],
      ['paragraph', 'chapter']
    );
  });

  it('recomputes speech text only, persists rules, and bumps the revision', async () => {
    const rev = await setPronunciationRules('p1', [
      { find: 'README', replace: 'read-me', caseSensitive: false }
    ]);
    expect(rev).toBe(1);
    expect(await kvGet(pronunciationKey('p1'))).toHaveLength(1);
    expect(await getPronunciationRules('p1')).toEqual([
      { find: 'README', replace: 'read-me', caseSensitive: false }
    ]);

    const segments = await segmentsForRevision('p1', 'rev-p1');
    expect(segments[0].sourceText).toBe('README says hello.');
    expect(segments[0].speechText).toBe('read-me says hello.');
    expect(segments[1].speechText).toBe('Untouched paragraph.');
    expect(segments.every((segment) => segment.pronunciationRevision === 1)).toBe(true);
  });
});

describe('manual chapter boundaries (M05.4)', () => {
  beforeEach(async () => {
    await freshState();
    await putRecord('projects', {
      id: 'p1',
      schemaVersion: 1,
      title: 'Project p1',
      language: 'en',
      sourceSha256: 'x',
      sourceId: 'src-p1',
      activeRevisionId: 'rev-p1',
      createdAt: 1,
      updatedAt: 1
    });
    await seedChapterAndSegments(
      ['Zero.', 'One.', 'Two.', 'Three.'],
      ['paragraph', 'none', 'paragraph', 'none']
    );
  });

  it('startChapterAtSegment moves the tail into a new chapter, keeping ids', async () => {
    const created = await startChapterAtSegment('p1', 'seg-p1-2');
    expect(created.ordinal).toBe(1);

    const chapters = await chaptersForRevision('p1', 'rev-p1');
    expect(chapters.map((chapter) => chapter.ordinal)).toEqual([0, 1]);

    const segments = await segmentsForRevision('p1', 'rev-p1');
    expect(segments.map((segment) => segment.id)).toEqual([
      'seg-p1-0',
      'seg-p1-1',
      'seg-p1-2',
      'seg-p1-3'
    ]);
    const [s0, s1, s2, s3] = segments;
    expect(s2.chapterId).toBe(created.id);
    expect(s3.chapterId).toBe(created.id);
    expect(s0.chapterId).toBe('ch-p1-0');
    // The old chapter now ends at the last remaining segment; the new
    // chapter's final segment carries the chapter boundary.
    expect(s1.boundaryAfter).toBe('chapter');
    expect(s3.boundaryAfter).toBe('chapter');
    expect(s2.boundaryAfter).toBe('paragraph');
  });
});

describe('resegmentation reconciliation (M05.11)', () => {
  beforeEach(async () => {
    await freshState();
    await putRecord('projects', {
      id: 'p1',
      schemaVersion: 1,
      title: 'Project p1',
      language: 'en',
      sourceSha256: 'x',
      sourceId: 'src-p1',
      activeRevisionId: 'rev-p1',
      createdAt: 1,
      updatedAt: 1
    });
    await seedChapterAndSegments(
      ['Alpha stays.', 'Beta changes.', 'Gamma leaves.'],
      ['paragraph', 'paragraph', 'chapter']
    );
  });

  it('keeps ids for unchanged text and only bumps what changed', async () => {
    const engine = makeEngine({
      segmentation: {
        chapters: [{ ordinal: 0, title: 'Book' }],
        segments: [
          { chapter: 0, text: 'Alpha stays.', boundary_after: 'paragraph' },
          { chapter: 0, text: 'Beta was rewritten.', boundary_after: 'none' },
          { chapter: 0, text: 'Delta arrives.', boundary_after: 'chapter' }
        ],
        budget: {
          mode: 'model',
          profile: 'kokoro',
          target_chars: 216,
          cap_chars: 240,
          reason: 'Kokoro'
        },
        stats: { chars: 48, segments: 3, chapters: 1 }
      }
    });

    // Policy (M05.11): unchanged text keeps id + revision; leftover new
    // entries pair positionally with leftover old segments, so ids survive
    // resegmentation wherever a slot exists and only the survivors' text
    // revisions bump (their old takes go stale instead of vanishing).
    const delta = await resegmentChapter('p1', 'ch-p1-0', engine);
    expect(delta).toEqual({ kept: 1, updated: 2, created: 0, removed: 0 });

    const segments = await segmentsForRevision('p1', 'rev-p1');
    expect(segments).toHaveLength(3);
    const [alpha, beta, gammaSlot] = segments;

    // Unchanged text: same id, same revision → signature (and takes) survive.
    expect(alpha.id).toBe('seg-p1-0');
    expect(alpha.textRevision).toBe(1);
    expect(alpha.sourceText).toBe('Alpha stays.');

    // Changed text: id survives, revision bumps → stale take, stable identity.
    expect(beta.id).toBe('seg-p1-1');
    expect(beta.textRevision).toBe(2);
    expect(beta.sourceText).toBe('Beta was rewritten.');

    // The third slot reuses the last donor id for the new text.
    expect(gammaSlot.id).toBe('seg-p1-2');
    expect(gammaSlot.textRevision).toBe(2);
    expect(gammaSlot.sourceText).toBe('Delta arrives.');
    expect(segments.some((segment) => segment.sourceText === 'Gamma leaves.')).toBe(false);
  });

  it('rebuildChapterText restores paragraph structure from boundaries', () => {
    expect(
      rebuildChapterText([
        { ...makeSegment(0, 'p1'), sourceText: 'Para one.', boundaryAfter: 'paragraph' },
        { ...makeSegment(1, 'p1'), sourceText: 'Para two starts', boundaryAfter: 'none' },
        { ...makeSegment(2, 'p1'), sourceText: 'and continues.', boundaryAfter: 'chapter' }
      ])
    ).toBe('Para one.\n\nPara two starts and continues.');
  });
});

describe('PDF page provenance (M11.4)', () => {
  beforeEach(async () => {
    await freshState();
  });

  // What the real segmenter produces for marked PDF text: marker lines are
  // ordinary blocks, and the marker before the first chapter heading makes
  // a phantom "Introduction" chapter that must not reach the project.
  const PDF_SEGMENTATION: SegmentResult = {
    chapters: [
      { ordinal: 0, title: 'Introduction' },
      { ordinal: 1, title: 'Chapter One' },
      { ordinal: 2, title: 'Chapter Two' }
    ],
    segments: [
      { chapter: 0, text: '[[Page]]1.', boundary_after: 'paragraph' },
      { chapter: 1, text: 'Page one body text.', boundary_after: 'none' },
      { chapter: 1, text: '[[Page]]2.', boundary_after: 'paragraph' },
      { chapter: 1, text: 'Page two body text.', boundary_after: 'none' },
      { chapter: 1, text: '[[Page]]3.', boundary_after: 'chapter' },
      { chapter: 2, text: 'Chapter two starts on page three.', boundary_after: 'chapter' }
    ],
    budget: {
      mode: 'model',
      profile: 'kokoro',
      target_chars: 216,
      cap_chars: 240,
      reason: 'Kokoro'
    },
    stats: { chars: 96, segments: 6, chapters: 3 }
  };

  it('consumes markers, records source pages, drops the phantom chapter', async () => {
    const engine = makeEngine({
      segmentation: PDF_SEGMENTATION,
      extractText: '[[Page]]1\n\n[[Chapter]]Chapter One\nPage one body text.'
    });
    const result = await createProjectFromImport({
      engine,
      fileName: 'book.pdf',
      mediaType: 'application/pdf',
      bytes: new TextEncoder().encode('%PDF-fake')
    });

    const chapters = await chaptersForRevision(result.project.id, result.project.activeRevisionId);
    // Marker-only Introduction is gone; ordinals renumbered contiguously.
    expect(chapters.map((chapter) => chapter.title)).toEqual(['Chapter One', 'Chapter Two']);
    expect(chapters.map((chapter) => chapter.ordinal)).toEqual([0, 1]);

    const segments = await segmentsForRevision(result.project.id, result.project.activeRevisionId);
    expect(segments.map((segment) => segment.sourceText)).toEqual([
      'Page one body text.',
      'Page two body text.',
      'Chapter two starts on page three.'
    ]);
    expect(segments.map((segment) => segment.sourcePage)).toEqual([1, 2, 3]);
    // Pauses from the dropped marker segments were promoted, never lost.
    expect(segments.map((segment) => segment.boundaryAfter)).toEqual([
      'paragraph',
      'chapter',
      'chapter'
    ]);
    // Speech text never contains marker syntax.
    expect(segments.every((segment) => !segment.speechText.includes('[[Page]]'))).toBe(true);
  });

  it('non-PDF imports keep marker-looking text untouched (isPdf gate)', async () => {
    const engine = makeEngine({ segmentation: PDF_SEGMENTATION });
    const result = await createProjectFromImport({
      engine,
      fileName: 'book.txt',
      mediaType: 'text/plain',
      bytes: new TextEncoder().encode('Hello.')
    });

    const chapters = await chaptersForRevision(result.project.id, result.project.activeRevisionId);
    expect(chapters).toHaveLength(3);
    const segments = await segmentsForRevision(result.project.id, result.project.activeRevisionId);
    expect(segments).toHaveLength(6);
    expect(segments[0].sourceText).toBe('[[Page]]1.');
    expect(segments.every((segment) => segment.sourcePage === undefined)).toBe(true);
  });
});

describe('preset voice assignment (M12.1)', () => {
  beforeEach(async () => {
    await freshState();
    await putRecord('projects', {
      id: 'p1',
      schemaVersion: 1,
      title: 'Project p1',
      language: 'en',
      sourceSha256: sha256Hex(new Uint8Array([1])),
      sourceId: 'src-p1',
      activeRevisionId: 'rev-p1',
      createdAt: 1,
      updatedAt: 1
    });
    await putRecord('sources', makeSource('p1'));
  });

  it('setChapterVoice applies to every segment, idempotently, and clears', async () => {
    const { chapter, segments } = await seedChapterAndSegments(
      ['Alpha.', 'Beta.'],
      ['paragraph', 'none']
    );
    const changed = await setChapterVoice('p1', chapter.id, 'bm_daniel');
    expect(changed).toBe(2);
    let stored = await segmentsForRevision('p1', 'rev-p1');
    expect(stored.every((segment) => segment.voiceOverride === 'bm_daniel')).toBe(true);
    // Text untouched: signatures change only through the voice, and only here.
    expect(stored.map((segment) => segment.textRevision)).toEqual([1, 1]);

    expect(await setChapterVoice('p1', chapter.id, 'bm_daniel')).toBe(0);
    expect(await setChapterVoice('p1', chapter.id, null)).toBe(2);
    stored = await segmentsForRevision('p1', 'rev-p1');
    expect(stored.every((segment) => segment.voiceOverride === undefined)).toBe(true);
    expect(segments).toHaveLength(2);
  });

  it('setSegmentVoice changes only that segment and enters its signature', async () => {
    const { segments } = await seedChapterAndSegments(['Alpha.', 'Beta.'], ['paragraph', 'none']);
    const updated = await setSegmentVoice('p1', segments[1].id, 'am_michael');
    expect(updated.voiceOverride).toBe('am_michael');
    expect(updated.textRevision).toBe(1);
    expect(updated.sourceText).toBe(segments[1].sourceText);

    const stored = await segmentsForRevision('p1', 'rev-p1');
    expect(stored[0].voiceOverride).toBeUndefined();
    expect(stored[1].voiceOverride).toBe('am_michael');

    const settings: SegmentSettings = SETTINGS;
    const model = { modelId: 'm', modelRevision: 'r' };
    expect(segmentSignature(stored[1], effectiveSettings(stored[1], settings), model)).not.toBe(
      segmentSignature(stored[1], settings, model)
    );
    expect(segmentSignature(stored[0], effectiveSettings(stored[0], settings), model)).toBe(
      segmentSignature(stored[0], settings, model)
    );
  });
});
