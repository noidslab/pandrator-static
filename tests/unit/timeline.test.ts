/**
 * Export timeline planning (M08.1, M08.3, M08.9–M08.11).
 */
import { describe, expect, it } from 'vitest';
import {
  framesToMs,
  PAUSE_MS,
  planExport,
  wavOverflowFrames,
  type ExportIssue
} from '../../src/lib/audio/timeline';
import { wavByteLength } from '../../src/lib/audio/wav';
import type { ChapterRecord, SegmentRecord, TakeRecord } from '../../src/lib/storage/types';

const CHAPTER: ChapterRecord = {
  id: 'ch-1',
  projectId: 'p1',
  revisionId: 'rev-1',
  ordinal: 0,
  title: 'One'
};

function segment(ordinal: number, overrides: Partial<SegmentRecord> = {}): SegmentRecord {
  return {
    id: `seg-${ordinal}`,
    projectId: 'p1',
    revisionId: 'rev-1',
    chapterId: 'ch-1',
    ordinal,
    sourceText: 'x',
    speechText: 'x',
    textRevision: 1,
    boundaryAfter: 'paragraph',
    pronunciationRevision: 0,
    ...overrides
  };
}

function take(id: string, overrides: Partial<TakeRecord> = {}): TakeRecord {
  return {
    id,
    projectId: 'p1',
    segmentId: `seg-${Number(id.slice(-1))}`,
    requestSignature: 'sig',
    modelId: 'm',
    modelRevision: 'r',
    backend: 'wasm',
    precision: 'fp32',
    runtimeVersion: '1',
    voice: 'af_heart',
    speed: 1,
    sampleRate: 24000,
    sampleCount: 4800,
    channels: 1,
    fileSize: 44 + 4800 * 2,
    sha256: 'x',
    opfsPath: `projects/p1/takes/${id}.wav`,
    createdAt: 1,
    state: 'ready',
    ...overrides
  };
}

async function planWith(input: {
  segments: SegmentRecord[];
  takes?: TakeRecord[];
  selected?: string[];
  sampleRate?: number;
}) {
  const takes = input.takes ?? [];
  return planExport({
    sampleRate: input.sampleRate ?? 24000,
    segments: input.segments,
    takesBySegment: new Map(takes.map((entry) => [entry.id, entry])),
    selectionsBySegment: new Map(
      (input.selected ?? takes.map((entry) => entry.segmentId)).map((segmentId, index) => [
        segmentId,
        { takeId: takes[index]?.id ?? '' }
      ])
    ),
    chapters: [CHAPTER],
    stat: async (_path) => ({ size: 44 + 4800 * 2 })
  });
}

describe('pause defaults (M08.10)', () => {
  it('are defined once as 0 / 300 ms / 1000 ms', () => {
    expect(PAUSE_MS).toEqual({ none: 0, paragraph: 300, chapter: 1000 });
  });

  it('applies integer frame counts and only the strongest boundary', async () => {
    const { plan, issues } = await planWith({
      segments: [
        segment(0, { boundaryAfter: 'paragraph' }),
        segment(1, { boundaryAfter: 'none' }),
        segment(2, { boundaryAfter: 'chapter' })
      ],
      takes: [take('take-0'), take('take-1'), take('take-2')],
      sampleRate: 24000
    });
    expect(issues).toEqual([]);
    expect(plan!.takes.map((entry) => entry.pauseFrames)).toEqual([7200, 0, 24000]);
    expect(plan!.pauseFrames).toBe(7200 + 24000); // not 1300 ms anywhere
    expect(plan!.totalFrames).toBe(plan!.takeFrames + plan!.pauseFrames);
    expect(Number.isInteger(plan!.totalFrames)).toBe(true);
  });
});

describe('plan validation and refusal (M08.1)', () => {
  it('refuses missing selection with exact segment identification', async () => {
    const { plan, issues } = await planExport({
      sampleRate: 24000,
      segments: [segment(0), segment(1)],
      takesBySegment: new Map([['take-0', take('take-0')]]),
      selectionsBySegment: new Map([['seg-0', { takeId: 'take-0' }]]),
      chapters: [CHAPTER],
      stat: async () => ({ size: 44 + 4800 * 2 })
    });
    expect(plan).toBeNull();
    expect(issues).toEqual([
      expect.objectContaining({ segmentId: 'seg-1', ordinal: 1, reason: 'no-selection' })
    ] satisfies ExportIssue[]);
  });

  it('refuses missing files and size mismatches by segment', async () => {
    const base = {
      sampleRate: 24000,
      segments: [segment(0), segment(1)],
      takesBySegment: new Map([
        ['take-0', take('take-0')],
        ['take-1', take('take-1')]
      ]),
      selectionsBySegment: new Map([
        ['seg-0', { takeId: 'take-0' }],
        ['seg-1', { takeId: 'take-1' }]
      ]),
      chapters: [CHAPTER]
    };
    const missing = await planExport({
      ...base,
      stat: async (path) => (path.includes('take-0') ? null : { size: 44 + 4800 * 2 })
    });
    expect(missing.plan).toBeNull();
    expect(missing.issues[0]).toMatchObject({ segmentId: 'seg-0', reason: 'file-missing' });

    const wrongSize = await planExport({
      ...base,
      stat: async () => ({ size: 99 })
    });
    expect(wrongSize.plan).toBeNull();
    expect(wrongSize.issues[0]).toMatchObject({ segmentId: 'seg-0', reason: 'file-invalid' });
  });

  it('refuses mixed sample rates (V1 does not resample)', async () => {
    const { plan, issues } = await planWith({
      segments: [segment(0), segment(1)],
      takes: [take('take-0'), take('take-1', { sampleRate: 22050 })],
      sampleRate: 24000
    });
    expect(plan).toBeNull();
    expect(issues[0]).toMatchObject({ segmentId: 'seg-1', reason: 'mixed-sample-rate' });
  });

  it('refuses take rows that are not ready', async () => {
    const { plan, issues } = await planWith({
      segments: [segment(0)],
      takes: [take('take-0', { state: 'writing' })]
    });
    expect(plan).toBeNull();
    expect(issues[0]).toMatchObject({ segmentId: 'seg-0', reason: 'take-not-ready' });
  });
});

describe('WAV RIFF limit (M08.9)', () => {
  it('flags exactly at the byte-overflow boundary', () => {
    // wavByteLength keeps the 8-byte RIFF prefix inside the 32-bit field.
    const maxFrames = Math.floor((0xffffffff - 8 - 44) / 2);
    expect(wavByteLength(maxFrames)).not.toBeNull();
    expect(wavByteLength(maxFrames + 1)).toBeNull();
    expect(wavOverflowFrames(maxFrames)).toBe(false);
    expect(wavOverflowFrames(maxFrames + 1)).toBe(true);
  });
});

describe('display conversion (M08.11)', () => {
  it('converts integer frames to ms only at the display edge', () => {
    expect(framesToMs(24000, 24000)).toBe(1000);
    expect(framesToMs(0, 24000)).toBe(0);
    expect(framesToMs(12000, 48000)).toBe(250);
  });
});
