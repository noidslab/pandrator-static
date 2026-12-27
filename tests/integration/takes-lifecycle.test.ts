/**
 * Take retention + selection lifecycle (M07). Real storage paths; only the
 * synthesis boundary is injected.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { runGeneration, type SynthesizeFn } from '../../src/lib/jobs/engine';
import { buildManifest, segmentSignature, type ModelIdentity } from '../../src/lib/jobs/manifest';
import { allRecords, kvSet, putRecord, selectionFor } from '../../src/lib/storage/db';
import { getFileStore } from '../../src/lib/storage/files';
import { acknowledgeTakeMismatch, isTakeStale, selectTake } from '../../src/lib/storage/selections';
import type { SegmentRecord, SegmentSettings, TakeRecord } from '../../src/lib/storage/types';
import { freshState, makeProject, makeSegment, makeSource } from './helpers';

const model: ModelIdentity = { modelId: 'test-model', modelRevision: 'rev-42' };
const settings: SegmentSettings = { voice: 'af_heart', speed: 1, quality: 'wasm-q8' };

function synthOk(): ReturnType<SynthesizeFn> {
  const pcm = new Float32Array(96).map((_, i) => Math.cos(i / 8) * 0.3);
  return Promise.resolve({
    kind: 'result',
    result: {
      pcm,
      sampleRate: 24000,
      backend: 'wasm',
      voice: 'af_heart',
      engineLoadMs: 1,
      synthesisMs: 2,
      maxAbsSample: 0.3
    }
  });
}

async function seedOneSegment(): Promise<SegmentRecord> {
  await putRecord('projects', makeProject('p1'));
  await putRecord('sources', makeSource('p1'));
  const segment = makeSegment(0, 'p1');
  await putRecord('segments', segment);
  return segment;
}

async function readyTakes(segmentId: string): Promise<TakeRecord[]> {
  return (await allRecords('takes')).filter(
    (take) => take.segmentId === segmentId && take.state === 'ready'
  );
}

describe('take retention and selection (M07)', () => {
  beforeEach(async () => {
    await freshState();
  });

  it('forced regeneration keeps the old take and selects the new one', async () => {
    const segment = await seedOneSegment();
    const first = await buildManifest('p1', settings);
    await runGeneration({ manifest: first!, model, synthesize: synthOk });
    const takesAfterFirst = await readyTakes(segment.id);
    expect(takesAfterFirst).toHaveLength(1);
    expect((await selectionFor(segment.id))?.takeId).toBe(takesAfterFirst[0].id);

    let takeCounter = 0;
    const second = await buildManifest('p1', settings);
    const outcome = await runGeneration({
      manifest: second!,
      model,
      force: true,
      selectPublished: true,
      synthesize: synthOk,
      makeTakeId: () => `take-b-${++takeCounter}`
    });

    expect(outcome).toMatchObject({ ok: true, failed: 0 });
    const takes = await readyTakes(segment.id);
    expect(takes).toHaveLength(2); // retention: nothing deleted
    expect(takes.map((take) => take.id).sort()).toEqual([takesAfterFirst[0].id, 'take-b-1'].sort());
    // Selection moved to the freshly published take.
    expect((await selectionFor(segment.id))?.takeId).toBe('take-b-1');
    // Old take's file still readable.
    expect((await getFileStore().stat(takesAfterFirst[0].opfsPath))?.size).toBeGreaterThan(44);
  });

  it('a FAILED forced regeneration never touches the existing selection', async () => {
    const segment = await seedOneSegment();
    const first = await buildManifest('p1', settings);
    await runGeneration({ manifest: first!, model, synthesize: synthOk });
    const original = (await selectionFor(segment.id))?.takeId;

    const second = await buildManifest('p1', settings);
    const outcome = await runGeneration({
      manifest: second!,
      model,
      force: true,
      selectPublished: true,
      synthesize: () =>
        Promise.resolve({ kind: 'error', errorType: 'RuntimeError', error: 'model exploded' })
    });

    expect(outcome).toMatchObject({ ok: true, failed: 1 });
    expect(await readyTakes(segment.id)).toHaveLength(1);
    expect((await selectionFor(segment.id))?.takeId).toBe(original);
  });

  it('switching selections clears acknowledgement; staleness is signature-based', async () => {
    const segment = await seedOneSegment();
    const manifest = await buildManifest('p1', settings);
    await runGeneration({ manifest: manifest!, model, synthesize: synthOk });
    const [only] = await readyTakes(segment.id);

    // Matching take: not stale.
    const desired = segmentSignature(segment, settings, model);
    expect(isTakeStale(only, desired)).toBe(false);

    // Segment text changes -> desired signature changes -> take is stale.
    const edited: SegmentRecord = {
      ...segment,
      speechText: 'A different sentence entirely.',
      textRevision: segment.textRevision + 1
    };
    await putRecord('segments', edited);
    const newDesired = segmentSignature(edited, settings, model);
    expect(isTakeStale(only, newDesired)).toBe(true);

    // Acknowledge (M07.5), then switching takes clears the acknowledgement.
    await acknowledgeTakeMismatch(segment.id);
    expect((await selectionFor(segment.id))?.mismatchAcknowledged).toBe(true);

    await selectTake({ projectId: 'p1', segmentId: segment.id, takeId: only.id });
    const afterSwitch = await selectionFor(segment.id);
    expect(afterSwitch?.takeId).toBe(only.id);
    expect(afterSwitch?.mismatchAcknowledged).toBeUndefined();
  });

  it('batch regeneration after a settings change adds takes without deleting the old ones', async () => {
    const segment = await seedOneSegment();
    const first = await buildManifest('p1', settings);
    await runGeneration({ manifest: first!, model, synthesize: synthOk });
    const originalSelection = (await selectionFor(segment.id))?.takeId;
    expect(originalSelection).toBeDefined();

    // User switches voice for the whole book (new desired signature).
    const newSettings: SegmentSettings = { ...settings, voice: 'am_michael' };
    await kvSet('settings:generation:p1', newSettings);
    const second = await buildManifest('p1', newSettings);
    let counter = 0;
    const outcome = await runGeneration({
      manifest: second!,
      model,
      synthesize: (request) =>
        synthOk().then((result) => {
          if (result.kind === 'result') result.result.voice = request.settings.voice;
          return result;
        }),
      makeTakeId: () => `take-voice-${++counter}`
    });

    expect(outcome).toMatchObject({ ok: true, completed: 1, failed: 0 });
    const takes = await readyTakes(segment.id);
    expect(takes).toHaveLength(2);
    // Batch runs never hijack an existing selection — the user picks.
    expect((await selectionFor(segment.id))?.takeId).toBe(originalSelection);
    const newTake = takes.find((take) => take.id === 'take-voice-1');
    expect(newTake?.voice).toBe('am_michael');
    const oldTake = takes.find((take) => take.id === originalSelection);
    expect(oldTake?.voice).toBe('af_heart');
    expect(newTake?.requestSignature).not.toBe(oldTake?.requestSignature);
  });
});
