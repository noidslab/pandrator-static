import { narrationSegments } from './narration-scope';
/**
 * Subtitle export (M12): one SRT cue per planned take, timed from the
 * export plan's integer frame offsets (M08.11) — never from playback clocks
 * or wall time.
 *
 * This is derived data, not a new transcription layer: the cue text is the
 * reviewed segment speech text, and the cue window covers the take audio
 * only (the trailing pause belongs to the pacing, not the spoken words).
 * M12.5 scoped transcription/subtitle *editing* stays out; with no inference
 * and no change to take semantics this is narration-timed cues only.
 */
import {
  chaptersForRevision,
  getRecord,
  segmentsForRevision,
  selectionsForProject,
  takesForProject
} from '../storage/db';
import { framesToMs, planExport, type ExportPlan } from '../audio/timeline';
import { getFileStore } from '../storage/files';

export interface SubtitleCue {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
}

export interface SubtitleExport {
  fileName: string;
  text: string;
  cueCount: number;
}

function safeFileName(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `${cleaned || 'audiobook'}.srt`;
}

function srtTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const minutes = Math.floor((clamped % 3_600_000) / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1000);
  const millis = clamped % 1000;
  const pad = (value: number, width: number): string => String(value).padStart(width, '0');
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)},${pad(millis, 3)}`;
}

/**
 * Render SRT from an already-captured export plan. Pure function over the
 * immutable plan + the segment speech text map — unit-testable without
 * storage. Cue `i` starts at the take's plan offset; it ends at offset +
 * take frames (pauses excluded).
 */
export function renderSrt(
  plan: ExportPlan,
  speechTextBySegment: Map<string, string>
): SubtitleExport {
  const cues: SubtitleCue[] = [];
  let cursor = 0;
  let index = 0;
  for (const planned of plan.takes) {
    const text = (speechTextBySegment.get(planned.segmentId) ?? '').trim();
    const startMs = framesToMs(cursor, plan.sampleRate);
    const endMs = framesToMs(cursor + planned.takeFrames, plan.sampleRate);
    cursor += planned.takeFrames + planned.pauseFrames;
    if (!text) continue;
    index += 1;
    cues.push({ index, startMs, endMs, text });
  }
  const body = cues
    .map(
      (cue) =>
        `${cue.index}\n${srtTimestamp(cue.startMs)} --> ${srtTimestamp(cue.endMs)}\n${cue.text}`
    )
    .join('\n\n');
  return {
    fileName: '',
    text: body.length > 0 ? `${body}\n` : '',
    cueCount: cues.length
  };
}

/**
 * Build the SRT for a project scope using the same planning path as audio
 * export (same segment order, same take selection, same refusal rules).
 * Returns null with the blocking issues when no valid plan exists.
 */
export async function buildSubtitles(
  projectId: string,
  scope?: { chapterId: string }
): Promise<{ export: SubtitleExport | null; issues: { segmentId: string; reason: string }[] }> {
  const project = await getRecord('projects', projectId);
  if (!project) return { export: null, issues: [] };
  const chapters = await chaptersForRevision(projectId, project.activeRevisionId);
  let segments = narrationSegments(
    await segmentsForRevision(projectId, project.activeRevisionId),
    chapters
  );
  if (scope) {
    segments = segments.filter((segment) => segment.chapterId === scope.chapterId);
  }
  if (segments.length === 0) return { export: null, issues: [] };
  const selections = new Map(
    (await selectionsForProject(projectId)).map((entry) => [entry.segmentId, entry])
  );
  const takes = new Map((await takesForProject(projectId)).map((entry) => [entry.id, entry]));
  const takeRate = [...takes.values()].find((take) => take.state === 'ready')?.sampleRate ?? 24000;

  const { plan, issues } = await planExport({
    sampleRate: takeRate,
    segments,
    takesBySegment: takes,
    selectionsBySegment: selections,
    chapters,
    stat: (path) => getFileStore().stat(path)
  });
  if (!plan) {
    return {
      export: null,
      issues: issues.map((issue) => ({ segmentId: issue.segmentId, reason: issue.reason }))
    };
  }
  const speech = new Map(segments.map((segment) => [segment.id, segment.speechText]));
  const rendered = renderSrt(plan, speech);
  if (rendered.cueCount === 0) return { export: null, issues: [] };
  return {
    export: { ...rendered, fileName: safeFileName(project.title) },
    issues: []
  };
}
