/**
 * Take selection helpers (M07).
 *
 * A selection always points at exactly one take. Acknowledging a signature
 * mismatch is an explicit, recorded user action (M07.5); switching the
 * selection clears any prior acknowledgement.
 */
import { putRecord, selectionFor } from './db';
import type { TakeRecord, TakeSelectionRecord } from './types';

/**
 * The selected take is stale when its request signature differs from the
 * segment's current desired signature (segment text, pronunciation, voice,
 * speed, quality, or model changed since it was synthesized).
 */
export function isTakeStale(take: TakeRecord, desiredSignature: string): boolean {
  return take.requestSignature !== desiredSignature;
}

export async function selectTake(input: {
  projectId: string;
  segmentId: string;
  takeId: string;
}): Promise<TakeSelectionRecord> {
  const selection: TakeSelectionRecord = {
    projectId: input.projectId,
    segmentId: input.segmentId,
    takeId: input.takeId,
    selectedAt: Date.now()
  };
  await putRecord('selections', selection);
  return selection;
}

/** M07.5 — keep the current take despite a stale signature. */
export async function acknowledgeTakeMismatch(
  segmentId: string
): Promise<TakeSelectionRecord | undefined> {
  const current = await selectionFor(segmentId);
  if (!current) return undefined;
  const next: TakeSelectionRecord = { ...current, mismatchAcknowledged: true };
  await putRecord('selections', next);
  return next;
}
