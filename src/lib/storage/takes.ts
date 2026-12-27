/**
 * Recoverable two-step take commit (M04.3, section 5):
 *
 *   1. reserve a unique immutable take path; row state = 'writing'
 *   2. write and close the complete WAV; hash from the bytes being written
 *   3. recheck run token and desired signature
 *   4. ONE IndexedDB transaction publishes the ready take (+ selection, +
 *      job progress)
 *
 * A crash at any earlier boundary leaves only a 'writing' row and/or an
 * unreferenced file; `recovery.ts` removes both, so a partial file can never
 * be observed as a selected recording. OPFS rename is not part of
 * correctness.
 */
import { deleteRecord, getRunToken, publishTake, reserveTake } from './db';
import { getFileStore, type FileStore } from './files';
import { isQuotaExceeded, QuotaExceededError } from './quota';
import type { TakeRecord, TakeSelectionRecord } from './types';

export interface CommitTakeInput {
  /** Row in 'writing' state with opfsPath already set. */
  take: TakeRecord;
  /** Complete, closed WAV bytes for this take. */
  bytes: Uint8Array;
  /** Run token this synthesis was scheduled under. */
  expectedRunToken: string;
  /** Desired signature the synthesis was scheduled under. */
  expectedSignature: string;
  /** Reads the segment's current desired signature for the recheck in step 3. */
  currentSignature: () => Promise<string>;
  /** Intended selection, applied only when still valid at publish time. */
  selection?: TakeSelectionRecord;
  /** Job to advance atomically with the publish. */
  jobProgress?: { jobId: string; runToken: string };
}

export type CommitTakeResult =
  | { ok: true; take: TakeRecord }
  | { ok: false; reason: 'stale-run-token' | 'signature-changed' | 'invalid-file' | string };

export async function commitTake(
  input: CommitTakeInput,
  store: FileStore = getFileStore()
): Promise<CommitTakeResult> {
  const { take } = input;
  if (take.state !== 'writing') {
    return { ok: false, reason: 'take not reserved as writing' };
  }

  // Step 1: reserve (durable row exists before any bytes are written).
  try {
    await reserveTake(take);
  } catch (error) {
    if (isQuotaExceeded(error)) throw new QuotaExceededError(error);
    return { ok: false, reason: `reserve failed: ${String(error)}` };
  }

  // Step 2: write + close + validate size/hash (bounded: bytes are already
  // in hand as one take — per-take PCM is small by construction; whole-book
  // arrays never enter this path).
  let fileSize: number;
  let sha256: string;
  try {
    // Native digest: the browser hashes off the main thread, several times faster.
    const digest = await crypto.subtle.digest('SHA-256', input.bytes as unknown as BufferSource);
    sha256 = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const stat = await store.write(take.opfsPath, input.bytes);
    fileSize = stat.size;
    if (fileSize !== input.bytes.byteLength || fileSize === 0) {
      await store.remove(take.opfsPath);
      await deleteRecord('takes', take.id);
      return { ok: false, reason: 'invalid-file' };
    }
    const written = await store.stat(take.opfsPath);
    if (!written || written.size !== fileSize) {
      await store.remove(take.opfsPath);
      await deleteRecord('takes', take.id);
      return { ok: false, reason: 'invalid-file' };
    }
  } catch (error) {
    await store.remove(take.opfsPath);
    await deleteRecord('takes', take.id);
    if (isQuotaExceeded(error)) throw new QuotaExceededError(error);
    return { ok: false, reason: `write failed: ${String(error)}` };
  }

  // Step 3: recheck run token and desired signature AFTER the write.
  const currentToken = await getRunToken(take.projectId);
  if (currentToken !== input.expectedRunToken) {
    await store.remove(take.opfsPath);
    await deleteRecord('takes', take.id);
    return { ok: false, reason: 'stale-run-token' };
  }
  let signatureNow: string;
  try {
    signatureNow = await input.currentSignature();
  } catch (error) {
    await store.remove(take.opfsPath);
    await deleteRecord('takes', take.id);
    return { ok: false, reason: `signature recheck failed: ${String(error)}` };
  }
  if (signatureNow !== input.expectedSignature) {
    await store.remove(take.opfsPath);
    await deleteRecord('takes', take.id);
    return { ok: false, reason: 'signature-changed' };
  }

  // Step 4: publish in one transaction.
  const ready: TakeRecord = {
    ...take,
    fileSize,
    sha256,
    state: 'ready'
  };
  try {
    await publishTake({
      take: ready,
      selection: input.selection,
      jobProgress: input.jobProgress
        ? {
            ...input.jobProgress,
            addCompletedSamples: take.sampleCount
          }
        : undefined
    });
  } catch (error) {
    await store.remove(take.opfsPath);
    await deleteRecord('takes', take.id);
    return { ok: false, reason: `publish failed: ${String(error)}` };
  }
  return { ok: true, take: ready };
}
