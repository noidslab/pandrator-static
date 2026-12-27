/**
 * Export timeline planning (M08.3, M08.9–M08.11).
 *
 * Pause defaults are defined ONCE here (M08.10): no extra pause inside a
 * paragraph, 300 ms at paragraph boundaries, 1000 ms at chapter boundaries.
 * A segment's `boundaryAfter` is a single value, so only the strongest
 * boundary applies and only once, by construction.
 *
 * Every position in the plan is an integer number of output sample frames
 * (M08.11); milliseconds appear only at display/metadata conversion.
 */
import { wavByteLength } from './wav';
import type { ChapterRecord, SegmentRecord, TakeRecord } from '../storage/types';

export const PAUSE_MS = {
  none: 0,
  paragraph: 300,
  chapter: 1000
} as const;

export interface PlannedTake {
  segmentId: string;
  ordinal: number;
  chapterId: string;
  takeId: string;
  opfsPath: string;
  takeSampleRate: number;
  takeFrames: number;
  /** Pause frames inserted AFTER this take. */
  pauseFrames: number;
}

export interface PlannedChapter {
  chapterId: string;
  title: string;
  ordinal: number;
  /** First output frame of this chapter. */
  startFrame: number;
  frameCount: number;
}

export interface ExportIssue {
  segmentId: string;
  ordinal: number;
  reason:
    | 'no-selection'
    | 'take-missing'
    | 'take-not-ready'
    | 'file-missing'
    | 'file-invalid'
    | 'mixed-sample-rate';
  detail: string;
}

export interface ExportPlan {
  sampleRate: number;
  takes: PlannedTake[];
  chapters: PlannedChapter[];
  takeFrames: number;
  pauseFrames: number;
  totalFrames: number;
}

function framesFromMs(ms: number, sampleRate: number): number {
  return Math.round((ms * sampleRate) / 1000);
}

export function framesToMs(frames: number, sampleRate: number): number {
  return Math.round((frames * 1000) / sampleRate);
}

/**
 * Validate takes and build the immutable export plan.
 *
 * Refuses mixed sample rates (V1 does not permit them, so no resampling
 * path exists), missing/invalid takes, and files whose byte size does not
 * match their recorded sample count. Every refusal names the segment so the
 * UI can point the user at exactly what needs attention (M08.1).
 */
export async function planExport(input: {
  sampleRate: number;
  segments: SegmentRecord[];
  takesBySegment: Map<string, TakeRecord>;
  selectionsBySegment: Map<string, { takeId: string }>;
  chapters: ChapterRecord[];
  stat: (path: string) => Promise<{ size: number } | null>;
}): Promise<{ plan: ExportPlan | null; issues: ExportIssue[] }> {
  const issues: ExportIssue[] = [];
  const takes: PlannedTake[] = [];
  const orderedSegments = [...input.segments].sort((a, b) => a.ordinal - b.ordinal);
  let takeFrames = 0;
  let pauseFrames = 0;

  for (const segment of orderedSegments) {
    const base = { segmentId: segment.id, ordinal: segment.ordinal };
    const selection = input.selectionsBySegment.get(segment.id);
    if (!selection) {
      issues.push({
        ...base,
        reason: 'no-selection',
        detail: 'No take is selected for this segment.'
      });
      continue;
    }
    const take = input.takesBySegment.get(selection.takeId);
    if (!take) {
      issues.push({
        ...base,
        reason: 'take-missing',
        detail: `Selected take ${selection.takeId} no longer exists.`
      });
      continue;
    }
    if (take.state !== 'ready') {
      issues.push({
        ...base,
        reason: 'take-not-ready',
        detail: `Take ${take.id} is in state “${take.state}”, not ready.`
      });
      continue;
    }
    if (take.sampleRate !== input.sampleRate) {
      issues.push({
        ...base,
        reason: 'mixed-sample-rate',
        detail: `Take is ${take.sampleRate} Hz but the export runs at ${input.sampleRate} Hz. V1 does not resample.`
      });
      continue;
    }
    const stat = await input.stat(take.opfsPath);
    if (!stat) {
      issues.push({
        ...base,
        reason: 'file-missing',
        detail: `Audio file ${take.opfsPath} is missing from storage.`
      });
      continue;
    }
    const expectedSize = wavByteLength(take.sampleCount);
    if (expectedSize === null || stat.size !== expectedSize || take.sampleCount <= 0) {
      issues.push({
        ...base,
        reason: 'file-invalid',
        detail: `Audio file is ${stat.size} bytes; expected ${expectedSize ?? 'a valid WAV'} for ${take.sampleCount} samples.`
      });
      continue;
    }
    const segmentPauseFrames =
      segment.boundaryAfter === 'none'
        ? 0
        : framesFromMs(PAUSE_MS[segment.boundaryAfter], input.sampleRate);
    takes.push({
      segmentId: segment.id,
      ordinal: segment.ordinal,
      chapterId: segment.chapterId,
      takeId: take.id,
      opfsPath: take.opfsPath,
      takeSampleRate: take.sampleRate,
      takeFrames: take.sampleCount,
      pauseFrames: segmentPauseFrames
    });
    takeFrames += take.sampleCount;
    pauseFrames += segmentPauseFrames;
  }

  if (issues.length > 0) {
    return { plan: null, issues };
  }

  // Chapter timeline over the finalized take order.
  const chapters: PlannedChapter[] = [];
  const chapterTitle = new Map(input.chapters.map((chapter) => [chapter.id, chapter.title]));
  let cursor = 0;
  for (const planned of takes) {
    const last = chapters[chapters.length - 1];
    if (last && last.chapterId === planned.chapterId) {
      last.frameCount += planned.takeFrames + planned.pauseFrames;
    } else {
      chapters.push({
        chapterId: planned.chapterId,
        title: chapterTitle.get(planned.chapterId) ?? '',
        ordinal: chapters.length,
        startFrame: cursor,
        frameCount: planned.takeFrames + planned.pauseFrames
      });
    }
    cursor += planned.takeFrames + planned.pauseFrames;
  }

  return {
    plan: {
      sampleRate: input.sampleRate,
      takes,
      chapters,
      takeFrames,
      pauseFrames,
      totalFrames: takeFrames + pauseFrames
    },
    issues: []
  };
}

/** True when a WAV of this frame count would overflow the RIFF size fields. */
export function wavOverflowFrames(frames: number, channels = 1): boolean {
  return wavByteLength(frames * channels) === null;
}
