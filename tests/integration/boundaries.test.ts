/**
 * M05.4 / M05.9 / M05.11 manual boundary operations on real storage:
 * chapter merge/split, segment split/merge — words always preserved, stable
 * ids with `derivedFrom` provenance when new ids appear, and takes for
 * untouched segments survive every operation (the M05 gate).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  chaptersForRevision,
  getRecord,
  putRecord,
  segmentsForRevision
} from '../../src/lib/storage/db';
import type { ChapterRecord, SegmentRecord } from '../../src/lib/storage/types';
import {
  editSegmentText,
  mergeChapterIntoPrevious,
  mergeSegmentWithNext,
  snapSplitOffset,
  splitSegmentAt,
  startChapterAtSegment
} from '../../src/lib/text/review';
import { freshState, makeProject, makeSegment, makeTake } from './helpers';

const WORDS = (text: string): string[] => text.match(/[\p{L}\p{N}]+/gu) ?? [];

async function seedChapters(ordinalCount: number): Promise<ChapterRecord[]> {
  const chapters: ChapterRecord[] = [];
  for (let ordinal = 0; ordinal < ordinalCount; ordinal += 1) {
    const chapter: ChapterRecord = {
      id: `ch-${ordinal}`,
      projectId: 'p1',
      revisionId: 'rev-p1',
      ordinal,
      title: `Chapter ${ordinal + 1}`
    };
    chapters.push(chapter);
    await putRecord('chapters', chapter);
  }
  return chapters;
}

function segmentWith(id: string, chapterId: string, ordinal: number, text: string): SegmentRecord {
  return {
    ...makeSegment(0),
    id,
    chapterId,
    ordinal,
    sourceText: text,
    speechText: text,
    boundaryAfter: 'chapter'
  };
}

beforeEach(async () => {
  await freshState();
  await putRecord('projects', makeProject());
});

describe('snapSplitOffset (M05.9)', () => {
  const text = 'Alpha beta gamma delta.';

  it('accepts existing word boundaries', () => {
    expect(snapSplitOffset(text, 5)).toBe(5); // after "Alpha"
    expect(snapSplitOffset(text, 6)).toBe(6); // before "beta"
  });

  it('snaps inside a word to the nearest boundary', () => {
    expect(snapSplitOffset(text, 8)).toBe(6); // inside "beta" -> its start
    expect(snapSplitOffset(text, 12)).toBe(11); // inside "gamma" -> its start
  });

  it('refuses a text with no word boundary at all', () => {
    expect(() => snapSplitOffset('antidisestablishmentarianism', 10)).toThrow(/boundary/);
  });
});

describe('splitSegmentAt (M05.4/M05.11)', () => {
  it('creates two derived ids and loses no words', async () => {
    const chapter = (await seedChapters(1))[0];
    const original = segmentWith('seg-a', chapter.id, 0, 'Alpha beta gamma delta.');
    await putRecord('segments', original);
    await putRecord('takes', makeTake({ id: 't-old', segmentId: 'seg-a' }));

    const [left, right] = await splitSegmentAt('p1', 'seg-a', 8);

    expect(left.id).not.toBe('seg-a');
    expect(right.id).not.toBe('seg-a');
    expect(left.derivedFrom).toEqual(['seg-a']);
    expect(right.derivedFrom).toEqual(['seg-a']);
    expect(left.sourceText).toBe('Alpha');
    expect(right.sourceText).toBe('beta gamma delta.');
    expect([...WORDS(left.sourceText), ...WORDS(right.sourceText)]).toEqual(
      WORDS(original.sourceText)
    );
    expect(left.boundaryAfter).toBe('none');
    expect(right.boundaryAfter).toBe('chapter');

    const stored = await segmentsForRevision('p1', 'rev-p1');
    expect(stored.map((segment) => segment.ordinal)).toEqual([0, 1]);
    // The original record is gone, but its take row is untouched and the
    // halves point back at it through derivedFrom.
    expect(stored.some((segment) => segment.id === 'seg-a')).toBe(false);
    expect(await getRecord('takes', 't-old')).toBeTruthy();
  });
});

describe('mergeSegmentWithNext (M05.4/M05.11)', () => {
  it('merges only adjacent segments and links both predecessors', async () => {
    const chapter = (await seedChapters(1))[0];
    await putRecord('segments', segmentWith('seg-a', chapter.id, 0, 'Alpha line.'));
    await putRecord('segments', segmentWith('seg-b', chapter.id, 1, 'Beta line.'));
    await putRecord('segments', segmentWith('seg-c', chapter.id, 2, 'Gamma line.'));
    await putRecord('takes', makeTake({ id: 't-c', segmentId: 'seg-c' }));

    const merged = await mergeSegmentWithNext('p1', 'seg-a');

    expect(merged.derivedFrom).toEqual(['seg-a', 'seg-b']);
    expect(WORDS(merged.sourceText)).toEqual(['Alpha', 'line', 'Beta', 'line']);
    expect(merged.sourceText).toContain('\n\n'); // boundaryAfter was 'chapter'
    const stored = await segmentsForRevision('p1', 'rev-p1');
    expect(stored.map((segment) => segment.id)).toEqual([merged.id, 'seg-c']);
    expect(stored.map((segment) => segment.ordinal)).toEqual([0, 1]);
    // The unrelated take still points at an existing segment.
    expect(stored.some((segment) => segment.id === 'seg-c')).toBe(true);
    expect(await getRecord('takes', 't-c')).toBeTruthy();
  });

  it('refuses to merge the last segment of a chapter', async () => {
    const chapter = (await seedChapters(1))[0];
    await putRecord('segments', segmentWith('seg-a', chapter.id, 0, 'Only line.'));
    await expect(mergeSegmentWithNext('p1', 'seg-a')).rejects.toThrow(/no following segment/);
  });
});

describe('mergeChapterIntoPrevious (M05.4)', () => {
  it('moves segments with their ids and renumbers chapters densely', async () => {
    const [first, second, third] = await seedChapters(3);
    await putRecord('segments', segmentWith('seg-0', first.id, 0, 'Zero.'));
    await putRecord('segments', segmentWith('seg-1', second.id, 0, 'One.'));
    await putRecord('segments', segmentWith('seg-2', third.id, 0, 'Two.'));
    await putRecord('takes', makeTake({ id: 't-1', segmentId: 'seg-1' }));

    await mergeChapterIntoPrevious('p1', second.id);

    const chapters = (await chaptersForRevision('p1', 'rev-p1')).sort(
      (a, b) => a.ordinal - b.ordinal
    );
    expect(chapters.map((chapter) => chapter.id)).toEqual([first.id, third.id]);
    expect(chapters.map((chapter) => chapter.ordinal)).toEqual([0, 1]);

    const stored = await segmentsForRevision('p1', 'rev-p1');
    const byId = new Map(stored.map((segment) => [segment.id, segment]));
    // Segment ids survive the chapter merge, so takes follow their segments.
    expect(byId.get('seg-1')?.chapterId).toBe(first.id);
    expect(byId.get('seg-1')?.ordinal).toBe(1);
    expect(byId.get('seg-0')?.boundaryAfter).toBe('paragraph'); // junction demoted
    expect(byId.get('seg-1')?.boundaryAfter).toBe('paragraph'); // no longer a chapter end
    expect(byId.get('seg-2')?.boundaryAfter).toBe('chapter'); // book-final chapter end
    expect(await getRecord('takes', 't-1')).toBeTruthy();
  });

  it('rejects merging the first chapter', async () => {
    const [first] = await seedChapters(1);
    await expect(mergeChapterIntoPrevious('p1', first.id)).rejects.toThrow(/no previous chapter/);
  });
});

describe('chapter split and segment edit keep the gate true (M05.4/M05.11)', () => {
  it('startChapterAtSegment keeps segment ids; editing one segment keeps unrelated takes', async () => {
    const chapter = (await seedChapters(1))[0];
    await putRecord('segments', segmentWith('seg-a', chapter.id, 0, 'First paragraph.'));
    await putRecord('segments', segmentWith('seg-b', chapter.id, 1, 'Second paragraph.'));
    await putRecord(
      'takes',
      makeTake({ id: 't-b', segmentId: 'seg-b', requestSignature: 'sig-b' })
    );

    const created = await startChapterAtSegment('p1', 'seg-b');
    const moved = await getRecord('segments', 'seg-b');
    expect(moved?.chapterId).toBe(created.id); // id itself unchanged

    const edited = await editSegmentText('p1', 'seg-a', 'First paragraph — edited.');
    expect(edited.textRevision).toBe(2);
    expect(edited.id).toBe('seg-a');

    const take = await getRecord('takes', 't-b');
    expect(take?.requestSignature).toBe('sig-b'); // unrelated take untouched
    expect((await segmentsForRevision('p1', 'rev-p1')).map((s) => s.id).sort()).toEqual([
      'seg-a',
      'seg-b'
    ]);
  });
});
