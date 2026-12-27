/**
 * Web Locks helpers (section 5: scheduling and ownership).
 *
 * One generation job at a time per origin (M06.2). Locks are acquired in a
 * fixed order (origin generation lock, then project lock) and held for the
 * full asynchronous operation. localStorage is never used as a lock.
 *
 * In node integration tests `navigator.locks` does not exist — helpers
 * degrade to "no lock held" / direct execution so recovery logic can run.
 */

export const GENERATION_LOCK = 'pandrator:generate';
export const BACKUP_LOCK = 'pandrator:backup';
export const EXPORT_LOCK = 'pandrator:export';

export function projectLockName(projectId: string): string {
  return `pandrator:project:${projectId}`;
}

interface LockInfo {
  name: string;
  mode: 'exclusive' | 'shared';
}

interface LockManagerLike {
  query(): Promise<{ held: LockInfo[]; pending: LockInfo[] }>;
  request<T>(
    name: string,
    options: { mode: 'exclusive' | 'shared'; ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<T>
  ): Promise<T>;
}

function locks(): LockManagerLike | null {
  const nav = globalThis.navigator as Navigator & { locks?: LockManagerLike };
  return nav?.locks ?? null;
}

/** True when some tab (including this one) currently holds the lock. */
export async function isLockHeld(name: string): Promise<boolean> {
  const manager = locks();
  if (!manager?.query) return false;
  try {
    const state = await manager.query();
    return state.held.some((info) => info.name === name);
  } catch {
    return false;
  }
}

/**
 * Run `fn` while holding an exclusive lock. Without Web Locks support the
 * function still runs (capability check surfaced the missing API at startup).
 */
export async function withExclusiveLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const manager = locks();
  if (!manager?.request) {
    return fn();
  }
  return manager.request(name, { mode: 'exclusive' }, () => fn());
}

export type TryLockResult<T> = { acquired: true; value: T } | { acquired: false };

/**
 * Fail-fast variant: if another tab/queue holds the lock, resolve without
 * running `fn` instead of waiting (used by generation start, M06.3).
 */
export async function tryExclusiveLock<T>(
  name: string,
  fn: () => Promise<T>
): Promise<TryLockResult<T>> {
  const manager = locks();
  if (!manager?.request) {
    return { acquired: true, value: await fn() };
  }
  let acquired = false;
  let value: T | undefined;
  await manager.request(name, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
    if (!lock) return;
    acquired = true;
    value = await fn();
  });
  return acquired ? { acquired: true, value: value as T } : { acquired: false };
}
