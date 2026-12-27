import {
  setChapterNarration,
  startChapterAtSegment,
  mergeChapterIntoPrevious
} from '../../src/lib/text/review';
import { captureExport } from '../../src/lib/audio/export';
import { buildSubtitles } from '../../src/lib/text/subtitles';
/**
 * Resumable generation engine tests (M06). Real storage paths only
 * (fake-indexeddb + MemoryFileStore); only the synthesis boundary is
 * injected with a deterministic fake — the platform worker is exercised
 * separately in tests/unit/tts-client.test.ts and the e2e TTS slice.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  allRecords,
  getRecord,
  getRunToken,
  putRecord,
  selectionFor,
  setRunToken,
  takesForSegment
} from '../../src/lib/storage/db';
import { getFileStore } from '../../src/lib/storage/files';
import { GENERATION_LOCK, withExclusiveLock } from '../../src/lib/storage/locks';
import type { SegmentRecord, SegmentSettings } from '../../src/lib/storage/types';
import { runGeneration, type GenerationEvent, type SynthesizeFn } from '../../src/lib/jobs/engine';
import { buildManifest, segmentSignature, type ModelIdentity } from '../../src/lib/jobs/manifest';
import { freshState, makeProject, makeSegment, makeSource } from './helpers';

const model: ModelIdentity = { modelId: 'test-model', modelRevision: 'rev-42' };
const settings: SegmentSettings = { voice: 'af_heart', speed: 1, quality: 'wasm-q8' };

function synthOk(): ReturnType<SynthesizeFn> {
  const pcm = new Float32Array(120).map((_, i) => Math.sin(i / 10) * 0.4);
  return Promise.resolve({
    kind: 'result',
    result: {
      pcm,
      sampleRate: 24000,
      backend: 'wasm',
      voice: 'af_heart',
      engineLoadMs: 1,
      synthesisMs: 2,
      inputTokens: 10,
      maxAbsSample: 0.4
    }
  });
}

async function seedSegments(count: number): Promise<SegmentRecord[]> {
  const project = makeProject('p1');
  await putRecord('projects', project);
  await putRecord('sources', makeSource('p1'));
  const segments: SegmentRecord[] = [];
  for (let i = 0; i < count; i += 1) {
    const segment = makeSegment(i, 'p1');
    await putRecord('segments', segment);
    segments.push(segment);
  }
  return segments;
}

async function readyTakes(projectId: string) {
  return (await allRecords('takes')).filter(
    (take) => take.projectId === projectId && take.state === 'ready'
  );
}

describe('generation engine (M06)', () => {
  beforeEach(async () => {
    await freshState();
  });

  it('skips reference chapters in generation, audio and subtitles, with a reversible override', async () => {
    const segments = await seedSegments(2);
    await putRecord('chapters', {
      id: 'ch-p1-0',
      projectId: 'p1',
      revisionId: 'rev-p1',
      ordinal: 0,
      title: 'Copyright'
    });
    await putRecord('chapters', {
      id: 'story',
      projectId: 'p1',
      revisionId: 'rev-p1',
      ordinal: 1,
      title: 'Chapter One'
    });
    await putRecord('segments', { ...segments[1], chapterId: 'story' });
    const manifest = await buildManifest('p1', settings);
    expect(manifest?.segmentIds).toEqual([segments[1].id]);
    const synthesize = vi.fn(synthOk);
    expect(
      await runGeneration({ manifest: manifest!, model, synthesize, selectPublished: true })
    ).toMatchObject({ ok: true, completed: 1 });
    expect(synthesize).toHaveBeenCalledTimes(1);
    const captured = await captureExport('p1', { format: 'wav' });
    expect(captured.issues).toEqual([]);
    expect(captured.manifest?.plan.takes).toHaveLength(1);
    expect((await buildSubtitles('p1')).export?.cueCount).toBe(1);
    await setChapterNarration('p1', 'ch-p1-0', true);
    expect((await buildManifest('p1', settings))?.segmentIds).toHaveLength(2);
    expect((await captureExport('p1', { format: 'wav' })).manifest).toBeNull();
    expect(await getRecord('segments', segments[0].id)).toEqual(segments[0]);
    await setChapterNarration('p1', 'ch-p1-0', false);
    await expect(mergeChapterIntoPrevious('p1', 'story')).rejects.toThrow('same Narrate');
    const split = await startChapterAtSegment('p1', segments[0].id);
    expect(split.narration).toBe('exclude');
    expect((await buildManifest('p1', settings))?.segmentIds).toEqual([segments[1].id]);
  });

  it('records what the listener needs first, and follows when they jump', async () => {
    await seedSegments(6);
    const manifest = (await buildManifest('p1', settings))!;
    let place: string | null = 'seg-p1-2';
    const spoken: string[] = [];
    await runGeneration({
      manifest,
      model,
      readFrom: () => place,
      synthesize: async (request) => {
        spoken.push(request.segmentId);
        if (request.segmentId === 'seg-p1-2') place = 'seg-p1-5';
        return synthOk();
      }
    });
    expect(spoken.map((id) => Number(id.at(-1)))).toEqual([2, 5, 0, 1, 3, 4]);
  });

  it('speaks a saved passage again on request, during a run or on its own', async () => {
    await seedSegments(3);
    const manifest = (await buildManifest('p1', settings))!;
    const spoken: string[] = [];
    const again: string[] = [];
    const run = (only?: string[]) =>
      runGeneration({
        manifest: only ? { ...manifest, segmentIds: only } : manifest,
        model,
        selectPublished: true,
        again,
        synthesize: async (request) => {
          spoken.push(request.segmentId);
          if (spoken.length === 2) again.push('seg-p1-0');
          return synthOk();
        }
      });
    expect(await run()).toMatchObject({ ok: true, completed: 3, failed: 0 });
    expect(spoken).toEqual(['seg-p1-0', 'seg-p1-1', 'seg-p1-0', 'seg-p1-2']);
    const second = (await selectionFor('seg-p1-0'))!.takeId;
    again.push('seg-p1-0');
    await run(['seg-p1-0']);
    expect(await takesForSegment('seg-p1-0')).toHaveLength(3);
    expect((await selectionFor('seg-p1-0'))!.takeId).not.toBe(second);
  });

  it('whole-book progress uses bounded database round trips per segment', async () => {
    const count = 40;
    await seedSegments(count);
    const manifest = await buildManifest('p1', settings);
    const transactions = vi.spyOn(IDBDatabase.prototype, 'transaction');
    try {
      const outcome = await runGeneration({ manifest: manifest!, model, synthesize: synthOk });
      expect(outcome).toMatchObject({ ok: true, completed: count, failed: 0 });
      // Includes real commit, selection and token checks. The former full-book
      // rescan opened > 2*N*N transactions even before those writes.
      expect(transactions.mock.calls.length).toBeLessThan(count * 30);
      expect((await getRecord('jobs', 'job-p1'))?.progress.completedSamples).toBe(count * 120);
    } finally {
      transactions.mockRestore();
    }
  });

  it('gives Phonon one worker and adds up its GPU time', async () => {
    await seedSegments(4);
    const phonon: SegmentSettings = { voice: 'ph_hugh', speed: 1, quality: 'webgpu-fp32' };
    let speaking = 0;
    let most = 0;
    const events: GenerationEvent[] = [];
    await runGeneration({
      manifest: (await buildManifest('p1', phonon))!,
      model,
      gpuWorkers: 3,
      onEvent: (event) => events.push(event),
      synthesize: async () => {
        most = Math.max(most, ++speaking);
        const outcome = await synthOk();
        speaking -= 1;
        if (outcome.kind === 'result') outcome.result.gpuMs = 1.5;
        return outcome;
      }
    });
    expect(most).toBe(1);
    expect(events.filter((e) => e.type === 'progress').at(-1)!.progress.throughput).toMatchObject({
      gpuMs: 6,
      workers: 1,
      passages: 4
    });
  });

  it('throughput counts new saved audio, not takes reused on resume', async () => {
    await seedSegments(1);
    const first = (await buildManifest('p1', settings))!;
    await runGeneration({ manifest: first, model, synthesize: synthOk });
    await putRecord('segments', makeSegment(1, 'p1'));
    const manifest = (await buildManifest('p1', settings))!;
    const events: GenerationEvent[] = [];
    await runGeneration({ manifest, model, synthesize: synthOk, onEvent: (e) => events.push(e) });
    const progress = events.filter((e) => e.type === 'progress').at(-1)!.progress;
    expect(progress.completed).toBe(2);
    expect(progress.throughput).toMatchObject({
      audioSeconds: 120 / 24000,
      synthesisMs: 2,
      engineLoadMs: 1
    });
    expect(progress.throughput!.savingMs).toBeGreaterThanOrEqual(0);
    expect(progress.throughput!.inputTokens).toBe(10);
    expect(progress.throughput!.tokensPerSecond).toBe(
      progress.elapsedMs > 0 ? (10 * 1000) / progress.elapsedMs : null
    );
    expect(progress.throughput!.lastPassageTokensPerSecond).toBe(5000);
    events.length = 0;
    await runGeneration({ manifest, model, synthesize: synthOk, onEvent: (e) => events.push(e) });
    expect(events.filter((e) => e.type === 'progress').at(-1)!.progress.throughput).toMatchObject({
      audioSeconds: 0,
      synthesisMs: 0,
      engineLoadMs: 0,
      realtimeFactor: null,
      inputTokens: 0,
      tokensPerSecond: null,
      lastPassageTokensPerSecond: null
    });
  });

  it('generation selects regenerated speech and reuses the right take when settings return', async () => {
    await seedSegments(1);
    const first = await buildManifest('p1', settings);
    await runGeneration({ manifest: first!, model, synthesize: synthOk, selectPublished: true });
    const original = await selectionFor('seg-p1-0');
    const faster = await buildManifest('p1', { ...settings, speed: 1.5 });
    await runGeneration({ manifest: faster!, model, synthesize: synthOk, selectPublished: true });
    expect((await selectionFor('seg-p1-0'))?.takeId).not.toBe(original?.takeId);
    const synthesize = vi.fn(synthOk);
    await runGeneration({ manifest: first!, model, synthesize, selectPublished: true });
    expect(synthesize).not.toHaveBeenCalled();
    expect((await selectionFor('seg-p1-0'))?.takeId).toBe(original?.takeId);
    expect(await readyTakes('p1')).toHaveLength(2);
  });

  it('bounds parallel GPU work to two passages and publishes out-of-order results safely', async () => {
    await seedSegments(4);
    const manifest = (await buildManifest('p1', { ...settings, quality: 'webgpu-fp32' }))!;
    const waiting = new Map<string, () => void>();
    let active = 0;
    let maximum = 0;
    const events: GenerationEvent[] = [];
    const run = runGeneration({
      manifest,
      model,
      gpuWorkers: 2,
      onEvent: (e) => events.push(e),
      synthesize: async (request) => {
        active++;
        maximum = Math.max(maximum, active);
        await new Promise<void>((resolve) => waiting.set(request.segmentId, resolve));
        active--;
        return synthOk();
      }
    });
    await vi.waitFor(() => expect(waiting.size).toBe(2));
    waiting.get('seg-p1-1')!();
    await vi.waitFor(() => expect(waiting.size).toBe(3));
    expect((await readyTakes('p1')).map((t) => t.segmentId)).toEqual(['seg-p1-1']);
    waiting.get('seg-p1-2')!();
    await vi.waitFor(() => expect(waiting.size).toBe(4));
    waiting.get('seg-p1-3')!();
    waiting.get('seg-p1-0')!();
    expect(await run).toMatchObject({ ok: true, completed: 4, failed: 0 });
    expect(maximum).toBe(2);
    const counts = events.filter((e) => e.type === 'progress').map((e) => e.progress.completed);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    expect((await getRecord('jobs', 'job-p1'))?.progress.completed).toBe(4);
    const progress = events.filter((e) => e.type === 'progress').at(-1)!.progress;
    expect(progress.throughput!.inputTokens).toBe(40);
    expect(progress.throughput!.tokensPerSecond).toBe((40 * 1000) / progress.elapsedMs);
    const synthesize = vi.fn(synthOk);
    expect(await runGeneration({ manifest, model, gpuWorkers: 2, synthesize })).toMatchObject({
      skipped: 4
    });
    expect(synthesize).not.toHaveBeenCalled();
  });

  it.each([3, 4] as const)(
    'bounds %i workers and preserves saved audio on pause',
    async (gpuWorkers) => {
      await seedSegments(gpuWorkers + 2);
      const manifest = (await buildManifest('p1', { ...settings, quality: 'webgpu-fp32' }))!;
      const controller = new AbortController();
      const waiting = new Map<string, () => void>();
      const run = runGeneration({
        manifest,
        model,
        gpuWorkers,
        signal: controller.signal,
        abortState: 'paused',
        synthesize: async (request) => {
          await new Promise<void>((resolve) => waiting.set(request.segmentId, resolve));
          return synthOk();
        }
      });
      await vi.waitFor(() => expect(waiting.size).toBe(gpuWorkers));
      waiting.get(`seg-p1-${gpuWorkers - 1}`)!();
      await vi.waitFor(() => expect(waiting.size).toBe(gpuWorkers + 1));
      expect(await readyTakes('p1')).toHaveLength(1);
      controller.abort();
      for (const resolve of waiting.values()) resolve();
      expect(await run).toMatchObject({ ok: true, completed: 1, canceled: true });
      expect(waiting.size).toBe(gpuWorkers + 1);
      expect(await readyTakes('p1')).toHaveLength(1);
    }
  );

  it('pausing parallel work keeps published audio and discards both in-flight results', async () => {
    await seedSegments(4);
    const manifest = (await buildManifest('p1', { ...settings, quality: 'webgpu-fp32' }))!;
    const controller = new AbortController();
    const waiting = new Map<string, () => void>();
    const run = runGeneration({
      manifest,
      model,
      gpuWorkers: 2,
      signal: controller.signal,
      abortState: 'paused',
      synthesize: async (request) => {
        await new Promise<void>((resolve) => waiting.set(request.segmentId, resolve));
        return synthOk();
      }
    });
    await vi.waitFor(() => expect(waiting.size).toBe(2));
    waiting.get('seg-p1-1')!();
    await vi.waitFor(() => expect(waiting.size).toBe(3));
    controller.abort();
    waiting.get('seg-p1-0')!();
    waiting.get('seg-p1-2')!();
    expect(await run).toMatchObject({ ok: true, completed: 1, canceled: true });
    expect(waiting.size).toBe(3);
    expect((await readyTakes('p1')).map((t) => t.segmentId)).toEqual(['seg-p1-1']);
    expect((await getRecord('jobs', 'job-p1'))?.state).toBe('paused');
  });

  it('holds the generation lock until both lanes settle after an unexpected error', async () => {
    await seedSegments(3);
    const manifest = (await buildManifest('p1', { ...settings, quality: 'webgpu-fp32' }))!;
    let release!: () => void;
    let fail!: () => void;
    const run = runGeneration({
      manifest,
      model,
      gpuWorkers: 2,
      synthesize: async (request) => {
        if (request.segmentId === 'seg-p1-0') {
          await new Promise<void>((resolve) => {
            fail = resolve;
          });
          throw new Error('unexpected failure');
        }
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return synthOk();
      }
    });
    await vi.waitFor(() => {
      expect(fail).toBeTypeOf('function');
      expect(release).toBeTypeOf('function');
    });
    fail();
    expect(await runGeneration({ manifest, model, synthesize: synthOk })).toEqual({
      ok: false,
      reason: 'already-running'
    });
    release();
    expect(await run).toMatchObject({ ok: false, reason: 'error' });
    expect(await readyTakes('p1')).toHaveLength(0);
  });

  it('speaks the next passage while the previous one is being saved', async () => {
    await seedSegments(3);
    const manifest = (await buildManifest('p1', settings))!;
    const store = getFileStore();
    const write = store.write.bind(store);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let writing = 0;
    let mostWriting = 0;
    vi.spyOn(store, 'write').mockImplementation(async (path, bytes) => {
      mostWriting = Math.max(mostWriting, ++writing);
      await held;
      writing--;
      return write(path, bytes);
    });
    const synthesize = vi.fn(synthOk);
    const run = runGeneration({ manifest, model, synthesize, store });
    // The first save is blocked, yet the second passage is spoken. The third
    // waits, so at most two finished passages are ever held in memory.
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(synthesize).toHaveBeenCalledTimes(2);
    expect(await readyTakes('p1')).toHaveLength(0);
    release();
    expect(await run).toMatchObject({ ok: true, completed: 3, failed: 0 });
    expect(mostWriting).toBe(1);
    vi.restoreAllMocks();
  });

  it('stops the run when a background save fails', async () => {
    await seedSegments(5);
    const manifest = (await buildManifest('p1', settings))!;
    const store = getFileStore();
    vi.spyOn(store, 'write').mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
    const synthesize = vi.fn(synthOk);
    expect(await runGeneration({ manifest, model, synthesize, store })).toMatchObject({
      ok: false,
      reason: 'error'
    });
    expect(synthesize.mock.calls.length).toBeLessThanOrEqual(2);
    expect((await getRecord('jobs', 'job-p1'))?.state).toBe('failed');
    vi.restoreAllMocks();
  });

  it('regenerates a finished passage that is edited while the run continues', async () => {
    const segments = await seedSegments(3);
    const manifest = (await buildManifest('p1', settings))!;
    await runGeneration({
      manifest: { ...manifest, segmentIds: [segments[0].id] },
      model,
      synthesize: synthOk
    });
    const spoken: string[] = [];
    const outcome = await runGeneration({
      manifest,
      model,
      synthesize: async (request) => {
        spoken.push(request.segmentId);
        if (spoken.length === 1) {
          await putRecord('segments', { ...segments[0], speechText: 'Edited.', textRevision: 2 });
        }
        return synthOk();
      }
    });
    expect(spoken).toEqual([segments[1].id, segments[2].id, segments[0].id]);
    expect(outcome).toMatchObject({ ok: true, completed: 3, failed: 0, skipped: 1 });
  });

  it('keeps saved audio valid unless its spoken form changed', () => {
    const base = { textRevision: 1, pronunciationRevision: 1 };
    const plain = segmentSignature({ ...base, speechText: 'Plain words.' }, settings, model);
    // Recorded before spoken forms existed; must never change.
    expect(plain).toBe('03163e8a181348ff9b179cedf5235d2f5627775c827433a46b0e284aae01c349');
  });

  it('records the actual Q8 precision when a WebGPU FP32 preference falls back to WASM', async () => {
    await seedSegments(1);
    const manifest = await buildManifest('p1', { ...settings, quality: 'webgpu-fp32' });
    const events: GenerationEvent[] = [];
    await runGeneration({
      manifest: manifest!,
      model,
      synthesize: async (request) => {
        expect(request.preferDevice).toBe('webgpu');
        return synthOk();
      },
      onEvent: (event) => events.push(event)
    });
    expect(await readyTakes('p1')).toEqual([
      expect.objectContaining({ backend: 'wasm', precision: 'q8' })
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({
        engine: expect.objectContaining({ backend: 'wasm', precision: 'q8' })
      })
    );
  });

  it('changing speed regenerates audio and records the speed actually requested', async () => {
    await seedSegments(1);
    const first = (await buildManifest('p1', settings))!;
    await runGeneration({ manifest: first, model, synthesize: synthOk });
    const faster = (await buildManifest('p1', { ...settings, speed: 1.5 }))!;
    const result = await runGeneration({
      manifest: faster,
      model,
      synthesize: async (request) => {
        expect(request.settings.speed).toBe(1.5);
        return synthOk();
      }
    });
    expect(result).toMatchObject({ ok: true, skipped: 0, completed: 1 });
    const takes = await readyTakes('p1');
    expect(takes.map((take) => take.speed).sort()).toEqual([1, 1.5]);
    expect(new Set(takes.map((take) => take.requestSignature)).size).toBe(2);
  });

  it('M06.2 publishes takes, auto-selects, and completes the job', async () => {
    await seedSegments(3);
    const manifest = await buildManifest('p1', settings);
    expect(manifest?.segmentIds).toHaveLength(3);
    const events: GenerationEvent[] = [];
    const calls: string[] = [];

    const outcome = await runGeneration({
      manifest: manifest!,
      model,
      synthesize: async (request) => {
        calls.push(request.segmentId);
        return synthOk();
      },
      onEvent: (event) => events.push(event)
    });

    expect(outcome).toMatchObject({
      ok: true,
      completed: 3,
      skipped: 0,
      failed: 0,
      canceled: false
    });
    expect(calls).toHaveLength(3);

    const takes = await readyTakes('p1');
    expect(takes).toHaveLength(3);
    const store = getFileStore();
    for (const take of takes) {
      expect(take.sampleRate).toBe(24000); // never relabeled (M03.7)
      expect(take.fileSize).toBeGreaterThan(44);
      const segment = await getRecord('segments', take.segmentId);
      expect(take.requestSignature).toBe(segmentSignature(segment!, settings, model));
      const selection = await selectionFor(take.segmentId);
      expect(selection?.takeId).toBe(take.id);
      const stat = await store.stat(take.opfsPath);
      expect(stat?.size).toBe(take.fileSize);
    }

    const job = await getRecord('jobs', 'job-p1');
    expect(job?.state).toBe('completed');
    expect(job?.progress.completed).toBe(3);
    expect(job?.progress.total).toBe(3);

    // Progress events count durable items only (M06.9), monotonically.
    const counts = events
      .filter(
        (event): event is Extract<GenerationEvent, { type: 'progress' }> =>
          event.type === 'progress'
      )
      .map((event) => event.progress.completed);
    expect(counts[0]).toBe(0);
    expect(counts[counts.length - 1]).toBe(3);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
  });

  it('M06.6 resume skips takes that are already durable and matching', async () => {
    await seedSegments(2);
    const first = await buildManifest('p1', settings);
    const firstRun = await runGeneration({
      manifest: first!,
      model,
      synthesize: async () => synthOk()
    });
    expect(firstRun.ok).toBe(true);
    const takesBefore = await readyTakes('p1');

    let calls = 0;
    const second = await buildManifest('p1', settings);
    const secondRun = await runGeneration({
      manifest: second!,
      model,
      synthesize: async () => {
        calls += 1;
        return synthOk();
      }
    });
    expect(secondRun).toMatchObject({ ok: true, skipped: 2, failed: 0 });
    expect(calls).toBe(0);
    expect(await readyTakes('p1')).toEqual(takesBefore);
  });

  it('M12.1 per-segment voice: signature, synthesis request, and take agree', async () => {
    const segments = await seedSegments(2);
    const overridden: SegmentRecord = { ...segments[1], voiceOverride: 'bm_daniel' };
    await putRecord('segments', overridden);

    const manifest = await buildManifest('p1', settings);
    expect(manifest?.segmentIds).toHaveLength(2);

    const seenVoices: string[] = [];
    const firstRun = await runGeneration({
      manifest: manifest!,
      model,
      synthesize: async (request) => {
        seenVoices.push(request.settings.voice);
        return synthOk();
      }
    });
    expect(firstRun.ok).toBe(true);
    expect(seenVoices).toEqual(['af_heart', 'bm_daniel']);

    const takes = await readyTakes('p1');
    const globalTake = takes.find((take) => take.segmentId === segments[0].id)!;
    const overrideTake = takes.find((take) => take.segmentId === segments[1].id)!;
    expect(globalTake.voice).toBe('af_heart');
    expect(overrideTake.voice).toBe('bm_daniel');
    expect(overrideTake.requestSignature).toBe(
      segmentSignature(overridden, { ...settings, voice: 'bm_daniel' }, model)
    );

    // Resume honors the same effective signature: nothing re-synthesizes.
    let calls = 0;
    const secondRun = await runGeneration({
      manifest: manifest!,
      model,
      synthesize: async () => {
        calls += 1;
        return synthOk();
      }
    });
    expect(secondRun).toMatchObject({ ok: true, skipped: 2, failed: 0 });
    expect(calls).toBe(0);
  });

  it('M06.4 abort between segments cancels and keeps completed takes', async () => {
    await seedSegments(3);
    const manifest = await buildManifest('p1', settings);
    const controller = new AbortController();
    let calls = 0;

    const outcome = await runGeneration({
      manifest: manifest!,
      model,
      signal: controller.signal,
      abortState: 'paused',
      synthesize: async () => {
        calls += 1;
        if (calls === 2) controller.abort();
        return synthOk();
      }
    });

    expect(outcome).toMatchObject({ ok: true, canceled: true, completed: 1, skipped: 0 });
    expect(calls).toBe(2); // third segment never started
    expect(await readyTakes('p1')).toHaveLength(1);
    const job = await getRecord('jobs', 'job-p1');
    expect(job?.state).toBe('paused');
    // Resuming later regenerates the rest.
    const resume = await buildManifest('p1', settings);
    const resumeRun = await runGeneration({
      manifest: resume!,
      model,
      synthesize: async () => synthOk()
    });
    expect(resumeRun).toMatchObject({ ok: true, skipped: 1, completed: 3 });
  });

  it('M06.7 a failed segment does not abort the book', async () => {
    await seedSegments(3);
    const manifest = await buildManifest('p1', settings);
    const events: GenerationEvent[] = [];

    const outcome = await runGeneration({
      manifest: manifest!,
      model,
      synthesize: async (request) => {
        if (request.segmentId === 'seg-p1-1') {
          return { kind: 'error', errorType: 'RuntimeError', error: 'onnx exploded' };
        }
        return synthOk();
      },
      onEvent: (event) => events.push(event)
    });

    expect(outcome).toMatchObject({ ok: true, failed: 1, completed: 2 });
    expect(await readyTakes('p1')).toHaveLength(2);
    const job = await getRecord('jobs', 'job-p1');
    expect(job?.state).toBe('failed');
    expect(job?.lastError).toContain('seg-p1-1');
    expect(
      events.some((event) => event.type === 'segment-failed' && event.segmentId === 'seg-p1-1')
    ).toBe(true);
    // Selections only exist where audio exists.
    expect(await selectionFor('seg-p1-1')).toBeUndefined();
  });

  it.each([1, 2] as const)(
    'M06.7 text edited during synthesis refuses the publish (%i worker option)',
    async (gpuWorkers) => {
      const [segment] = await seedSegments(1);
      const manifest = await buildManifest('p1', { ...settings, quality: 'webgpu-fp32' });

      const outcome = await runGeneration({
        manifest: manifest!,
        model,
        makeTakeId: () => 'take-fixed-id',
        gpuWorkers,
        synthesize: async () => {
          const fresh = await getRecord('segments', segment.id);
          await putRecord('segments', {
            ...fresh!,
            speechText: 'Edited while the model was talking.',
            textRevision: (fresh!.textRevision ?? 0) + 1
          });
          return synthOk();
        }
      });

      expect(outcome).toMatchObject({ ok: true, failed: 1, completed: 0 });
      expect(await takesForSegment(segment.id)).toHaveLength(0);
      expect(await getFileStore().stat('projects/p1/takes/take-fixed-id.wav')).toBeNull();
      const job = await getRecord('jobs', 'job-p1');
      expect(job?.state).toBe('failed');
      expect(job?.lastError).toContain('signature-changed');
    }
  );

  it.each([1, 2] as const)(
    'M06.1 commits are refused once a newer run rotates the token (%i worker option)',
    async (gpuWorkers) => {
      await seedSegments(2);
      const manifest = await buildManifest('p1', { ...settings, quality: 'webgpu-fp32' });

      const outcome = await runGeneration({
        manifest: manifest!,
        model,
        gpuWorkers,
        synthesize: async (request) => {
          if (request.segmentId === 'seg-p1-0') {
            // Simulate a neighbour tab winning the race.
            await setRunToken('p1', 'run-taken-over');
          }
          return synthOk();
        }
      });

      expect(outcome).toEqual({ ok: false, reason: 'superseded' });
      expect(await readyTakes('p1')).toHaveLength(0);
      expect(await getRunToken('p1')).toBe('run-taken-over'); // newer owner untouched
    }
  );

  it('M06.3 refuses to start while the generation lock is held', async () => {
    await seedSegments(1);
    const manifest = await buildManifest('p1', settings);
    let observed: unknown = null;

    await withExclusiveLock(GENERATION_LOCK, async () => {
      observed = await runGeneration({
        manifest: manifest!,
        model,
        synthesize: async () => synthOk()
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
    });

    expect(observed).toEqual({ ok: false, reason: 'already-running' });
    expect(await readyTakes('p1')).toHaveLength(0);
  });

  it('an empty manifest is a successful no-op', async () => {
    await seedSegments(0);
    const manifest = await buildManifest('p1', settings);
    expect(manifest?.segmentIds).toHaveLength(0);
    const outcome = await runGeneration({
      manifest: manifest!,
      model,
      synthesize: async () => synthOk()
    });
    expect(outcome).toEqual({ ok: true, completed: 0, skipped: 0, failed: 0, canceled: false });
    expect(await getRecord('jobs', 'job-p1')).toBeUndefined();
  });
});
