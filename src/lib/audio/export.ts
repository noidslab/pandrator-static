import { narrationSegments } from '../text/narration-scope';
/**
 * Full-book export (M08).
 *
 * Memory stays bounded: a few takes at a time, and output streams through a
 * random-access ByteWriter whose `close()` publishes the file (M08.12). MP3
 * and M4B encoders load on first use (see encode.ts). Timeline math stays in
 * integer sample frames; ms only appears at display edges.
 */
import { parseWav } from './wav';
import {
  framesToMs,
  planExport,
  wavOverflowFrames,
  type ExportIssue,
  type ExportPlan
} from './timeline';
import {
  chaptersForRevision,
  getRecord,
  kvGet,
  kvSet,
  selectionsForProject,
  segmentsForRevision,
  takesForProject
} from '../storage/db';
import { getFileStore, type ByteWriter, type FileStore } from '../storage/files';
import { EXPORT_LOCK, tryExclusiveLock } from '../storage/locks';
import type { TakeRecord } from '../storage/types';

export type { ExportIssue, ExportPlan } from './timeline';

export interface ExportManifest {
  readonly id: string;
  readonly projectId: string;
  readonly projectTitle: string;
  readonly language: string;
  readonly createdAt: number;
  readonly format: 'mp3' | 'wav' | 'm4b' | 'm4a';
  readonly bitrateKbps: number | null;
  /** Narrator/author credit written into M4B metadata (M11.7). */
  readonly author: string | null;
  readonly scope: { kind: 'book' } | { kind: 'chapter'; chapterId: string; title: string };
  readonly plan: ExportPlan;
}

/** Session-level cover art (M11.7); embedded as MP4 `covr` for M4B output. */
export interface ExportCover {
  readonly data: Uint8Array;
  readonly mimeType: string;
}

export interface ExportRecord {
  id: string;
  projectId: string;
  manifest: ExportManifest;
  state: 'running' | 'ready' | 'failed' | 'canceled';
  filePath: string;
  createdAt: number;
  completedAt?: number;
  byteLength?: number;
  error?: string;
}

export interface ExportProgress {
  framesDone: number;
  totalFrames: number;
  phase: 'encoding' | 'closing';
}

export type ExportResult =
  { ok: true; record: ExportRecord } | { ok: false; record: ExportRecord | null; error: string };

const exportsKey = (projectId: string): string => `exports:${projectId}`;

export function exportExtension(format: 'mp3' | 'wav' | 'm4b' | 'm4a'): string {
  if (format === 'm4b') return 'm4b';
  if (format === 'm4a') return 'm4a';
  return format === 'mp3' ? 'mp3' : 'wav';
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value)) deepFreeze(nested);
  }
  return value;
}

export async function exportsForProject(projectId: string): Promise<ExportRecord[]> {
  return (await kvGet<ExportRecord[]>(exportsKey(projectId))) ?? [];
}

export async function activeExportFor(projectId: string): Promise<ExportRecord | undefined> {
  return (await exportsForProject(projectId)).find((record) => record.state === 'running');
}

async function putExport(record: ExportRecord): Promise<void> {
  const list = await exportsForProject(record.projectId);
  const index = list.findIndex((entry) => entry.id === record.id);
  if (index >= 0) list[index] = record;
  else list.push(record);
  await kvSet(exportsKey(record.projectId), list);
}

/**
 * Capture the immutable export manifest (M08.1). Later segment/selection
 * edits cannot mutate this snapshot; a retry captures a fresh manifest.
 */
export async function captureExport(
  projectId: string,
  options: {
    format: 'mp3' | 'wav' | 'm4b' | 'm4a';
    bitrateKbps?: number;
    author?: string;
    scope?: { kind: 'book' } | { kind: 'chapter'; chapterId: string; title: string };
    store?: FileStore;
  }
): Promise<{ manifest: ExportManifest | null; issues: ExportIssue[] }> {
  const project = await getRecord('projects', projectId);
  if (!project) return { manifest: null, issues: [] };
  const scope = options.scope ?? ({ kind: 'book' } as const);
  const chapters = await chaptersForRevision(projectId, project.activeRevisionId);
  let segments = narrationSegments(
    await segmentsForRevision(projectId, project.activeRevisionId),
    chapters
  );
  if (scope.kind === 'chapter') {
    segments = segments.filter((segment) => segment.chapterId === scope.chapterId);
  }
  if (segments.length === 0) {
    return {
      manifest: null,
      issues: [
        {
          segmentId: '',
          ordinal: -1,
          reason: 'take-missing',
          detail:
            'No included passages in this scope. Include a chapter in Review before exporting.'
        }
      ]
    };
  }
  const selections = new Map(
    (await selectionsForProject(projectId)).map((entry) => [entry.segmentId, entry])
  );
  const takes = new Map<string, TakeRecord>(
    (await takesForProject(projectId)).map((entry) => [entry.id, entry])
  );
  const takeRate = [...takes.values()].find((take) => take.state === 'ready')?.sampleRate ?? 24000;
  const { plan, issues } = await planExport({
    sampleRate: takeRate,
    segments,
    takesBySegment: takes,
    selectionsBySegment: selections,
    chapters,
    stat: (path) => (options.store ?? getFileStore()).stat(path)
  });
  if (!plan) return { manifest: null, issues };

  const manifest = deepFreeze({
    id: `exp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    projectId,
    projectTitle: project.title,
    language: project.language,
    createdAt: Date.now(),
    format: options.format,
    bitrateKbps:
      options.format === 'mp3' || options.format === 'm4b' || options.format === 'm4a'
        ? (options.bitrateKbps ?? 64)
        : null,
    author: (options.author ?? project.author)?.trim() || null,
    scope,
    plan
  }) as ExportManifest;
  return { manifest, issues: [] };
}

async function readTakePcm16(
  store: FileStore,
  take: { takeId: string; opfsPath: string; takeFrames: number }
): Promise<Int16Array> {
  const bytes = await store.read(take.opfsPath);
  const parsed = parseWav(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  );
  if (parsed.channels !== 1 || parsed.bitsPerSample !== 16) {
    throw new Error(
      `Take ${take.takeId} is not mono PCM16 (${parsed.channels}ch/${parsed.bitsPerSample}bit).`
    );
  }
  const frames = parsed.dataBytes / 2;
  if (frames !== take.takeFrames) {
    throw new Error(`Take ${take.takeId} changed during export (${frames} vs ${take.takeFrames}).`);
  }
  return new Int16Array(bytes.buffer, bytes.byteOffset + 44, frames);
}

function wavHeader(frames: number, sampleRate: number): Uint8Array {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  const dataBytes = frames * 2;
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits
  ascii(36, 'data');
  view.setUint32(40, dataBytes, true);
  return new Uint8Array(header);
}

const PROGRESS_BLOCK = 1152 * 16;

/**
 * Run an export from a captured manifest. Publishes (record state `ready`
 * + file visible) only after the writer closes; on failure the record goes
 * to `failed` with the manifest kept for retry, and the partial file is
 * discarded via `abort()`.
 *
 * Single-flight via EXPORT_LOCK (M08.2): a second export fails fast instead
 * of racing the first for memory and storage.
 */
export interface RunExportOptions {
  store?: FileStore;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
  /** Cover art for M4B output; ignored by MP3/WAV writers (M11.7). */
  cover?: ExportCover;
}

export async function runExport(
  manifest: ExportManifest,
  options: RunExportOptions = {}
): Promise<ExportResult> {
  const lock = await tryExclusiveLock(EXPORT_LOCK, () => runExportUnlocked(manifest, options));
  if (!lock.acquired) {
    return { ok: false, record: null, error: 'Another export is already running.' };
  }
  return lock.value;
}

async function runExportUnlocked(
  manifest: ExportManifest,
  options: RunExportOptions
): Promise<ExportResult> {
  const store = options.store ?? getFileStore();
  const { plan } = manifest;
  const extension = exportExtension(manifest.format);
  const filePath = `projects/${manifest.projectId}/exports/${manifest.id}.${extension}`;
  const record: ExportRecord = {
    id: manifest.id,
    projectId: manifest.projectId,
    manifest,
    state: 'running',
    filePath,
    createdAt: manifest.createdAt
  };
  await putExport(record);

  const fail = async (error: unknown): Promise<ExportResult> => {
    record.state = 'failed';
    record.error = error instanceof Error ? error.message : String(error);
    record.completedAt = Date.now();
    await putExport(record);
    return { ok: false, record, error: record.error };
  };

  let writer: ByteWriter | null = null;
  try {
    if (manifest.format === 'wav' && wavOverflowFrames(plan.totalFrames)) {
      throw new Error(
        `WAV would exceed the RIFF size limit (${plan.totalFrames} frames). Export MP3 instead or split by chapter.`
      );
    }
    const activeWriter = await store.openWriter(filePath);
    writer = activeWriter;
    let position = 0;
    let framesDone = 0;
    const writeChunk = async (bytes: Uint8Array): Promise<void> => {
      if (bytes.byteLength === 0) return;
      await activeWriter.write(position, bytes);
      position += bytes.byteLength;
    };
    const progress = (phase: ExportProgress['phase']): void => {
      options.onProgress?.({ framesDone, totalFrames: plan.totalFrames, phase });
    };

    /**
     * Sequential by construction: each block is fully written (or encoded
     * and written) before the next is produced — bounded queue of one,
     * satisfying encoder backpressure without a pooling layer (M08.6).
     */
    const emitTake = async (
      pcm: Int16Array,
      encode: (block: Int16Array) => Promise<void>,
      emitSilence: (frames: number) => Promise<void>,
      pauseFrames: number
    ): Promise<void> => {
      for (let offset = 0; offset < pcm.length; offset += PROGRESS_BLOCK) {
        if (options.signal?.aborted) {
          throw new DOMException('Export canceled', 'AbortError');
        }
        await encode(pcm.subarray(offset, offset + PROGRESS_BLOCK));
        framesDone += Math.min(PROGRESS_BLOCK, pcm.length - offset);
        progress('encoding');
      }
      if (pauseFrames > 0) {
        await emitSilence(pauseFrames);
        framesDone += pauseFrames;
        progress('encoding');
      }
    };

    if (manifest.format === 'wav') {
      // Sizes are computed from the immutable plan up front, so the header
      // is exact and RIFF fields can never overflow (M08.9).
      await writeChunk(wavHeader(plan.totalFrames, plan.sampleRate));
      const silenceSize = Math.min(Math.max(plan.pauseFrames, 1), PROGRESS_BLOCK);
      const silence = new Int16Array(silenceSize);
      for (const planned of plan.takes) {
        if (options.signal?.aborted) {
          throw new DOMException('Export canceled', 'AbortError');
        }
        const pcm = await readTakePcm16(store, planned);
        await emitTake(
          pcm,
          async (block) => {
            await writeChunk(new Uint8Array(block.buffer, block.byteOffset, block.byteLength));
          },
          async (frames) => {
            let left = frames;
            while (left > 0) {
              const size = Math.min(left, silence.length);
              await writeChunk(new Uint8Array(silence.buffer, 0, size * 2));
              left -= size;
            }
          },
          planned.pauseFrames
        );
      }
    } else {
      const { encodeBook } = await import('./encode');
      position = await encodeBook({
        manifest,
        writer: activeWriter,
        cover: options.cover,
        signal: options.signal,
        readTake: (planned) => readTakePcm16(store, planned),
        onFrames: (frames) => {
          framesDone = Math.min(plan.totalFrames, framesDone + frames);
          progress('encoding');
        }
      });
    }

    progress('closing');
    if (options.signal?.aborted) {
      throw new DOMException('Export canceled', 'AbortError');
    }
    await activeWriter.close();
    const stat = await store.stat(filePath);
    record.state = 'ready';
    record.byteLength = stat?.size ?? position;
    record.completedAt = Date.now();
    await putExport(record);
    progress('closing');
    return { ok: true, record };
  } catch (error) {
    // Discard the partial file: visibility happens only on close (M08.12).
    await writer?.abort().catch(() => undefined);
    if (error instanceof DOMException && error.name === 'AbortError') {
      record.state = 'canceled';
      record.error = 'canceled';
      record.completedAt = Date.now();
      await putExport(record);
      return { ok: false, record, error: 'canceled' };
    }
    return fail(error);
  }
}

/** Display-only helper: plan duration in ms (M08.11 keeps math integral). */
export function planDurationMs(manifest: ExportManifest): number {
  return framesToMs(manifest.plan.totalFrames, manifest.plan.sampleRate);
}
