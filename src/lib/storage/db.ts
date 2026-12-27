/**
 * IndexedDB project records (M04.1) — thin typed wrapper over `idb`.
 *
 * Invariants from section 5: stable ids, explicit ordering, source text kept
 * separate from speech text, selections never erased by failed work, and the
 * take publish happening in ONE transaction across takes/selections/jobs so a
 * crash cannot leave a selected partial recording.
 */
import { openDB, type IDBPDatabase, type OpenDBCallbacks } from 'idb';
import {
  DB_VERSION,
  type ChapterRecord,
  type ExportRecord,
  type JobRecord,
  type ProjectRecord,
  type SegmentRecord,
  type SourceRecord,
  type TakeRecord,
  type TakeSelectionRecord
} from './types';

export interface PandratorDB {
  projects: ProjectRecord;
  sources: SourceRecord;
  chapters: ChapterRecord;
  segments: SegmentRecord;
  takes: TakeRecord;
  selections: TakeSelectionRecord;
  jobs: JobRecord;
  exports: ExportRecord;
  /** Small key/value bucket: run tokens, pronunciation rule lists, meta. */
  kv: { key: string; value: unknown };
}

const STORES: (keyof PandratorDB)[] = [
  'projects',
  'sources',
  'chapters',
  'segments',
  'takes',
  'selections',
  'jobs',
  'exports',
  'kv'
];

const UPGRADES: OpenDBCallbacks<PandratorDB> = {
  upgrade(db) {
    if (!db.objectStoreNames.contains('projects')) {
      db.createObjectStore('projects', { keyPath: 'id' });
    }
    if (!db.objectStoreNames.contains('sources')) {
      const store = db.createObjectStore('sources', { keyPath: 'id' });
      store.createIndex('projectId', 'projectId');
    }
    if (!db.objectStoreNames.contains('chapters')) {
      const store = db.createObjectStore('chapters', { keyPath: 'id' });
      store.createIndex('revision', ['projectId', 'revisionId']);
    }
    if (!db.objectStoreNames.contains('segments')) {
      const store = db.createObjectStore('segments', { keyPath: 'id' });
      store.createIndex('revision', ['projectId', 'revisionId']);
      store.createIndex('chapter', 'chapterId');
    }
    if (!db.objectStoreNames.contains('takes')) {
      const store = db.createObjectStore('takes', { keyPath: 'id' });
      store.createIndex('segment', 'segmentId');
      store.createIndex('project', 'projectId');
    }
    if (!db.objectStoreNames.contains('selections')) {
      const store = db.createObjectStore('selections', { keyPath: 'segmentId' });
      store.createIndex('project', 'projectId');
    }
    if (!db.objectStoreNames.contains('jobs')) {
      const store = db.createObjectStore('jobs', { keyPath: 'id' });
      store.createIndex('project', 'projectId');
    }
    if (!db.objectStoreNames.contains('exports')) {
      const store = db.createObjectStore('exports', { keyPath: 'id' });
      store.createIndex('project', 'projectId');
    }
    if (!db.objectStoreNames.contains('kv')) {
      db.createObjectStore('kv', { keyPath: 'key' });
    }
  },
  blocked() {
    // Another tab holds an older version open; caller surfaces a message.
  },
  blocking(_oldVersion, _newVersion, event) {
    // This tab blocks a newer open — close so the other tab can migrate.
    (event.target as IDBDatabase | null)?.close();
  },
  terminated() {
    // Browser teardown; the next getDb() reopens.
  }
};

let dbPromise: Promise<IDBPDatabase<PandratorDB>> | null = null;

export function getDb(): Promise<IDBPDatabase<PandratorDB>> {
  dbPromise ??= openDB<PandratorDB>('pandrator', DB_VERSION, UPGRADES);
  return dbPromise;
}

/** Test seam: close and forget the current handle (used with fake-indexeddb). */
export async function closeDb(): Promise<void> {
  if (dbPromise) {
    const db = await dbPromise;
    db.close();
    dbPromise = null;
  }
}

/** Wipe every store — only for test profiles and explicit recovery fixtures. */
export async function clearAll(db?: IDBPDatabase<PandratorDB>): Promise<void> {
  const handle = db ?? (await getDb());
  const tx = handle.transaction(STORES as string[], 'readwrite');
  await Promise.all(STORES.map((store) => tx.objectStore(store).clear()));
  await tx.done;
}

// --- generic record access -------------------------------------------------

export async function putRecord<K extends keyof PandratorDB>(
  store: K,
  value: PandratorDB[K]
): Promise<void> {
  await (await getDb()).put(store as string, value);
}

export async function getRecord<K extends keyof PandratorDB>(
  store: K,
  key: string
): Promise<PandratorDB[K] | undefined> {
  return (await getDb()).get(store as string, key);
}

export async function deleteRecord<K extends keyof PandratorDB>(
  store: K,
  key: string
): Promise<void> {
  await (await getDb()).delete(store as string, key);
}

export async function allRecords<K extends keyof PandratorDB>(store: K): Promise<PandratorDB[K][]> {
  return (await getDb()).getAll(store as string);
}

/** Everything the database knows about one project, or nothing if that fails. */
export async function deleteProjectRecords(projectId: string): Promise<void> {
  const tx = (await getDb()).transaction(STORES as string[], 'readwrite');
  await Promise.all(
    STORES.map(async (name) => {
      const store = tx.objectStore(name);
      const [keys, rows] = await Promise.all([store.getAllKeys(), store.getAll()]);
      const belongs = (row: { projectId?: string }, key: IDBValidKey): boolean =>
        name === 'projects'
          ? key === projectId
          : name === 'kv'
            ? String(key).split(':').includes(projectId)
            : row.projectId === projectId;
      await Promise.all(
        keys.filter((key, i) => belongs(rows[i], key)).map((key) => store.delete(key))
      );
    })
  );
  await tx.done;
}

// --- scoped queries --------------------------------------------------------

export async function segmentsForRevision(
  projectId: string,
  revisionId: string
): Promise<SegmentRecord[]> {
  const db = await getDb();
  const rows = await db.getAllFromIndex('segments', 'revision', [projectId, revisionId]);
  return rows.sort((a, b) => a.ordinal - b.ordinal);
}

export async function chaptersForRevision(
  projectId: string,
  revisionId: string
): Promise<ChapterRecord[]> {
  const db = await getDb();
  const rows = await db.getAllFromIndex('chapters', 'revision', [projectId, revisionId]);
  return rows.sort((a, b) => a.ordinal - b.ordinal);
}

export async function takesForSegment(segmentId: string): Promise<TakeRecord[]> {
  const db = await getDb();
  const rows = await db.getAllFromIndex('takes', 'segment', segmentId);
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}

export async function takesForProject(projectId: string): Promise<TakeRecord[]> {
  const db = await getDb();
  return db.getAllFromIndex('takes', 'project', projectId);
}

export async function writingTakes(): Promise<TakeRecord[]> {
  const rows = await allRecords('takes');
  return rows.filter((take) => take.state === 'writing');
}

export async function selectionFor(segmentId: string): Promise<TakeSelectionRecord | undefined> {
  return getRecord('selections', segmentId);
}

export async function selectionsForProject(projectId: string): Promise<TakeSelectionRecord[]> {
  const db = await getDb();
  return db.getAllFromIndex('selections', 'project', projectId);
}

export async function jobsForProject(projectId: string): Promise<JobRecord[]> {
  const db = await getDb();
  return db.getAllFromIndex('jobs', 'project', projectId);
}

export async function exportsForProject(projectId: string): Promise<ExportRecord[]> {
  const db = await getDb();
  return db.getAllFromIndex('exports', 'project', projectId);
}

// --- key/value helpers -----------------------------------------------------

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const row = await getRecord('kv', key);
  return row?.value as T | undefined;
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  await putRecord('kv', { key, value });
}

export async function kvDelete(key: string): Promise<void> {
  await deleteRecord('kv', key);
}

/** Current run token for a project — committing work must match this. */
export function runTokenKey(projectId: string): string {
  return `runToken:${projectId}`;
}

export async function getRunToken(projectId: string): Promise<string | null> {
  return (await kvGet<string>(runTokenKey(projectId))) ?? null;
}

export async function setRunToken(projectId: string, runToken: string): Promise<void> {
  await kvSet(runTokenKey(projectId), runToken);
}

// --- atomic take publish (section 5, step 4) -------------------------------

export interface TakePublish {
  take: TakeRecord;
  /** Applied only if the segment still wants it and the take is ready. */
  selection?: TakeSelectionRecord;
  /**
   * Job to advance in the same transaction. Progress is updated only when
   * this publish still belongs to that job's run token.
   */
  jobProgress?: { jobId: string; runToken: string; addCompletedSamples: number };
}

/**
 * Publishes a completed take in ONE readwrite transaction:
 *   - the take becomes 'ready',
 *   - the intended selection is written (only if its take id matches),
 *   - the job's durable progress advances.
 * A crash before this transaction leaves only a 'writing' row that recovery
 * removes — a partial file can never appear as a selected good recording.
 */
export async function publishTake(publish: TakePublish): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['takes', 'selections', 'jobs'], 'readwrite');
  const takes = tx.objectStore('takes');
  const selections = tx.objectStore('selections');
  const jobs = tx.objectStore('jobs');

  const current = await takes.get(publish.take.id);
  if (!current || current.state !== 'writing') {
    tx.abort();
    await tx.done.catch(() => {
      // The abort rejection is the expected outcome here.
    });
    throw new Error(`take ${publish.take.id} is not in writing state`);
  }
  await takes.put({ ...publish.take, state: 'ready' });

  if (publish.selection) {
    const wanted = publish.selection.takeId === publish.take.id;
    if (wanted) {
      await selections.put(publish.selection);
    }
  }

  if (publish.jobProgress) {
    const job = await jobs.get(publish.jobProgress.jobId);
    if (job && job.runToken === publish.jobProgress.runToken) {
      await jobs.put({
        ...job,
        progress: {
          ...job.progress,
          completed: job.progress.completed + 1,
          completedSamples: job.progress.completedSamples + publish.jobProgress.addCompletedSamples
        },
        updatedAt: Date.now()
      });
    }
  }

  await tx.done;
}

/**
 * Reserve-then-write first step: a 'writing' row plus intent fields. The row
 * is invisible to selection logic because state !== 'ready'.
 */
export async function reserveTake(take: TakeRecord): Promise<void> {
  if (take.state !== 'writing') {
    throw new Error('reserveTake requires state=writing');
  }
  await putRecord('takes', take);
}
