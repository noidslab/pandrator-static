/**
 * Shared fixtures for storage integration tests (M04).
 * Real code paths only: fake-indexeddb backs db.ts, MemoryFileStore stands
 * in for OPFS with identical observable semantics.
 */
import { clearAll, closeDb, getRecord, putRecord, setRunToken } from '../../src/lib/storage/db';
import { MemoryFileStore, setFileStore } from '../../src/lib/storage/files';
import { Sha256 } from '../../src/lib/util/sha256';
import type {
  JobRecord,
  ProjectRecord,
  SegmentRecord,
  SourceRecord,
  TakeRecord
} from '../../src/lib/storage/types';

export async function freshState(): Promise<MemoryFileStore> {
  await closeDb();
  const store = new MemoryFileStore();
  setFileStore(store);
  await clearAll();
  return store;
}

export function makeProject(id = 'p1'): ProjectRecord {
  const now = 1_700_000_000_000;
  return {
    id,
    schemaVersion: 1,
    title: `Project ${id}`,
    language: 'en-us',
    sourceSha256: 'source-sha',
    sourceId: `src-${id}`,
    activeRevisionId: `rev-${id}`,
    createdAt: now,
    updatedAt: now
  };
}

export function makeSource(projectId = 'p1'): SourceRecord {
  return {
    id: `src-${projectId}`,
    projectId,
    fileName: 'book.epub',
    mediaType: 'application/epub+zip',
    byteSize: 4,
    sha256: 'src-sha',
    opfsPath: `projects/${projectId}/sources/src-${projectId}.epub`,
    createdAt: 1_700_000_000_000
  };
}

export function makeSegment(ordinal = 0, projectId = 'p1'): SegmentRecord {
  return {
    id: `seg-${projectId}-${ordinal}`,
    projectId,
    revisionId: `rev-${projectId}`,
    chapterId: `ch-${projectId}-0`,
    ordinal,
    sourceText: `Source paragraph ${ordinal}.`,
    speechText: `Source paragraph ${ordinal}.`,
    textRevision: 1,
    boundaryAfter: ordinal % 2 === 0 ? 'paragraph' : 'none',
    pronunciationRevision: 0
  };
}

export function makeTake(
  overrides: Partial<TakeRecord> & { id: string; projectId?: string }
): TakeRecord {
  const projectId = overrides.projectId ?? 'p1';
  return {
    segmentId: `seg-${projectId}-0`,
    projectId,
    requestSignature: 'sig-v1',
    modelId: 'onnx-community/Kokoro-82M-v1.0-ONNX',
    modelRevision: '1939ad2a8e416c0acfeecc08a694d14ef25f2231',
    backend: 'wasm',
    precision: 'q8',
    runtimeVersion: '1.22.0',
    voice: 'af_heart',
    speed: 1,
    sampleRate: 24000,
    sampleCount: 24000,
    channels: 1,
    fileSize: 0,
    sha256: '',
    opfsPath: `projects/${projectId}/takes/${overrides.id}.wav`,
    createdAt: 1_700_000_000_100,
    state: 'writing',
    ...overrides
  };
}

export function makeJob(projectId = 'p1', runToken = 'run-1'): JobRecord {
  return {
    id: `job-${projectId}`,
    projectId,
    runToken,
    manifestSegmentIds: [`seg-${projectId}-0`, `seg-${projectId}-1`],
    desiredSettings: { voice: 'af_heart', speed: 1, quality: 'auto' },
    state: 'running',
    progress: { total: 2, completed: 0, completedSamples: 0, failed: 0 },
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  };
}

/** Deterministic fake WAV: 44-byte header + sampleCount little-endian ints. */
export function fakeWav(sampleCount = 64): Uint8Array {
  const bytes = new Uint8Array(44 + sampleCount * 2);
  const header = 'RIFF----WAVEfmt ';
  bytes.set(new TextEncoder().encode(header), 0);
  new DataView(bytes.buffer).setUint32(4, 36 + sampleCount * 2, true);
  new DataView(bytes.buffer).setUint32(16, 16, true);
  new DataView(bytes.buffer).setUint16(20, 1, true);
  new DataView(bytes.buffer).setUint16(22, 1, true);
  new DataView(bytes.buffer).setUint32(24, 24000, true);
  new DataView(bytes.buffer).setUint32(28, 48000, true);
  new DataView(bytes.buffer).setUint16(32, 2, true);
  new DataView(bytes.buffer).setUint16(34, 16, true);
  bytes.set(new TextEncoder().encode('data'), 36);
  new DataView(bytes.buffer).setUint32(40, sampleCount * 2, true);
  return bytes;
}

export function sha256Hex(data: Uint8Array): string {
  return new Sha256().update(data).digestHex();
}

export async function seedProject(projectId = 'p1'): Promise<void> {
  await putRecord('projects', makeProject(projectId));
  await putRecord('sources', makeSource(projectId));
  await setRunToken(projectId, 'run-1');
}

export { getRecord };
