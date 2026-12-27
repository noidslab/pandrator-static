/**
 * Full-book export (M08): immutable manifest capture, exact WAV output,
 * MP3 verified through an INDEPENDENT decoder (Python libsndfile, dev-test
 * only — never imported by the app), publish-on-close, refusal/abort paths.
 */
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny';
import { encodeBook, planParts } from '../../src/lib/audio/encode';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  activeExportFor,
  captureExport,
  exportsForProject,
  planDurationMs,
  runExport,
  type ExportManifest
} from '../../src/lib/audio/export';
import { encodeWavPcm16, parseWav, WAV_HEADER_BYTES } from '../../src/lib/audio/wav';
import { reconcileOnStartup } from '../../src/lib/storage/recovery';
import { getRecord, kvSet, putRecord } from '../../src/lib/storage/db';
import { getFileStore, type FileStore } from '../../src/lib/storage/files';
import type { ChapterRecord, SegmentRecord, TakeRecord } from '../../src/lib/storage/types';
import { freshState, makeProject, makeSource } from './helpers';

/** Real store with one method overridden — everything else stays real. */
function overrideStore(store: FileStore, over: Partial<FileStore>): FileStore {
  return new Proxy(store, {
    get: (target, property) =>
      property in over ? over[property as keyof FileStore] : Reflect.get(target, property)
  }) as FileStore;
}

const RATE = 24000;
const TAKE_FRAMES = RATE * 2; // 2 s per take

const CHAPTERS: ChapterRecord[] = [
  { id: 'ch-1', projectId: 'p1', revisionId: 'rev-p1', ordinal: 0, title: 'One' },
  { id: 'ch-2', projectId: 'p1', revisionId: 'rev-p1', ordinal: 1, title: 'Two' }
];

function sine(frames: number, phase = 0): Float32Array {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i += 1) out[i] = Math.sin((i + phase) / 40) * 0.4;
  return out;
}

async function seedBook(count = 4): Promise<void> {
  await putRecord('projects', makeProject('p1'));
  await putRecord('sources', makeSource('p1'));
  for (const chapter of CHAPTERS) await putRecord('chapters', chapter);
  const store = getFileStore();
  for (let i = 0; i < count; i += 1) {
    const segment: SegmentRecord = {
      id: `seg-${i}`,
      projectId: 'p1',
      revisionId: 'rev-p1',
      chapterId: i < count / 2 ? 'ch-1' : 'ch-2',
      ordinal: i,
      sourceText: `Source ${i}.`,
      speechText: `Speech ${i}.`,
      textRevision: 1,
      boundaryAfter: i === count - 1 ? 'chapter' : i % 2 === 0 ? 'paragraph' : 'none',
      pronunciationRevision: 0
    };
    await putRecord('segments', segment);
    const take: TakeRecord = {
      id: `take-${i}`,
      projectId: 'p1',
      segmentId: segment.id,
      requestSignature: 'sig',
      modelId: 'm',
      modelRevision: 'r',
      backend: 'wasm',
      precision: 'fp32',
      runtimeVersion: '1',
      voice: 'af_heart',
      speed: 1,
      sampleRate: RATE,
      sampleCount: TAKE_FRAMES,
      channels: 1,
      fileSize: WAV_HEADER_BYTES + TAKE_FRAMES * 2,
      sha256: 'x',
      opfsPath: `projects/p1/takes/take-${i}.wav`,
      createdAt: Date.now(),
      state: 'ready'
    };
    await putRecord('takes', take);
    await store.write(
      take.opfsPath,
      new Uint8Array(encodeWavPcm16(sine(TAKE_FRAMES, i * 7), RATE))
    );
    await putRecord('selections', {
      segmentId: segment.id,
      projectId: 'p1',
      takeId: take.id,
      selectedAt: Date.now()
    });
  }
}

function pythonDecodes(file: string): { duration: number; rate: number } | null {
  try {
    const script = [
      'import soundfile as sf, json, sys',
      'info = sf.info(sys.argv[1])',
      'print(json.dumps({"duration": info.duration, "rate": info.samplerate, "channels": info.channels}))'
    ].join('\n');
    const out = execFileSync(process.env.PYTHON ?? 'python3', ['-c', script, file], {
      encoding: 'utf8'
    });
    const parsed = JSON.parse(out) as { duration: number; rate: number };
    return parsed;
  } catch {
    return null;
  }
}

describe('export (M08)', () => {
  beforeEach(async () => {
    await freshState();
  });

  it('captures an immutable manifest; later edits do not mutate it', async () => {
    await seedBook();
    const { manifest, issues } = await captureExport('p1', { format: 'mp3', bitrateKbps: 64 });
    expect(issues).toEqual([]);
    expect(manifest).not.toBeNull();
    expect(Object.isFrozen(manifest!)).toBe(true);
    expect(Object.isFrozen(manifest!.plan)).toBe(true);
    expect(Object.isFrozen(manifest!.plan.takes)).toBe(true);
    const before = JSON.stringify(manifest!.plan);
    const expectedDurationMs = planDurationMs(manifest!);

    // Later edits (M08.2): the captured manifest is a snapshot.
    const edited = await getRecord('segments', 'seg-0');
    await putRecord('segments', { ...edited!, speechText: 'Changed after capture.' });
    expect(JSON.stringify(manifest!.plan)).toBe(before);
    expect(planDurationMs(manifest!)).toBe(expectedDurationMs);
    // 4 takes * 2 s + pauses (paragraph 300 ms after seg0, seg2; chapter 1000 ms after seg3)
    expect(expectedDurationMs).toBe(8000 + 300 + 300 + 1000);
  });

  it('refuses invalid takes and names the exact segments', async () => {
    await seedBook(3);
    const store = getFileStore();
    // seg-1: file deleted under us; seg-2: take row claims a different length.
    await store.remove('projects/p1/takes/take-1.wav');
    const takes = await import('../../src/lib/storage/db').then((db) => db.allRecords('takes'));
    await putRecord('takes', {
      ...takes[2],
      sampleCount: 9999,
      fileSize: WAV_HEADER_BYTES + 9999 * 2
    });

    const { manifest, issues } = await captureExport('p1', { format: 'wav' });
    expect(manifest).toBeNull();
    const reasons = new Map(issues.map((issue) => [issue.segmentId, issue.reason]));
    expect(reasons.get('seg-1')).toBe('file-missing');
    expect(reasons.get('seg-2')).toBe('file-invalid');
    expect(reasons.has('seg-0')).toBe(false);
  });

  it('WAV book export matches the plan sample-for-sample, pauses included', async () => {
    await seedBook(3);
    const { manifest } = await captureExport('p1', { format: 'wav' });
    const result = await runExport(manifest!);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record.state).toBe('ready');
    expect(await activeExportFor('p1')).toBeUndefined();

    const bytes = await getFileStore().read(result.record.filePath);
    const parsed = parseWav(bytes.buffer as ArrayBuffer);
    expect(parsed.channels).toBe(1);
    expect(parsed.sampleRate).toBe(RATE);
    // M08.14: WAV sample count must match exactly.
    expect(parsed.dataBytes / 2).toBe(manifest!.plan.totalFrames);

    const pcm = new Int16Array(bytes.buffer, WAV_HEADER_BYTES, parsed.dataBytes / 2);
    // First take's samples start the file (no header mangling, offsets exact).
    const expected = new Int16Array(
      encodeWavPcm16(sine(TAKE_FRAMES), RATE).slice(WAV_HEADER_BYTES)
    );
    expect(Array.from(pcm.slice(0, 64))).toEqual(Array.from(expected.slice(0, 64)));
    // Paragraph pause of 300 ms = 7200 zero frames right after take 0.
    const pauseStart = TAKE_FRAMES;
    const pause = pcm.slice(pauseStart, pauseStart + 7200);
    expect(pause.every((sample) => sample === 0)).toBe(true);
    // Take 1 resumes exactly where the pause ends.
    const take1 = new Int16Array(
      encodeWavPcm16(sine(TAKE_FRAMES, 7), RATE).slice(WAV_HEADER_BYTES)
    );
    expect(pcm[pauseStart + 7200]).toBe(take1[0]);
    // Header sizes are exact — no overflowing/placeholder fields.
    expect(new DataView(bytes.buffer as ArrayBuffer).getUint32(4, true)).toBe(bytes.byteLength - 8);
  });

  it('M12.1 mixed-voice takes export in segment order, sample-for-sample', async () => {
    await seedBook(3);
    // Generation recorded a different preset voice on the middle take, and
    // the segment carries the assignment that produced it.
    const middle = (await getRecord('segments', 'seg-1'))!;
    await putRecord('segments', { ...middle, voiceOverride: 'bm_daniel' });
    const takeRows = await import('../../src/lib/storage/db').then((db) => db.allRecords('takes'));
    await putRecord('takes', {
      ...takeRows.find((take) => take.segmentId === 'seg-1')!,
      voice: 'bm_daniel'
    });

    const { manifest, issues } = await captureExport('p1', { format: 'wav' });
    expect(issues).toEqual([]);
    // Ordering is by segment ordinal regardless of which voice made each take.
    expect(manifest!.plan.takes.map((take) => take.segmentId)).toEqual(['seg-0', 'seg-1', 'seg-2']);
    expect(manifest!.plan.takes.map((take) => take.ordinal)).toEqual([0, 1, 2]);

    const result = await runExport(manifest!);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const bytes = await getFileStore().read(result.record.filePath);
    const parsed = parseWav(bytes.buffer as ArrayBuffer);
    expect(parsed.dataBytes / 2).toBe(manifest!.plan.totalFrames);

    // Sample-for-sample order: take 1 (phase 7) starts exactly after
    // take 0 plus its 300 ms paragraph pause — voices never reorder audio.
    const pcm = new Int16Array(bytes.buffer, WAV_HEADER_BYTES, parsed.dataBytes / 2);
    const take1Start = TAKE_FRAMES + 7200;
    const take1 = new Int16Array(
      encodeWavPcm16(sine(TAKE_FRAMES, 7), RATE).slice(WAV_HEADER_BYTES)
    );
    expect(pcm[take1Start]).toBe(take1[0]);
    expect(Array.from(pcm.slice(take1Start, take1Start + 64))).toEqual(
      Array.from(take1.slice(0, 64))
    );
    // Take 1's segment boundary is 'none' — no pause before take 2's slot.
    const take2Start = take1Start + TAKE_FRAMES;
    const take2 = new Int16Array(
      encodeWavPcm16(sine(TAKE_FRAMES, 14), RATE).slice(WAV_HEADER_BYTES)
    );
    expect(pcm[take2Start]).toBe(take2[0]);
  });

  it('MP3 book export produces one stream decodable by an independent decoder', async () => {
    await seedBook(4);
    const { manifest } = await captureExport('p1', { format: 'mp3', bitrateKbps: 64 });
    const seen: number[] = [];
    const result = await runExport(manifest!, {
      onProgress: (progress) => seen.push(progress.framesDone)
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const bytes = await getFileStore().read(result.record.filePath);
    expect(bytes.byteLength).toBeGreaterThan(1000);
    // Title and author travel with the file.
    expect(new TextDecoder().decode(bytes.subarray(0, 3))).toBe('ID3');
    // Progress is monotonic and ends at the planned total (M08.11).
    expect(seen.length).toBeGreaterThan(1);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect(seen[seen.length - 1]).toBe(manifest!.plan.totalFrames);

    const dir = mkdtempSync(join(tmpdir(), 'pandrator-export-'));
    try {
      const file = join(dir, 'book.mp3');
      writeFileSync(file, bytes);
      const decoded = pythonDecodes(file);
      if (!decoded) {
        throw new Error(
          'Independent decoder unavailable (python3 + soundfile required for M08.13/14 evidence)'
        );
      }
      expect(decoded.rate).toBe(RATE);
      const plannedSeconds = planDurationMs(manifest!) / 1000;
      // Codec delay + frame padding tolerance (M08.14).
      expect(decoded.duration).toBeGreaterThanOrEqual(plannedSeconds - 0.05);
      expect(decoded.duration).toBeLessThanOrEqual(plannedSeconds + 0.3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('M4B parts encoded side by side join into the same stream as one piece', async () => {
    await seedBook(4);
    const { manifest } = await captureExport('p1', { format: 'm4b', bitrateKbps: 64 });
    const { plan } = manifest!;
    // Cuts fall on whole AAC frames inside a pause, and nothing is lost between them.
    const parts = planParts(plan, 1);
    expect(parts.length).toBeGreaterThan(1);
    const samples = parts.map(
      ({ takes, lead, tail, dropFirst }) =>
        lead +
        tail +
        takes.reduce((sum, take) => sum + take.takeFrames, 0) +
        takes.slice(0, -1).reduce((sum, take) => sum + take.pauseFrames, 0) -
        (dropFirst ? 1024 : 0)
    );
    expect(samples.slice(0, -1).every((length) => length % 1024 === 0)).toBe(true);
    expect(samples.reduce((sum, length) => sum + length, 0)).toBe(plan.totalFrames);
    expect(planParts(plan, Infinity)).toEqual([
      {
        takes: plan.takes,
        lead: 0,
        tail: plan.takes.at(-1)!.pauseFrames,
        dropFirst: false,
        dropLast: false
      }
    ]);

    const encode = async (partSeconds: number) => {
      const store = getFileStore();
      const writer = await store.openWriter(`joined-${partSeconds}`);
      await encodeBook({
        manifest: manifest!,
        writer,
        partSeconds,
        onFrames: () => {},
        readTake: async (take) =>
          new Int16Array((await store.read(take.opfsPath)).slice(WAV_HEADER_BYTES).buffer)
      });
      await writer.close();
      const source = new BufferSource((await store.read(`joined-${partSeconds}`)).slice().buffer);
      const input = new Input({ source, formats: ALL_FORMATS });
      const track = (await input.getPrimaryAudioTrack())!;
      const stats = await track.computePacketStats();
      return {
        packets: stats.packetCount,
        seconds: await input.computeDuration(),
        title: (await input.getMetadataTags()).title
      };
    };
    const whole = await encode(1_000);
    expect(whole.packets).toBe(Math.ceil(plan.totalFrames / 1024) + 1);
    expect(await encode(0.00001)).toEqual(whole);
  }, 60_000);

  it('chapter-scoped WAV export contains only that chapter', async () => {
    await seedBook(4);
    const { manifest } = await captureExport('p1', {
      format: 'wav',
      scope: { kind: 'chapter', chapterId: 'ch-2', title: 'Two' }
    });
    expect(manifest).not.toBeNull();
    expect(manifest!.plan.takes).toHaveLength(2);
    const result = await runExport(manifest!);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const bytes = await getFileStore().read(result.record.filePath);
    const parsed = parseWav(bytes.buffer as ArrayBuffer);
    expect(parsed.dataBytes / 2).toBe(manifest!.plan.totalFrames);
    expect(manifest!.plan.takes.every((take) => take.chapterId === 'ch-2')).toBe(true);
  });

  it.each([
    ['mp3', 'first'],
    ['mp3', 'last'],
    ['m4b', 'first'],
    ['m4b', 'last']
  ] as const)(
    'a failing write publishes nothing and keeps the manifest for retry: %s, %s write (M08.12)',
    async (format, which) => {
      await seedBook(2);
      const store = getFileStore();
      let writes = 0;
      let failAt = Infinity;
      const counting = overrideStore(store, {
        openWriter: async (path: string) => {
          const writer = await store.openWriter(path);
          writes = 0;
          return {
            write: async (position: number, data: Uint8Array) => {
              writes += 1;
              if (writes >= failAt) throw new Error('disk on fire');
              await writer.write(position, data);
            },
            close: writer.close.bind(writer),
            abort: writer.abort.bind(writer)
          };
        }
      });
      const save = async () =>
        runExport((await captureExport('p1', { format })).manifest!, { store: counting });
      expect((await save()).ok).toBe(true);
      failAt = which === 'first' ? 1 : writes;
      const result = await save();
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.record?.state).toBe('failed');
      expect(result.error).toContain('disk on fire');
      // Partial file discarded (publish happens only on close).
      expect(await store.stat(result.record!.filePath)).toBeNull();
      // Manifest kept for retry, and a clean retry from a fresh capture succeeds.
      const failed = (await exportsForProject('p1')).find(({ state }) => state === 'failed');
      expect(failed?.manifest.plan.takes).toHaveLength(2);
      failAt = Infinity;
      expect((await save()).ok).toBe(true);
    }
  );

  it('canceling an export records canceled and writes no file', async () => {
    await seedBook(4);
    const { manifest } = await captureExport('p1', { format: 'mp3' });
    const controller = new AbortController();
    const result = await runExport(manifest!, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (progress.framesDone > 0) controller.abort();
      }
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.record?.state).toBe('canceled');
    expect(await getFileStore().stat(result.record!.filePath)).toBeNull();
    // Manifest remains available for a retry.
    expect((await exportsForProject('p1'))[0].manifest.id).toBe(manifest!.id);
  });

  it('refuses an oversized WAV before opening a writer (M08.9)', async () => {
    await seedBook(1);
    const { manifest } = await captureExport('p1', { format: 'wav' });
    const oversized = {
      ...manifest!,
      plan: { ...manifest!.plan, totalFrames: 0xffff_ffff, takeFrames: 0xffff_ffff }
    } as ExportManifest;
    const result = await runExport(oversized);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('RIFF size limit');
    expect(await getFileStore().stat(result.record!.filePath)).toBeNull();
  });

  it('M12 SRT subtitles time one cue per take from the same plan', async () => {
    await seedBook(2);
    const { buildSubtitles } = await import('../../src/lib/text/subtitles');
    const { export: built, issues } = await buildSubtitles('p1');
    expect(issues).toEqual([]);
    expect(built).not.toBeNull();
    expect(built!.cueCount).toBe(2);
    expect(built!.fileName).toMatch(/\.srt$/);
    // Take 0: 2 s audio at offset 0; take 1 starts after take 0 + 300 ms pause.
    expect(built!.text).toBe(
      '1\n00:00:00,000 --> 00:00:02,000\nSpeech 0.\n\n' +
        '2\n00:00:02,300 --> 00:00:04,300\nSpeech 1.\n'
    );
  });

  it('M12 SRT subtitles refuse with named segments when takes are missing', async () => {
    await seedBook(2);
    const { buildSubtitles } = await import('../../src/lib/text/subtitles');
    await getFileStore().remove('projects/p1/takes/take-1.wav');
    const { export: built, issues } = await buildSubtitles('p1');
    expect(built).toBeNull();
    expect(issues.map((issue) => issue.segmentId)).toContain('seg-1');
  });

  it('active-export detection supports the delete guard (M08.2)', async () => {
    await seedBook(1);
    expect(await activeExportFor('p1')).toBeUndefined();
    await kvSet('exports:p1', [
      {
        id: 'exp-live',
        projectId: 'p1',
        manifest: null as unknown as ExportManifest,
        state: 'running',
        filePath: 'projects/p1/exports/exp-live.mp3',
        createdAt: Date.now()
      }
    ]);
    const active = await activeExportFor('p1');
    expect(active?.id).toBe('exp-live');
  });
});

describe('interrupted streaming export recovery', () => {
  beforeEach(async () => {
    await freshState();
    await seedBook();
  });

  it('discards interrupted output, preserves ready exports, and allows a fresh export', async () => {
    const { manifest } = await captureExport('p1', { format: 'wav' });
    const ready = await runExport(manifest!);
    expect(ready.ok).toBe(true);
    if (!ready.ok) throw new Error(ready.error);
    const running = {
      ...ready.record,
      id: 'exp-interrupted',
      filePath: 'projects/p1/exports/interrupted.wav',
      state: 'running' as const
    };
    await getFileStore().write(running.filePath, new Uint8Array([1, 2, 3]));
    await kvSet('exports:p1', [ready.record, running]);
    // Another tab's active export must remain untouched.
    await reconcileOnStartup({ lockHeld: async (name) => name === 'pandrator:export' });
    expect((await activeExportFor('p1'))?.id).toBe(running.id);
    expect(await getFileStore().stat(running.filePath)).not.toBeNull();
    const recovered = await reconcileOnStartup({ lockHeld: async () => false });
    expect(recovered.removedWritingExports).toContain(running.id);
    expect(await activeExportFor('p1')).toBeUndefined();
    expect(await getFileStore().stat(running.filePath)).toBeNull();
    expect(await getFileStore().stat(ready.record.filePath)).not.toBeNull();
    expect((await exportsForProject('p1')).find((r) => r.id === running.id)).toMatchObject({
      state: 'failed',
      error: expect.stringContaining('interrupted')
    });
    const retry = await captureExport('p1', { format: 'wav' });
    expect((await runExport(retry.manifest!)).ok).toBe(true);
  });
});
