/**
 * M08.15: export ≥ 10 hours of synthetic source audio by STREAMING
 * reusable fixtures — the take WAV bytes are generated on demand and
 * discarded, never accumulated. Gated behind EXPORT_SOAK=1 because the
 * encoding pass takes minutes.
 *
 * Memory is sampled from process heap during the run: without bounded
 * streaming this test would need 10 h of PCM (≈ 1.7 GB) live at once.
 */
import { describe, expect, it } from 'vitest';
import { captureExport, runExport } from '../../src/lib/audio/export';
import { encodeWavPcm16 } from '../../src/lib/audio/wav';
import { putRecord } from '../../src/lib/storage/db';
import { type FileStore, type FileStat } from '../../src/lib/storage/files';
import type { ChapterRecord, SegmentRecord, TakeRecord } from '../../src/lib/storage/types';
import { freshState, makeProject, makeSource } from './helpers';

const RATE = 24000;
const TAKE_FRAMES = RATE * 60; // 60 s per take
const TAKE_COUNT = 600; // 10 h of takes before pauses
const PROJECT_ID = 'p-soak';

/** Generated-on-demand fixture: byte sizes are known, content is synthesized per read. */
function syntheticFixture(): { store: FileStore; sinkBytes: () => number } {
  let bytes = 0;
  const sizes = new Map<string, number>();
  const sine = (frames: number, phase: number): Float32Array => {
    const out = new Float32Array(frames);
    for (let i = 0; i < frames; i += 1) {
      out[i] = Math.sin((i + phase) / 40) * 0.4;
    }
    return out;
  };
  const store: FileStore = {
    async write(): Promise<FileStat> {
      throw new Error('fixture is read-only');
    },
    async read(path: string): Promise<Uint8Array> {
      const index = parseInt(path.split('/').pop()?.replace('take-', '') ?? '', 10);
      return new Uint8Array(encodeWavPcm16(sine(TAKE_FRAMES, index * 13), RATE));
    },
    async readBlob(path: string): Promise<Blob> {
      return new Blob([(await this.read(path)) as unknown as BlobPart]);
    },
    async readSlice(path: string, offset: number, length: number): Promise<Uint8Array> {
      const all = await this.read(path);
      return all.slice(offset, offset + length);
    },
    async stat(path: string): Promise<FileStat | null> {
      const known = sizes.get(path);
      if (known !== undefined) return { size: known };
      if (path.includes('/takes/take-')) return { size: 44 + TAKE_FRAMES * 2 };
      return null;
    },
    async remove(): Promise<void> {
      throw new Error('fixture is read-only');
    },
    async listFiles(): Promise<string[]> {
      return [];
    },
    async listDirs(): Promise<string[]> {
      return [];
    },
    async removeDir(): Promise<void> {
      throw new Error('fixture is read-only');
    },
    async openWriter(): Promise<{
      write(position: number, data: Uint8Array): Promise<void>;
      close(): Promise<void>;
      abort(): Promise<void>;
    }> {
      return {
        write: async (_position, data) => {
          bytes += data.byteLength;
        },
        close: async () => undefined,
        abort: async () => undefined
      };
    }
  };
  return { store, sinkBytes: () => bytes };
}

describe.runIf(process.env.EXPORT_SOAK === '1')('M08.15 ten-hour export soak', () => {
  it(
    'streams 10 h of synthetic takes to one MP3 with bounded memory',
    async () => {
      await freshState();
      const { store, sinkBytes } = syntheticFixture();
      await putRecord('projects', makeProject(PROJECT_ID));
      await putRecord('sources', makeSource(PROJECT_ID));
      const chapter: ChapterRecord = {
        id: 'ch-soak',
        projectId: PROJECT_ID,
        revisionId: 'rev-p-soak',
        ordinal: 0,
        title: 'Soak'
      };
      await putRecord('chapters', chapter);
      for (let i = 0; i < TAKE_COUNT; i += 1) {
        const segment: SegmentRecord = {
          id: `seg-${i}`,
          projectId: PROJECT_ID,
          revisionId: 'rev-p-soak',
          chapterId: 'ch-soak',
          ordinal: i,
          sourceText: `Paragraph ${i}.`,
          speechText: `Paragraph ${i}.`,
          textRevision: 1,
          boundaryAfter: 'paragraph',
          pronunciationRevision: 0
        };
        await putRecord('segments', segment);
        const take: TakeRecord = {
          id: `take-${i}`,
          projectId: PROJECT_ID,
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
          fileSize: 44 + TAKE_FRAMES * 2,
          sha256: 'x',
          opfsPath: `projects/${PROJECT_ID}/takes/take-${i}.wav`,
          createdAt: Date.now(),
          state: 'ready'
        };
        await putRecord('takes', take);
        await putRecord('selections', {
          segmentId: segment.id,
          projectId: PROJECT_ID,
          takeId: take.id,
          selectedAt: Date.now()
        });
      }

      const { manifest, issues } = await captureExport(PROJECT_ID, {
        format: 'mp3',
        bitrateKbps: 64,
        store
      });
      expect(issues).toEqual([]);
      expect(manifest!.plan.totalFrames).toBeGreaterThanOrEqual(TAKE_FRAMES * TAKE_COUNT);

      const baseline = process.memoryUsage();
      const heapBaseline = baseline.heapUsed;
      let arrayBufferPeak = baseline.arrayBuffers;
      let heapPeak = heapBaseline;
      let lastSampled = 0;
      const started = Date.now();
      const result = await runExport(manifest!, {
        store,
        onProgress: (progress) => {
          if (progress.framesDone - lastSampled > 4_000_000) {
            lastSampled = progress.framesDone;
            const memory = process.memoryUsage();
            heapPeak = Math.max(heapPeak, memory.heapUsed);
            arrayBufferPeak = Math.max(arrayBufferPeak, memory.arrayBuffers);
          }
        }
      });
      const elapsedSeconds = (Date.now() - started) / 1000;

      if (!result.ok) {
        throw new Error(`soak export failed: ${result.error}`);
      }
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const growth = heapPeak - heapBaseline;
      // 10 h of resident PCM would be ≈ 1.7 GB; streamed blocks must stay far below.
      expect(growth).toBeLessThan(600 * 1024 * 1024);
      // PCM lives outside the JS heap: also guard typed-array backing stores.
      const arrayBufferGrowth = arrayBufferPeak - baseline.arrayBuffers;
      expect(arrayBufferGrowth).toBeLessThan(600 * 1024 * 1024);

      // CBR sanity: 64 kbps ≈ 8 kB/s of output.
      const durationSeconds = manifest!.plan.totalFrames / RATE;
      const expectedBytes = durationSeconds * 8000;
      expect(sinkBytes()).toBeGreaterThan(expectedBytes * 0.97);
      expect(sinkBytes()).toBeLessThan(expectedBytes * 1.03);
      expect(result.record.byteLength).toBe(sinkBytes());

      // eslint accepts console here as soak-run evidence output.
      console.log(
        `[soak] ${(manifest!.plan.totalFrames / RATE / 3600).toFixed(2)} h audio → ` +
          `${(sinkBytes() / 1_000_000).toFixed(0)} MB MP3 in ${elapsedSeconds.toFixed(0)} s ` +
          `(${(durationSeconds / elapsedSeconds).toFixed(1)}× realtime), ` +
          `heap +${(growth / 1_048_576).toFixed(0)} MB, ` +
          `ArrayBuffers +${(arrayBufferGrowth / 1_048_576).toFixed(0)} MB`
      );
    },
    30 * 60 * 1000
  );
});
