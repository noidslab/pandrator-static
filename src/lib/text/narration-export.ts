/**
 * Narration text export (M12): the reviewed book text as a UTF-8 .txt file,
 * preserving the [[Chapter]]Title convention used by the TXT/paste import, so
 * an exported file can be re-imported without losing structure.
 */
import { chaptersForRevision, getRecord, segmentsForRevision } from '../storage/db';

export interface NarrationExport {
  fileName: string;
  text: string;
  segmentCount: number;
}

function safeFileName(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `${cleaned || 'audiobook'}.txt`;
}

export async function buildNarrationText(
  projectId: string,
  scope?: { chapterId: string }
): Promise<NarrationExport | null> {
  const project = await getRecord('projects', projectId);
  if (!project) return null;
  let chapters = await chaptersForRevision(projectId, project.activeRevisionId);
  let segments = await segmentsForRevision(projectId, project.activeRevisionId);
  if (scope) {
    chapters = chapters.filter((chapter) => chapter.id === scope.chapterId);
    segments = segments.filter((segment) => segment.chapterId === scope.chapterId);
  }
  const byOrdinal = (a: { ordinal: number }, b: { ordinal: number }): number =>
    a.ordinal - b.ordinal;
  const parts: string[] = [];
  let segmentCount = 0;
  const chapterIds = new Set(chapters.map((chapter) => chapter.id));
  for (const chapter of chapters) {
    const own = segments.filter((segment) => segment.chapterId === chapter.id).sort(byOrdinal);
    if (own.length === 0) continue;
    parts.push(`[[Chapter]]${chapter.title}`);
    for (const segment of own) parts.push(segment.sourceText);
    segmentCount += own.length;
  }
  // Defensive: segments whose chapter is missing from the revision still
  // export (ordered by ordinal) instead of silently disappearing.
  const orphans = segments.filter((segment) => !chapterIds.has(segment.chapterId)).sort(byOrdinal);
  for (const segment of orphans) parts.push(segment.sourceText);
  segmentCount += orphans.length;
  if (parts.length === 0) return null;
  return {
    fileName: safeFileName(project.title),
    text: `${parts.join('\n\n')}\n`,
    segmentCount
  };
}
