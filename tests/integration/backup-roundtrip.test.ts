/**
 * M04.8–M04.10 — versioned project backup: streaming round trip, validation
 * before publish, archive limits, and the required recovery scenario
 * (export → clear local state → restore with same selections and audio
 * hashes).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  BACKUP_VERSION,
  BackupValidationError,
  canonicalJson,
  createBackupBlob,
  importBackup
} from '../../src/lib/storage/project-backup';
import {
  clearAll,
  getRecord,
  putRecord,
  selectionFor,
  setRunToken
} from '../../src/lib/storage/db';
import { getFileStore } from '../../src/lib/storage/files';
import { reconcileOnStartup } from '../../src/lib/storage/recovery';
import { blobSource, readZip, writeZip, ZipFormatError } from '../../src/lib/storage/zip';
import type { TakeSelectionRecord } from '../../src/lib/storage/types';
import {
  fakeWav,
  freshState,
  makeJob,
  makeProject,
  makeSegment,
  makeSource,
  makeTake,
  seedProject,
  sha256Hex
} from './helpers';

async function zipOf(
  entries: AsyncIterable<{
    name: string;
    data: Uint8Array | AsyncIterable<Uint8Array>;
    compress?: boolean;
  }>
): Promise<Blob> {
  const parts: BlobPart[] = [];
  for await (const chunk of writeZip(entries)) {
    parts.push(chunk.slice() as unknown as BlobPart);
  }
  return new Blob(parts);
}

async function readAll(
  blob: Blob,
  limits: { maxEntries: number; maxEntryBytes: number; maxTotalBytes: number }
): Promise<number> {
  let total = 0;
  for await (const entry of readZip(blobSource(blob), blob.size, limits)) {
    total += entry.data.length;
  }
  return total;
}

async function seedFullProject(projectId = 'p1'): Promise<{
  bytes: Uint8Array;
  selection: TakeSelectionRecord;
}> {
  const store = getFileStore();
  await putRecord('projects', makeProject(projectId));
  const source = makeSource(projectId);
  await putRecord('sources', source);
  await store.write(source.opfsPath, new TextEncoder().encode('fake epub bytes'));
  await putRecord('segments', makeSegment(0, projectId));
  await putRecord('segments', makeSegment(1, projectId));
  await putRecord('jobs', makeJob(projectId, 'run-1'));
  await setRunToken(projectId, 'run-1');
  await putRecord('kv', {
    key: `pronunciation:${projectId}`,
    value: { rules: [{ find: 'gif', replace: 'jif' }], caseSensitive: false }
  });

  const take = makeTake({ id: 'take-bk', state: 'ready', sampleCount: 64 });
  const bytes = fakeWav(64);
  const hash = sha256Hex(bytes);
  await putRecord('takes', { ...take, sha256: hash, fileSize: bytes.byteLength });
  await store.write(take.opfsPath, bytes);

  const selection: TakeSelectionRecord = {
    segmentId: take.segmentId,
    projectId,
    takeId: take.id,
    selectedAt: Date.now()
  };
  await putRecord('selections', selection);
  return { bytes, selection };
}

describe('backup round trip (M04.10)', () => {
  let store: Awaited<ReturnType<typeof freshState>>;

  beforeEach(async () => {
    store = await freshState();
    await seedProject('p1');
  });

  it('restores records, selections, and audio hashes after a full wipe', async () => {
    const { bytes, selection } = await seedFullProject('p1');

    const blob = await createBackupBlob('p1');
    expect(blob.size).toBeGreaterThan(0);

    // Clear local state entirely (test-profile scenario).
    await clearAll();
    await store.removeDir('projects/p1');
    expect(await getRecord('projects', 'p1')).toBeUndefined();

    const result = await importBackup(blob, { store });
    expect(result).toEqual({
      projectId: 'p1',
      sources: 1,
      segments: 2,
      takes: 1,
      selections: 1
    });

    expect((await getRecord('projects', 'p1'))?.title).toBe('Project p1');
    expect((await selectionFor('seg-p1-0'))?.takeId).toBe(selection.takeId);
    expect((await getRecord('takes', 'take-bk'))?.sha256).toBe(sha256Hex(bytes));
    const restoredBytes = await store.read('projects/p1/takes/take-bk.wav');
    expect(sha256Hex(restoredBytes)).toBe(sha256Hex(bytes));
    expect(await store.stat('projects/p1/sources/src-p1.epub')).not.toBeNull();
    expect(await getRecord('kv', 'pronunciation:p1')).toMatchObject({
      value: { rules: [{ find: 'gif', replace: 'jif' }], caseSensitive: false }
    });
  });

  it('restored project passes reconciliation without losing takes', async () => {
    await seedFullProject('p1');
    const blob = await createBackupBlob('p1');
    await clearAll();
    await store.removeDir('projects/p1');
    await importBackup(blob, { store });

    const report = await reconcileOnStartup({ store, lockHeld: async () => false });
    expect(report.removedWritingTakes).toEqual([]);
    expect(report.removedOrphanFiles).toEqual([]);
    expect((await getRecord('takes', 'take-bk'))?.state).toBe('ready');
  });

  it('refuses to overwrite an existing project without replaceExisting', async () => {
    await seedFullProject('p1');
    const blob = await createBackupBlob('p1');
    await expect(importBackup(blob, { store })).rejects.toThrow(/already exists/);
    const result = await importBackup(blob, { store, replaceExisting: true });
    expect(result.takes).toBe(1);
  });

  it('rejects a tampered archive before publishing anything', async () => {
    await seedFullProject('p1');
    const blob = await createBackupBlob('p1');
    const raw = new Uint8Array(await blob.arrayBuffer());
    // Flip a byte in the middle: manifest payload/CRC or entry data — every
    // path must fail validation.
    raw[Math.floor(raw.length / 2)] ^= 0xff;
    const tampered = new Blob([raw as unknown as BlobPart]);

    await clearAll();
    await store.removeDir('projects/p1');
    await expect(importBackup(tampered, { store })).rejects.toThrow(BackupValidationError);
    expect(await getRecord('projects', 'p1')).toBeUndefined();
    expect(await store.stat('projects/p1/takes/take-bk.wav')).toBeNull();
  });

  it('rejects an unsupported backup version', async () => {
    const manifest = {
      format: 'pandrator-project-backup',
      version: BACKUP_VERSION + 1,
      createdAt: Date.now(),
      projectId: 'p1',
      files: [],
      records: null,
      recordsSha256: 'x'
    };
    const blob = await zipOf(
      (async function* () {
        yield {
          name: 'manifest.json',
          data: new TextEncoder().encode(JSON.stringify(manifest)),
          compress: false
        };
      })()
    );
    await expect(importBackup(blob, { store })).rejects.toThrow(/unsupported backup version/);
  });

  it('rejects a manifest whose records checksum does not match', async () => {
    const manifest = {
      format: 'pandrator-project-backup',
      version: BACKUP_VERSION,
      createdAt: Date.now(),
      projectId: 'p1',
      files: [],
      records: { project: makeProject('p1') },
      recordsSha256: 'deadbeef'
    };
    const blob = await zipOf(
      (async function* () {
        yield {
          name: 'manifest.json',
          data: new TextEncoder().encode(JSON.stringify(manifest)),
          compress: false
        };
      })()
    );
    await expect(importBackup(blob, { store })).rejects.toThrow(/checksum mismatch/);
  });

  it('canonicalJson is order-insensitive (checksum basis)', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(
      canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 })
    );
  });
});

describe('zip container (M04.9 validation spine)', () => {
  it('round-trips store + deflate entries with CRC verification', async () => {
    const text = new TextEncoder().encode('hello — round trip '.repeat(500));
    const randomish = new Uint8Array(5000);
    for (let i = 0; i < randomish.length; i += 1) randomish[i] = (i * 31 + 7) & 0xff;
    const archive = await zipOf(
      (async function* () {
        yield { name: 'a.json', data: text, compress: false };
        yield { name: 'dir/b.bin', data: randomish, compress: true };
        yield {
          name: 'dir/c.bin',
          data: (async function* () {
            yield randomish.subarray(0, 1000);
            yield randomish.subarray(1000, 3000);
            yield randomish.subarray(3000);
          })(),
          compress: true
        };
      })()
    );
    const entries: { name: string; data: Uint8Array }[] = [];
    for await (const entry of readZip(blobSource(archive), archive.size, {
      maxEntries: 10,
      maxEntryBytes: 1 << 20,
      maxTotalBytes: 1 << 20
    })) {
      entries.push({ name: entry.name, data: entry.data });
    }
    expect(entries.map((e) => e.name)).toEqual(['a.json', 'dir/b.bin', 'dir/c.bin']);
    expect(entries[0].data).toEqual(text);
    expect(entries[1].data).toEqual(randomish);
    expect(entries[2].data).toEqual(randomish);
  });

  it('enforces entry count, size, and total limits', async () => {
    const archive = await zipOf(
      (async function* () {
        yield { name: 'ok.txt', data: new Uint8Array(100), compress: true };
        yield { name: 'too-big.txt', data: new Uint8Array(4096), compress: true };
      })()
    );
    await expect(
      readAll(archive, { maxEntries: 1, maxEntryBytes: 1 << 20, maxTotalBytes: 1 << 20 })
    ).rejects.toThrow(/too many entries/);
    await expect(
      readAll(archive, { maxEntries: 10, maxEntryBytes: 1024, maxTotalBytes: 1 << 20 })
    ).rejects.toThrow(/too large/);
    await expect(
      readAll(archive, { maxEntries: 10, maxEntryBytes: 1 << 20, maxTotalBytes: 100 })
    ).rejects.toThrow(/too large/);
  });

  it('rejects path traversal in entry names', async () => {
    const evil = await zipOf(
      (async function* () {
        yield { name: '../escape.txt', data: new Uint8Array(8) };
      })()
    );
    await expect(
      readAll(evil, { maxEntries: 10, maxEntryBytes: 1 << 20, maxTotalBytes: 1 << 20 })
    ).rejects.toThrow(ZipFormatError);
  });
});
