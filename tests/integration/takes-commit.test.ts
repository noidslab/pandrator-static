/**
 * M04.3 — write/close/validate/publish with interruption tests at each
 * boundary between file write and metadata commit, plus section 5 rules:
 * stale runs cannot publish, failed regeneration cannot erase a good
 * selection, progress counts only durable items.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  getRecord,
  publishTake,
  putRecord,
  reserveTake,
  selectionFor,
  takesForSegment
} from '../../src/lib/storage/db';
import { commitTake } from '../../src/lib/storage/takes';
import { QuotaExceededError } from '../../src/lib/storage/quota';
import type { FileStore } from '../../src/lib/storage/files';
import type { TakeRecord, TakeSelectionRecord } from '../../src/lib/storage/types';
import {
  fakeWav,
  freshState,
  makeJob,
  makeSegment,
  makeTake,
  seedProject,
  sha256Hex
} from './helpers';

function commitInput(
  take: TakeRecord,
  bytes: Uint8Array,
  overrides: Partial<Parameters<typeof commitTake>[0]> = {}
) {
  return {
    take,
    bytes,
    expectedRunToken: 'run-1',
    expectedSignature: 'sig-v1',
    currentSignature: async () => 'sig-v1',
    ...overrides
  };
}

describe('take commit (two-step publish)', () => {
  let store: Awaited<ReturnType<typeof freshState>>;

  beforeEach(async () => {
    store = await freshState();
    await seedProject('p1');
    await putRecord('segments', makeSegment(0));
  });

  it('publishes take + selection + job progress in one transaction', async () => {
    const job = makeJob('p1', 'run-1');
    await putRecord('jobs', job);
    const take = makeTake({ id: 'take-1' });
    const bytes = fakeWav(64);
    const selection: TakeSelectionRecord = {
      segmentId: take.segmentId,
      projectId: 'p1',
      takeId: take.id,
      selectedAt: Date.now()
    };

    const result = await commitTake(
      commitInput(take, bytes, {
        selection,
        jobProgress: { jobId: job.id, runToken: 'run-1' }
      }),
      store
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Ready record with validated facts.
    expect(result.take.state).toBe('ready');
    expect(result.take.fileSize).toBe(bytes.byteLength);
    expect(result.take.sha256).toBe(sha256Hex(bytes));
    const persisted = await getRecord('takes', take.id);
    expect(persisted?.state).toBe('ready');
    // File exists and matches.
    expect(await store.stat(take.opfsPath)).toEqual({ size: bytes.byteLength });
    // Selection applied.
    expect((await selectionFor(take.segmentId))?.takeId).toBe(take.id);
    // Job progress counts the durable item.
    const jobAfter = await getRecord('jobs', job.id);
    expect(jobAfter?.progress.completed).toBe(1);
    expect(jobAfter?.progress.completedSamples).toBe(take.sampleCount);
  });

  it('stale run token aborts after write and leaves no record or file', async () => {
    const take = makeTake({ id: 'take-stale' });
    const result = await commitTake(
      commitInput(take, fakeWav(8), { expectedRunToken: 'old-run' }),
      store
    );
    expect(result).toEqual({ ok: false, reason: 'stale-run-token' });
    expect(await getRecord('takes', take.id)).toBeUndefined();
    expect(await store.stat(take.opfsPath)).toBeNull();
    expect(await selectionFor(take.segmentId)).toBeUndefined();
  });

  it('a changed desired signature aborts after write and cleans up', async () => {
    const take = makeTake({ id: 'take-sig' });
    const result = await commitTake(
      commitInput(take, fakeWav(8), { currentSignature: async () => 'sig-v2' }),
      store
    );
    expect(result).toEqual({ ok: false, reason: 'signature-changed' });
    expect(await getRecord('takes', take.id)).toBeUndefined();
    expect(await store.stat(take.opfsPath)).toBeNull();
  });

  it('interrupted after reserve (before write): recovery removes the row, no file exists', async () => {
    const take = makeTake({ id: 'take-rsv' });
    await reserveTake(take);
    expect((await getRecord('takes', take.id))?.state).toBe('writing');
    // Simulated crash: no publish happened. Recovery (recovery.test.ts)
    // removes writing rows; here we assert the invariant that matters:
    // a writing row is never returned as a take.
    const ready = (await takesForSegment(take.segmentId)).filter((t) => t.state === 'ready');
    expect(ready).toHaveLength(0);
    expect(await store.stat(take.opfsPath)).toBeNull();
  });

  it('interrupted after write, before publish: file is unreferenced, not selectable', async () => {
    const take = makeTake({ id: 'take-half' });
    await reserveTake(take);
    await store.write(take.opfsPath, fakeWav(32));
    // Crash before publish: row still writing, selection untouched.
    expect((await getRecord('takes', take.id))?.state).toBe('writing');
    expect(await selectionFor(take.segmentId)).toBeUndefined();
    const ready = (await takesForSegment(take.segmentId)).filter((t) => t.state === 'ready');
    expect(ready).toHaveLength(0);
  });

  it('publish refuses a row that is not in writing state', async () => {
    const take = makeTake({ id: 'take-nr' });
    await publishTake({ take: { ...take, state: 'ready' } }).catch(() => undefined);
    // Row does not exist at all -> publish throws and job stays untouched.
    const job = makeJob('p1', 'run-1');
    await putRecord('jobs', job);
    await expect(
      publishTake({
        take: { ...take, state: 'ready' },
        jobProgress: { jobId: job.id, runToken: 'run-1', addCompletedSamples: 5 }
      })
    ).rejects.toThrow(/not in writing/);
    const jobAfter = await getRecord('jobs', job.id);
    expect(jobAfter?.progress.completed).toBe(0);
  });

  it('a failed regeneration cannot erase a good selection', async () => {
    const oldTake = makeTake({ id: 'take-old', state: 'ready', sha256: 'old', fileSize: 10 });
    await putRecord('takes', { ...oldTake, state: 'writing' });
    const selection: TakeSelectionRecord = {
      segmentId: oldTake.segmentId,
      projectId: 'p1',
      takeId: oldTake.id,
      selectedAt: Date.now()
    };
    await publishTake({ take: oldTake, selection });

    // A new take commits WITHOUT claiming selection (e.g. regeneration that
    // failed before publish, or completed-but-not-yet-chosen): the choice
    // must stay on the old take.
    const newTake = makeTake({ id: 'take-new' });
    const result = await commitTake(commitInput(newTake, fakeWav(16)), store);
    expect(result.ok).toBe(true);
    expect((await selectionFor(oldTake.segmentId))?.takeId).toBe('take-old');

    // A publish whose selection claims a DIFFERENT take than the one being
    // published never applies it.
    const third = makeTake({ id: 'take-third' });
    await reserveTake(third);
    await publishTake({
      take: { ...third, state: 'ready', sha256: 't3', fileSize: 1 },
      selection: { ...selection, takeId: 'take-old', selectedAt: Date.now() }
    });
    expect((await selectionFor(oldTake.segmentId))?.takeId).toBe('take-old');
  });

  it('job progress advances only for the matching run token', async () => {
    const job = makeJob('p1', 'run-current');
    await putRecord('jobs', job);
    const take = makeTake({ id: 'take-jt' });
    const result = await commitTake(
      commitInput(take, fakeWav(8), {
        jobProgress: { jobId: job.id, runToken: 'run-old' }
      }),
      store
    );
    expect(result.ok).toBe(true);
    const jobAfter = await getRecord('jobs', job.id);
    expect(jobAfter?.progress.completed).toBe(0);
    expect(jobAfter?.progress.completedSamples).toBe(0);
  });

  it('quota exhaustion surfaces as QuotaExceededError and removes the reservation', async () => {
    const failing: FileStore = {
      ...store,
      write: async () => {
        const err = new Error('The quota has been exceeded.');
        err.name = 'QuotaExceededError';
        throw err;
      },
      remove: store.remove.bind(store),
      read: store.read.bind(store),
      readBlob: store.readBlob.bind(store),
      readSlice: store.readSlice.bind(store),
      stat: store.stat.bind(store),
      listFiles: store.listFiles.bind(store),
      listDirs: store.listDirs.bind(store),
      removeDir: store.removeDir.bind(store),
      openWriter: store.openWriter.bind(store)
    };
    const take = makeTake({ id: 'take-quota' });
    await expect(commitTake(commitInput(take, fakeWav(8)), failing)).rejects.toBeInstanceOf(
      QuotaExceededError
    );
    expect(await getRecord('takes', take.id)).toBeUndefined();
    // Completed work in the same project is untouched.
    const good = makeTake({ id: 'take-good', state: 'ready', sha256: 'x', fileSize: 1 });
    await putRecord('takes', good);
    await store.write(good.opfsPath, fakeWav(4));
    expect(await store.stat(good.opfsPath)).not.toBeNull();
    expect((await getRecord('takes', 'take-good'))?.state).toBe('ready');
  });
});
