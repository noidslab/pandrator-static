/**
 * Storage usage, persistence, and quota handling (M04.5, M04.6).
 *
 * Refusal of persistent storage is a normal outcome, not an error, and
 * nothing here may promise protection against explicit site-data deletion.
 * On exhaustion the caller must pause work and keep completed takes — the
 * helpers only report required vs available bytes; they never retry in a
 * loop.
 */

export class QuotaExceededError extends Error {
  constructor(cause?: unknown) {
    super('Storage quota exceeded');
    this.name = 'QuotaExceededError';
    if (cause !== undefined) this.cause = cause;
  }
}

export function isQuotaExceeded(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as Error & { code?: number };
  if (err.name === 'QuotaExceededError') return true;
  // Legacy DOM error code 22.
  if (err.code === 22) return true;
  return typeof err.message === 'string' && /quota/i.test(err.message);
}

export interface StorageStatus {
  usageBytes: number | null;
  quotaBytes: number | null;
  /** Observed grant state; 'prompt' = not yet requested or not yet granted. */
  persistence: 'granted' | 'prompt' | 'unsupported';
}

/**
 * Observes estimate + grant state. Never triggers a prompt — persistence is
 * only requested from an explicit user action (see requestPersistence).
 */
export async function estimateStorage(): Promise<StorageStatus> {
  const nav = globalThis.navigator as (Navigator & { storage?: StorageManager }) | undefined;
  let usageBytes: number | null = null;
  let quotaBytes: number | null = null;
  if (nav?.storage?.estimate) {
    try {
      const estimate = await nav.storage.estimate();
      usageBytes = estimate.usage ?? null;
      quotaBytes = estimate.quota ?? null;
    } catch {
      // Estimate is advisory; absence must not block work.
    }
  }
  let persistence: StorageStatus['persistence'] = 'unsupported';
  if (nav?.storage?.persisted) {
    try {
      persistence = (await nav.storage.persisted()) ? 'granted' : 'prompt';
    } catch {
      persistence = 'unsupported';
    }
  }
  return { usageBytes, quotaBytes, persistence };
}

export type PersistenceOutcome = 'granted' | 'prompt' | 'refused' | 'unsupported';

/**
 * M04.5 — persistence request, made once, when the user adds a book. Refusal (or prompt-without-
 * grant) is a normal outcome the UI must accept: continue working, suggest
 * exporting a backup, never retry in a loop.
 */
export async function requestPersistence(): Promise<PersistenceOutcome> {
  const nav = globalThis.navigator as (Navigator & { storage?: StorageManager }) | undefined;
  if (!nav?.storage?.persist) return 'unsupported';
  try {
    if (await nav.storage.persisted()) return 'granted';
    if (await nav.storage.persist()) return 'granted';
    // Prompt shown but not yet granted (engagement heuristics), or refused —
    // both are acceptable; callers surface guidance either way.
    return (await nav.storage.persisted()) ? 'granted' : 'prompt';
  } catch {
    return 'refused';
  }
}

export interface SpaceShortfall {
  requiredBytes: number;
  availableBytes: number;
  missingBytes: number;
}

/**
 * Required-vs-available for the UI on exhaustion (M04.6). Available is
 * conservatively quota minus usage when the estimate exists, else 0.
 */
export function spaceShortfall(
  requiredBytes: number,
  status: Pick<StorageStatus, 'usageBytes' | 'quotaBytes'>
): SpaceShortfall {
  const available =
    status.quotaBytes !== null ? Math.max(0, status.quotaBytes - (status.usageBytes ?? 0)) : 0;
  return {
    requiredBytes,
    availableBytes: available,
    missingBytes: Math.max(0, requiredBytes - available)
  };
}
