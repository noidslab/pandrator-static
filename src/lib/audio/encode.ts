/**
 * Compressed export: MP3 (LAME) and AAC (FFmpeg) in MP4, both as WebAssembly
 * encoders that run in their own workers, so the page stays responsive.
 *
 * The browser's own AAC encoder is deliberately never used: Edge and Chrome on
 * Windows have one, but it refuses 24 kHz speech at every bitrate.
 *
 * One AAC encoder manages about 70x real time, so a book is cut into parts that
 * are encoded side by side. An AAC packet covers the previous frame and its own;
 * every cut lies where both are silent, so joining the packets is inaudible.
 */
import type { ByteWriter } from '../storage/files';
import type { ExportCover, ExportManifest } from './export';
import type { ExportPlan, PlannedTake } from './timeline';
import { buildPatchedSealed } from './m4b';

const AAC_FRAME = 1024;
/** Long enough to outweigh starting an encoder, short enough to share out evenly. */
const PART_SECONDS = 180;
const MAX_ENCODERS = 8;
/** Samples handed to an encoder at once; also how often progress is reported. */
const BLOCK = AAC_FRAME * 24;

export interface EncodePart {
  takes: PlannedTake[];
  /** Silent samples before the first take, instead of the pause that precedes it. */
  lead: number;
  /** Silent samples after the last take, instead of its own pause. */
  tail: number;
  /** Packets to drop because the neighbouring part supplies them. */
  dropFirst: boolean;
  dropLast: boolean;
}

/** Cut the book at pauses that contain two whole silent AAC frames. */
export function planParts(plan: ExportPlan, partFrames: number): EncodePart[] {
  const parts: EncodePart[] = [];
  let takes: PlannedTake[] = [];
  let lead = 0;
  let partStart = 0;
  let position = 0;
  for (const [index, take] of plan.takes.entries()) {
    takes.push(take);
    const speechEnd = position + take.takeFrames;
    position = speechEnd + take.pauseFrames;
    // `cut` starts a packet whose two frames begin at `cut - AAC_FRAME`.
    const cut = (Math.ceil(speechEnd / AAC_FRAME) + 1) * AAC_FRAME;
    const last = index === plan.takes.length - 1;
    if (last || (position - partStart >= partFrames && cut + AAC_FRAME <= position)) {
      parts.push({
        takes,
        lead,
        tail: last ? take.pauseFrames : cut - speechEnd,
        dropFirst: parts.length > 0,
        dropLast: !last
      });
      takes = [];
      partStart = position;
      lead = position - (cut - AAC_FRAME);
    }
  }
  return parts;
}

export interface EncodeOptions {
  manifest: ExportManifest;
  writer: ByteWriter;
  cover?: ExportCover;
  readTake: (take: PlannedTake) => Promise<Int16Array>;
  signal?: AbortSignal;
  /** Called with the samples encoded since the last call. */
  onFrames: (frames: number) => void;
  /** Tests pass smaller parts. */
  partSeconds?: number;
}

/** Encode the planned book into `writer`. Returns the file size; does not close the writer. */
export async function encodeBook(options: EncodeOptions): Promise<number> {
  const media = await import('mediabunny');
  const { manifest, writer, signal } = options;
  const { plan, format } = manifest;
  const { sampleRate } = plan;
  const mp3 = format === 'mp3';
  if (mp3) (await import('@mediabunny/mp3-encoder')).registerMp3Encoder();
  else (await import('@mediabunny/aac-encoder')).registerAacEncoder();
  const quality = new media.Quality({ bitrate: (manifest.bitrateKbps ?? 64) * 1000 });
  const codec = mp3 ? ('mp3' as const) : ('aac' as const);

  /** The first real error; it also stops the other encoders. */
  let failure: { error: unknown } | null = null;
  const stopIfCanceled = (): void => {
    if (signal?.aborted || failure) throw new DOMException('Export canceled', 'AbortError');
  };

  /** Feed one part to an encoder, in blocks, at the encoder's own pace. */
  const speak = async (
    part: EncodePart,
    source: InstanceType<typeof media.AudioSampleSource>
  ): Promise<void> => {
    let sent = 0;
    const send = async (pcm: Int16Array<ArrayBuffer>): Promise<void> => {
      for (let offset = 0; offset < pcm.length; offset += BLOCK) {
        stopIfCanceled();
        const data = pcm.subarray(offset, offset + BLOCK);
        const sample = new media.AudioSample({
          data,
          format: 's16',
          numberOfChannels: 1,
          sampleRate,
          timestamp: sent / sampleRate
        });
        try {
          await source.add(sample);
        } finally {
          sample.close();
        }
        sent += data.length;
        options.onFrames(data.length);
      }
    };
    await send(new Int16Array(part.lead));
    for (const [index, take] of part.takes.entries()) {
      stopIfCanceled();
      await send((await options.readTake(take)) as Int16Array<ArrayBuffer>);
      const last = index === part.takes.length - 1;
      await send(new Int16Array(last ? part.tail : take.pauseFrames));
    }
  };

  let end = 0;
  let sealed: { position: number; data: Uint8Array }[] | null = null;
  const output = new media.Output({
    format: mp3 ? new media.Mp3OutputFormat() : new media.Mp4OutputFormat({ fastStart: false }),
    target: new media.StreamTarget(
      new WritableStream<{ position: number; data: Uint8Array }>({
        write: async ({ position, data }) => {
          await writer.write(position, data);
          end = Math.max(end, position + data.length);
          sealed?.push({ position, data });
        }
      }),
      // MP3 comes in packets of 26 ms. Writing each to disk took five times as
      // long as encoding it. MP4 is written in larger pieces already, and its
      // chapters depend on where those pieces begin.
      mp3 ? { chunked: true, chunkSize: 2 ** 20 } : {}
    )
  });
  output.setMetadataTags({
    title: manifest.projectTitle,
    album: manifest.projectTitle,
    genre: 'Audiobook',
    ...(manifest.author !== null ? { artist: manifest.author } : {}),
    ...(options.cover
      ? {
          images: [
            {
              data: options.cover.data,
              mimeType: options.cover.mimeType,
              kind: 'coverFront' as const
            }
          ]
        }
      : {})
  });

  if (mp3) {
    // MP3 frames borrow bits from earlier frames, so the book stays in one
    // piece. LAME is fast enough on its own.
    const source = new media.AudioSampleSource({ codec, quality });
    output.addAudioTrack(source);
    await output.start();
    try {
      for (const part of planParts(plan, Infinity)) await speak(part, source);
      await output.finalize();
    } catch (error) {
      await output.cancel().catch(() => undefined);
      throw error;
    }
    return end;
  }

  interface Packets {
    data: Uint8Array[];
    config: EncodedAudioChunkMetadata | undefined;
  }
  const encodePart = async (part: EncodePart): Promise<Packets> => {
    const data: Uint8Array[] = [];
    let config: EncodedAudioChunkMetadata | undefined;
    const source = new media.AudioSampleSource({
      codec,
      quality,
      onEncodedPacket: (packet, meta) => {
        config ??= meta;
        data.push(packet.data);
      }
    });
    const scratch = new media.Output({
      format: new media.Mp4OutputFormat({ fastStart: false }),
      target: new media.NullTarget()
    });
    scratch.addAudioTrack(source);
    await scratch.start();
    try {
      await speak(part, source);
      await scratch.finalize();
    } catch (error) {
      failure ??= { error };
      await scratch.cancel().catch(() => undefined);
      throw error;
    }
    return { data: data.slice(part.dropFirst ? 1 : 0, part.dropLast ? -1 : undefined), config };
  };

  const source = new media.EncodedAudioPacketSource('aac');
  output.addAudioTrack(source);
  await output.start();
  const parts = planParts(plan, (options.partSeconds ?? PART_SECONDS) * sampleRate);
  // Leave two cores for the page and the speech engine.
  const encoders = Math.max(1, Math.min(MAX_ENCODERS, (navigator.hardwareConcurrency || 4) - 2));
  const running: Promise<Packets>[] = [];
  const startNext = (): void => {
    const part = parts.shift();
    if (!part) return;
    const encoding = encodePart(part);
    encoding.catch(() => undefined); // Reported when its turn comes.
    running.push(encoding);
  };
  while (running.length < encoders && parts.length > 0) startNext();
  try {
    let packetIndex = 0;
    while (running.length > 0) {
      const { data, config } = await running[0];
      running.shift();
      startNext();
      for (const bytes of data) {
        const packet = new media.EncodedPacket(
          bytes,
          'key',
          (packetIndex * AAC_FRAME) / sampleRate,
          AAC_FRAME / sampleRate
        );
        await source.add(packet, packetIndex === 0 ? config : undefined);
        packetIndex += 1;
      }
    }
    const beforeSeal = end;
    sealed = [];
    await output.finalize();
    if (format === 'm4a') return end;
    return await writeChapters(writer, plan, sealed, beforeSeal, end);
  } catch (error) {
    const first = (failure ??= { error });
    await Promise.allSettled(running);
    await output.cancel().catch(() => undefined);
    throw first.error;
  }
}

/** Rewrite the index at the end of the file with the chapter list added. */
async function writeChapters(
  writer: ByteWriter,
  plan: ExportPlan,
  written: { position: number; data: Uint8Array }[],
  beforeSeal: number,
  fileSize: number
): Promise<number> {
  const tail = written.filter((chunk) => chunk.position + chunk.data.length > beforeSeal);
  if (tail.length === 0) throw new Error('M4B finalize wrote no tail data.');
  const sealedStart = Math.min(...tail.map((chunk) => chunk.position));
  const sealed = new Uint8Array(fileSize - sealedStart);
  for (const chunk of tail) sealed.set(chunk.data, chunk.position - sealedStart);
  const patched = buildPatchedSealed({
    sealed,
    sealedStart,
    fileSize,
    chapters: plan.chapters.map((chapter) => ({
      start100ns: Math.round((chapter.startFrame / plan.sampleRate) * 1e7),
      title: chapter.title
    }))
  });
  await writer.write(sealedStart, patched.bytes);
  return patched.fileSize;
}
