import { decodeCover } from '../text/book-metadata';
/**
 * Versioned project backup/export (M04.8–M04.10).
 *
 * Container: a zip with `manifest.json` first, then one entry per stored
 * file (source bytes, take WAVs). The manifest lists each file's size and
 * SHA-256 (hashed with bounded reads at creation time) plus a checksum over
 * the canonicalized records, so import validates versions, checksums,
 * references, and archive limits BEFORE anything is published (M04.9).
 *
 * Publish boundary: files are staged first (unreferenced — recovery treats
 * them as orphans while the backup lock is held), then all records are
 * written in ONE IndexedDB transaction. Failure before that transaction
 * removes the staged files and publishes nothing.
 *
 * Large files stream: creation reads each file in 1 MiB slices; the zip
 * writer compresses chunk by chunk. Whole backups never require whole-file
 * arrays on the write path.
 */
import { allRecords, getDb, getRecord } from './db';
import { deleteProjectData } from './recovery';
import { getFileStore, type FileStore } from './files';
import { blobSource, readZip, writeZip, type ZipEntryInput, type ZipLimits } from './zip';
import { sha256Blob, Sha256 } from '../util/sha256';
import type {
  ChapterRecord,
  ExportRecord,
  JobRecord,
  ProjectRecord,
  SegmentRecord,
  SourceRecord,
  TakeRecord,
  TakeSelectionRecord
} from './types';

export const BACKUP_FORMAT = 'pandrator-project-backup';
export const BACKUP_VERSION = 1;

export const BACKUP_LIMITS: ZipLimits = {
  maxEntries: 100_000,
  maxEntryBytes: 128 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024 * 1024
};

const KV_PREFIXES = ['pronunciation:', 'settings:'];
const READ_CHUNK = 1 << 20;

export interface BackupRecords {
  project: ProjectRecord;
  sources: SourceRecord[];
  chapters: ChapterRecord[];
  segments: SegmentRecord[];
  takes: TakeRecord[];
  selections: TakeSelectionRecord[];
  jobs: JobRecord[];
  exports: ExportRecord[];
  kv: { key: string; value: unknown }[];
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  version: number;
  createdAt: number;
  projectId: string;
  files: { path: string; bytes: number; sha256: string; kind: 'source' | 'take' }[];
  records: BackupRecords;
  recordsSha256: string;
}

/** Deterministic JSON with sorted object keys — the checksum basis. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

async function collectBackupRecords(projectId: string): Promise<BackupRecords> {
  const project = await getRecord('projects', projectId);
  if (!project) throw new Error(`project not found: ${projectId}`);
  const allTakes = await allRecords('takes');
  const takes = allTakes.filter((take) => take.projectId === projectId);
  const segmentIds = new Set(
    (await allRecords('segments'))
      .filter((segment) => segment.projectId === projectId)
      .map((segment) => segment.id)
  );
  const kv: { key: string; value: unknown }[] = [];
  for (const row of await allRecords('kv')) {
    if (KV_PREFIXES.some((prefix) => row.key.startsWith(`${prefix}${projectId}`))) {
      kv.push({ key: row.key, value: row.value });
    }
  }
  return {
    project,
    sources: (await allRecords('sources')).filter((s) => s.projectId === projectId),
    chapters: (await allRecords('chapters')).filter((c) => c.projectId === projectId),
    segments: (await allRecords('segments')).filter((s) => segmentIds.has(s.id)),
    takes,
    selections: (await allRecords('selections')).filter((s) => segmentIds.has(s.segmentId)),
    jobs: (await allRecords('jobs')).filter((j) => j.projectId === projectId),
    exports: (await allRecords('exports')).filter((e) => e.projectId === projectId),
    kv
  };
}

async function buildManifest(projectId: string): Promise<BackupManifest> {
  const records = await collectBackupRecords(projectId);
  const store = getFileStore();
  const files: BackupManifest['files'] = [];
  for (const source of records.sources) {
    const stat = await store.stat(source.opfsPath);
    if (!stat) throw new Error(`source file missing: ${source.opfsPath}`);
    files.push({
      path: source.opfsPath,
      bytes: stat.size,
      sha256: await sha256Blob(await store.readBlob(source.opfsPath), READ_CHUNK),
      kind: 'source'
    });
  }
  for (const take of records.takes) {
    if (take.state !== 'ready') continue;
    const stat = await store.stat(take.opfsPath);
    if (!stat) throw new Error(`take file missing: ${take.opfsPath}`);
    if (stat.size !== take.fileSize) throw new Error(`take size drift: ${take.id}`);
    files.push({
      path: take.opfsPath,
      bytes: stat.size,
      sha256: take.sha256,
      kind: 'take'
    });
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: Date.now(),
    projectId,
    files,
    records,
    recordsSha256: sha256(new TextEncoder().encode(canonicalJson(records)))
  };
}

function sha256(data: Uint8Array): string {
  return new Sha256().update(data).digestHex();
}

async function* fileChunks(path: string, store: FileStore): AsyncGenerator<Uint8Array> {
  const stat = await store.stat(path);
  if (!stat) throw new Error(`file missing during backup: ${path}`);
  for (let offset = 0; offset < stat.size; offset += READ_CHUNK) {
    yield await store.readSlice(path, offset, Math.min(READ_CHUNK, stat.size - offset));
  }
}

async function* backupEntries(manifest: BackupManifest): AsyncGenerator<ZipEntryInput> {
  const store = getFileStore();
  yield {
    name: 'manifest.json',
    data: new TextEncoder().encode(canonicalJson(manifest)),
    compress: false
  };
  for (const file of manifest.files) {
    yield {
      name: `files/${file.path}`,
      data: fileChunks(file.path, store),
      // Sources are already zip containers (EPUB) — store; WAV benefits.
      compress: file.kind === 'take'
    };
  }
}

/** Stream backup bytes to any sink (download, OPFS, test collector). */
export async function* createBackupChunks(projectId: string): AsyncGenerator<Uint8Array> {
  const manifest = await buildManifest(projectId);
  yield* writeZip(backupEntries(manifest));
}

export async function createBackupBlob(projectId: string): Promise<Blob> {
  const parts: BlobPart[] = [];
  for await (const chunk of createBackupChunks(projectId)) {
    parts.push(chunk.slice());
  }
  return new Blob(parts, { type: 'application/zip' });
}

export interface ImportBackupResult {
  projectId: string;
  sources: number;
  segments: number;
  takes: number;
  selections: number;
}

export class BackupValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupValidationError';
  }
}

export interface ImportBackupOptions {
  /** Remove an existing project with the same id first (destructive, explicit). */
  replaceExisting?: boolean;
  store?: FileStore;
  lockHeld?: (name: string) => Promise<boolean>;
}

/**
 * Validate then publish. The only side effects before the final transaction
 * are staged file writes, which are rolled back on any validation failure.
 */
export async function importBackup(
  blob: Blob,
  options: ImportBackupOptions = {}
): Promise<ImportBackupResult> {
  const store = options.store ?? getFileStore();
  const source = blobSource(blob);
  const staged: string[] = [];

  let manifest: BackupManifest | null = null;
  const fileEntries: { path: string; bytes: Uint8Array }[] = [];

  try {
    for await (const entry of readZip(source, blob.size, BACKUP_LIMITS)) {
      if (entry.name === 'manifest.json') {
        if (manifest) throw new BackupValidationError('duplicate manifest');
        manifest = parseManifest(entry.data);
        continue;
      }
      if (!manifest) {
        throw new BackupValidationError('manifest.json must be the first entry');
      }
      if (!entry.name.startsWith('files/')) {
        throw new BackupValidationError(`unexpected entry: ${entry.name}`);
      }
      const path = entry.name.slice('files/'.length);
      if (!path.startsWith('projects/')) {
        throw new BackupValidationError(`unexpected file path: ${path}`);
      }
      if (!path.includes(`projects/${manifest.projectId}/`)) {
        throw new BackupValidationError(`file belongs to another project: ${path}`);
      }
      const declared = manifest.files.find((file) => file.path === path);
      if (!declared) throw new BackupValidationError(`undeclared file: ${path}`);
      if (declared.bytes !== entry.data.length) {
        throw new BackupValidationError(`size mismatch for ${path}`);
      }
      if (sha256(entry.data) !== declared.sha256) {
        throw new BackupValidationError(`sha256 mismatch for ${path}`);
      }
      fileEntries.push({ path, bytes: entry.data });
    }
  } catch (error) {
    throw error instanceof BackupValidationError ? error : new BackupValidationError(String(error));
  }

  if (!manifest) throw new BackupValidationError('manifest.json missing');
  const declaredPaths = new Set(manifest.files.map((file) => file.path));
  for (const seen of fileEntries) {
    declaredPaths.delete(seen.path);
  }
  if (declaredPaths.size > 0) {
    throw new BackupValidationError(`missing files: ${[...declaredPaths].slice(0, 3).join(', ')}`);
  }

  const existing = await getRecord('projects', manifest.projectId);
  if (existing) {
    if (!options.replaceExisting) {
      throw new BackupValidationError(`project already exists: ${manifest.projectId}`);
    }
    await deleteProjectData(manifest.projectId, { store });
  }

  // Stage files at their final paths. They are unreferenced until the
  // publish transaction below; recovery skips sweeping while the backup lock
  // is held, so a crash mid-import leaves only removable orphans.
  try {
    for (const file of fileEntries) {
      await store.write(file.path, file.bytes);
      staged.push(file.path);
    }
    await publishRecords(manifest);
  } catch (error) {
    for (const path of staged) {
      await store.remove(path);
    }
    throw error instanceof BackupValidationError ? error : new BackupValidationError(String(error));
  }

  return {
    projectId: manifest.projectId,
    sources: manifest.records.sources.length,
    segments: manifest.records.segments.length,
    takes: manifest.records.takes.filter((take) => take.state === 'ready').length,
    selections: manifest.records.selections.length
  };
}

function parseManifest(bytes: Uint8Array): BackupManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new BackupValidationError('manifest.json is not valid JSON');
  }
  const manifest = parsed as BackupManifest;
  if (manifest.format !== BACKUP_FORMAT) {
    throw new BackupValidationError(`unknown format: ${String(manifest.format)}`);
  }
  if (manifest.version !== BACKUP_VERSION) {
    throw new BackupValidationError(
      `unsupported backup version ${String(manifest.version)} (expected ${BACKUP_VERSION})`
    );
  }
  if (!manifest.projectId || !Array.isArray(manifest.files) || !manifest.records) {
    throw new BackupValidationError('manifest fields missing');
  }
  const recordsSha = sha256(new TextEncoder().encode(canonicalJson(manifest.records)));
  if (recordsSha !== manifest.recordsSha256) {
    throw new BackupValidationError('records checksum mismatch');
  }
  if (manifest.records.project?.id !== manifest.projectId) {
    throw new BackupValidationError('project record does not match manifest');
  }
  try {
    decodeCover(manifest.records.project.coverDataUrl);
  } catch {
    throw new BackupValidationError('Invalid book cover');
  }
  return manifest;
}

/** One transaction across every record store — the publish commit point. */
async function publishRecords(manifest: BackupManifest): Promise<void> {
  const db = await getDb();
  const stores = [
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
  const tx = db.transaction(stores, 'readwrite');
  const r = manifest.records;
  await tx.objectStore('projects').put(r.project);
  for (const record of r.sources) await tx.objectStore('sources').put(record);
  for (const record of r.chapters) await tx.objectStore('chapters').put(record);
  for (const record of r.segments) await tx.objectStore('segments').put(record);
  for (const record of r.takes) await tx.objectStore('takes').put(record);
  for (const record of r.selections) await tx.objectStore('selections').put(record);
  for (const record of r.jobs) await tx.objectStore('jobs').put(record);
  for (const record of r.exports) await tx.objectStore('exports').put(record);
  for (const record of r.kv) await tx.objectStore('kv').put(record);
  await tx.done;
}
