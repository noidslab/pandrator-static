/**
 * Startup reconciliation (M04.4, section 5).
 *
 * Runs once after load, before the UI offers Resume:
 *   - unfinished 'writing' take rows and their files are removed (a file
 *     becomes a valid take only at publish);
 *   - files with no ready record (crash between write and publish, or a
 *     record deleted) are swept — but only when no other tab holds the
 *     generation lock, so an active neighbour's in-flight write is never
 *     treated as crashed;
 *   - jobs left 'running'/'pausing' are marked 'interrupted' only when the
 *     lock is free; a live second tab keeps ownership (M06.11, G10).
 *
 * Valid ready takes, selections, sources, and model assets are never touched.
 */
import { allRecords, deleteProjectRecords, deleteRecord, kvSet, putRecord } from './db';
import { getFileStore, type FileStore } from './files';
import { EXPORT_LOCK, GENERATION_LOCK, isLockHeld, projectLockName } from './locks';
import type { ExportRecord as AudioExportRecord } from '../audio/export';
import type { JobRecord } from './types';

export interface ReconcileReport {
  removedWritingTakes: string[];
  removedWritingExports: string[];
  removedOrphanFiles: string[];
  interruptedJobs: string[];
  /** True when another tab holds a lock: orphan sweep and job marking skipped. */
  skippedForActiveTab: boolean;
}

export interface ReconcileOptions {
  store?: FileStore;
  /** Override lock detection in tests; defaults to navigator.locks. */
  lockHeld?: (name: string) => Promise<boolean>;
}

function takePathToKey(path: string): string {
  // projects/<projectId>/takes/<takeId>.wav -> takeId
  const parts = path.split('/');
  const fileName = parts[parts.length - 1];
  return fileName.replace(/\.[^.]+$/, '');
}

export async function reconcileOnStartup(options: ReconcileOptions = {}): Promise<ReconcileReport> {
  const store = options.store ?? getFileStore();
  const lockHeld = options.lockHeld ?? isLockHeld;
  const report: ReconcileReport = {
    removedWritingTakes: [],
    removedWritingExports: [],
    removedOrphanFiles: [],
    interruptedJobs: [],
    skippedForActiveTab: false
  };

  // A live neighbour may be mid-commit: writing rows and orphan sweeps are
  // only safe while the owning lock is free.
  const generationHeld = await lockHeld(GENERATION_LOCK);
  const exportHeld = await lockHeld(EXPORT_LOCK);

  // 1. Unfinished take reservations: never valid, always removable — unless
  // another tab currently owns generation (its commit would be in flight).
  if (generationHeld) {
    report.skippedForActiveTab = true;
  } else {
    const takes = await allRecords('takes');
    for (const take of takes) {
      if (take.state === 'writing') {
        await store.remove(take.opfsPath);
        await deleteRecord('takes', take.id);
        report.removedWritingTakes.push(take.id);
      }
    }
  }

  // 2. Unfinished export reservations: same rule under the export lock.
  if (exportHeld) {
    report.skippedForActiveTab = true;
  } else {
    for (const record of await allRecords('exports')) {
      if (record.state === 'writing' && record.opfsPath) {
        await store.remove(record.opfsPath);
        await deleteRecord('exports', record.id);
        report.removedWritingExports.push(record.id);
      }
    }
  }

  // Streaming audio exports are persisted in kv, separate from legacy export
  // reservations. A closed tab cannot finish them: discard partial output and
  // retain a failed record so the user can prepare a fresh export.
  if (!exportHeld) {
    for (const row of await allRecords('kv')) {
      if (!row.key.startsWith('exports:') || !Array.isArray(row.value)) continue;
      const records = row.value as AudioExportRecord[];
      let changed = false;
      for (const record of records) {
        if (record.state !== 'running') continue;
        await store.remove(record.filePath);
        record.state = 'failed';
        record.error = 'Export interrupted. Prepare again to retry.';
        record.completedAt = Date.now();
        report.removedWritingExports.push(record.id);
        changed = true;
      }
      if (changed) await kvSet(row.key, records);
    }
  }

  // 3. Orphan file sweep only when no other tab can be mid-write.
  if (generationHeld) {
    report.skippedForActiveTab = true;
  } else {
    const takes = await allRecords('takes');
    const readyTakes = new Set(
      takes.filter((take) => take.state === 'ready').map((take) => take.id)
    );
    const projectIds = new Set<string>();
    for (const project of await allRecords('projects')) projectIds.add(project.id);
    for (const dir of await store.listDirs('projects')) projectIds.add(dir);

    for (const projectId of projectIds) {
      const dir = `projects/${projectId}/takes`;
      for (const name of await store.listFiles(dir)) {
        const takeId = takePathToKey(name);
        if (!readyTakes.has(takeId)) {
          await store.remove(`${dir}/${name}`);
          report.removedOrphanFiles.push(`${dir}/${name}`);
        }
      }
    }
  }

  // 4. Jobs: interrupted only when no tab owns generation.
  const jobs = await allRecords('jobs');
  for (const job of jobs) {
    if (job.state !== 'running' && job.state !== 'pausing') continue;
    // Re-read the locks: a neighbour tab may have taken over since step 3.
    const stillOwned =
      (await lockHeld(GENERATION_LOCK)) || (await lockHeld(projectLockName(job.projectId)));
    if (stillOwned) {
      report.skippedForActiveTab = true;
      continue;
    }
    const updated: JobRecord = { ...job, state: 'interrupted', updatedAt: Date.now() };
    await putRecord('jobs', updated);
    report.interruptedJobs.push(job.id);
  }

  return report;
}

/**
 * Explicit project deletion (M04.7): removes only this project's records,
 * settings and OPFS subtree. Model assets under `models/` and other projects
 * are untouched by construction (paths are namespaced per project id). The
 * records go in one transaction, so a closed tab never leaves half a book.
 */
export async function deleteProjectData(
  projectId: string,
  options: ReconcileOptions = {}
): Promise<void> {
  const store = options.store ?? getFileStore();
  await deleteProjectRecords(projectId);
  await store.removeDir(`projects/${projectId}`);
}
