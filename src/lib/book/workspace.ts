/**
 * The book that is open. Pandrator works on one book at a time: it stays open
 * across reloads until the user clears it.
 */
import { exportsForProject } from '../audio/export';
import { activeRecording } from '../jobs/recorder';
import { allRecords, getRecord, kvDelete, kvGet, kvSet, takesForProject } from '../storage/db';
import { EXPORT_LOCK, GENERATION_LOCK, isLockHeld } from '../storage/locks';
import { deleteProjectData } from '../storage/recovery';
import type { ProjectRecord } from '../storage/types';

const OPEN_BOOK = 'settings:activeProject';

export async function openedBook(): Promise<ProjectRecord | undefined> {
  const id = await kvGet<string>(OPEN_BOOK);
  return id ? getRecord('projects', id) : undefined;
}

export async function rememberOpened(project: ProjectRecord): Promise<void> {
  await kvSet(OPEN_BOOK, project.id);
}

/** Books of earlier versions, which kept several. Newest first. */
export async function otherBooks(): Promise<ProjectRecord[]> {
  const opened = await kvGet<string>(OPEN_BOOK);
  return (await allRecords('projects'))
    .filter(({ id }) => id !== opened)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export interface BookContents {
  recordings: number;
  audioMs: number;
  /** The whole book was saved to a file at least once. */
  saved: boolean;
}

export async function contentsOf(projectId: string): Promise<BookContents> {
  const takes = (await takesForProject(projectId)).filter(({ state }) => state === 'ready');
  const files = await exportsForProject(projectId);
  return {
    recordings: takes.length,
    audioMs: takes.reduce((ms, take) => ms + (1000 * take.sampleCount) / take.sampleRate, 0),
    saved: files.some(({ state, manifest }) => state === 'ready' && manifest.scope.kind === 'book')
  };
}

/** Another tab is recording or saving, so no book may be removed now (M08.2). */
export async function busyInOtherTab(savingHere: boolean): Promise<boolean> {
  return (
    (!activeRecording() && (await isLockHeld(GENERATION_LOCK))) ||
    (!savingHere && (await isLockHeld(EXPORT_LOCK)))
  );
}

/** Remove a book with its recordings and settings. */
export async function removeBook(projectId: string): Promise<void> {
  const opened = await kvGet<string>(OPEN_BOOK);
  await deleteProjectData(projectId);
  if (opened === projectId) await kvDelete(OPEN_BOOK);
}
