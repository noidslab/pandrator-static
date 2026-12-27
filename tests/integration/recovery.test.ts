/**
 * M04.4 / M04.7 — startup reconciliation and explicit project deletion.
 * Never deletes valid previous takes; never treats another tab's active job
 * as crashed (lock-aware).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { getRecord, putRecord, reserveTake } from '../../src/lib/storage/db';
import { deleteProjectData, reconcileOnStartup } from '../../src/lib/storage/recovery';
import { fakeWav, freshState, makeJob, makeSegment, makeTake, seedProject } from './helpers';

describe('reconcileOnStartup', () => {
  let store: Awaited<ReturnType<typeof freshState>>;

  beforeEach(async () => {
    store = await freshState();
    await seedProject('p1');
  });

  it('removes writing rows and their files, keeps ready takes', async () => {
    const stuck = makeTake({ id: 'take-stuck' });
    await reserveTake(stuck);
    await store.write(stuck.opfsPath, fakeWav(16));

    const good = makeTake({ id: 'take-good', state: 'ready', sha256: 'g', fileSize: 8 });
    await putRecord('takes', good);
    await store.write(good.opfsPath, fakeWav(8));

    const report = await reconcileOnStartup({ store, lockHeld: async () => false });

    expect(report.removedWritingTakes).toEqual(['take-stuck']);
    expect(await getRecord('takes', 'take-stuck')).toBeUndefined();
    expect(await store.stat(stuck.opfsPath)).toBeNull();
    expect((await getRecord('takes', 'take-good'))?.state).toBe('ready');
    expect(await store.stat(good.opfsPath)).not.toBeNull();
  });

  it('sweeps orphan take files with no ready record', async () => {
    await store.write('projects/p1/takes/take-ghost.wav', fakeWav(4));
    const report = await reconcileOnStartup({ store, lockHeld: async () => false });
    expect(report.removedOrphanFiles).toEqual(['projects/p1/takes/take-ghost.wav']);
    expect(await store.stat('projects/p1/takes/take-ghost.wav')).toBeNull();
  });

  it('marks running jobs interrupted only when no lock is held', async () => {
    const job = makeJob('p1', 'run-1');
    await putRecord('jobs', job);
    const report = await reconcileOnStartup({ store, lockHeld: async () => false });
    expect(report.interruptedJobs).toEqual([job.id]);
    expect((await getRecord('jobs', job.id))?.state).toBe('interrupted');
  });

  it("another tab's active job is not marked crashed", async () => {
    const job = makeJob('p1', 'run-1');
    await putRecord('jobs', job);
    const stuck = makeTake({ id: 'take-live' });
    await reserveTake(stuck);
    await store.write(stuck.opfsPath, fakeWav(16));

    const report = await reconcileOnStartup({
      store,
      // A neighbour holds the generation lock.
      lockHeld: async (name) => name === 'pandrator:generate'
    });

    expect(report.skippedForActiveTab).toBe(true);
    expect(report.removedWritingTakes).toEqual([]);
    expect(report.interruptedJobs).toEqual([]);
    expect((await getRecord('jobs', job.id))?.state).toBe('running');
    expect((await getRecord('takes', 'take-live'))?.state).toBe('writing');
    expect(await store.stat(stuck.opfsPath)).not.toBeNull();
    // Orphan sweep also paused — the neighbour may be mid-write.
    await store.write('projects/p1/takes/take-unreferenced.wav', fakeWav(4));
    await reconcileOnStartup({ store, lockHeld: async (name) => name === 'pandrator:generate' });
    expect(await store.stat('projects/p1/takes/take-unreferenced.wav')).not.toBeNull();
  });

  it('removes unfinished export reservations', async () => {
    const record = {
      id: 'exp-1',
      projectId: 'p1',
      manifestHash: 'm',
      encoding: 'mp3' as const,
      scope: 'book' as const,
      expectedDurationSamples: 100,
      opfsPath: 'projects/p1/exports/exp-1.mp3',
      state: 'writing' as const,
      createdAt: Date.now()
    };
    await putRecord('exports', record);
    await store.write(record.opfsPath, new Uint8Array([1, 2, 3]));
    const report = await reconcileOnStartup({ store, lockHeld: async () => false });
    expect(report.removedWritingExports).toEqual(['exp-1']);
    expect(await store.stat(record.opfsPath)).toBeNull();
  });
});

describe('deleteProjectData (M04.7)', () => {
  let store: Awaited<ReturnType<typeof freshState>>;

  beforeEach(async () => {
    store = await freshState();
    await seedProject('p1');
    await seedProject('p2');
    await putRecord('segments', makeSegment(0, 'p1'));
    await putRecord('segments', makeSegment(0, 'p2'));
    const takeA = makeTake({
      id: 'take-p1',
      projectId: 'p1',
      state: 'ready',
      sha256: 'a',
      fileSize: 8
    });
    const takeB = makeTake({
      id: 'take-p2',
      projectId: 'p2',
      state: 'ready',
      sha256: 'b',
      fileSize: 8
    });
    await putRecord('takes', takeA);
    await putRecord('takes', takeB);
    await store.write(takeA.opfsPath, fakeWav(8));
    await store.write(takeB.opfsPath, fakeWav(8));
    await store.write('models/kokoro/model.onnx', new Uint8Array([9, 9]));
  });

  it('removes only the selected project records and files', async () => {
    await deleteProjectData('p1', { store });

    expect(await getRecord('projects', 'p1')).toBeUndefined();
    expect(await getRecord('projects', 'p2')).toBeDefined();
    expect(await getRecord('takes', 'take-p1')).toBeUndefined();
    expect(await getRecord('takes', 'take-p2')).toBeDefined();
    expect(await getRecord('segments', 'seg-p1-0')).toBeUndefined();
    expect(await getRecord('segments', 'seg-p2-0')).toBeDefined();
    expect(await store.stat('projects/p1/takes/take-p1.wav')).toBeNull();
    expect(await store.stat('projects/p2/takes/take-p2.wav')).not.toBeNull();
    // Shared model assets untouched.
    expect(await store.stat('models/kokoro/model.onnx')).not.toBeNull();
  });
});
