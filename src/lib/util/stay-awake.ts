/**
 * Keep the computer from going to sleep while `work` runs.
 *
 * Browsers only allow this while the tab is visible, and drop it when the tab
 * is hidden, so it is asked for again each time the tab comes back.
 */
export async function stayAwake<T>(work: () => Promise<T>): Promise<T> {
  let lock: WakeLockSentinel | null = null;
  let finished = false;
  const request = async (): Promise<void> => {
    if (document.visibilityState !== 'visible') return;
    try {
      const next = await navigator.wakeLock.request('screen');
      if (finished) await next.release();
      else lock = next;
    } catch {
      // Not supported, or refused (for example on low battery): carry on without.
    }
  };
  const onVisible = (): void => void request();
  document.addEventListener('visibilitychange', onVisible);
  void request();
  try {
    return await work();
  } finally {
    finished = true;
    document.removeEventListener('visibilitychange', onVisible);
    void (lock as WakeLockSentinel | null)?.release().catch(() => undefined);
  }
}
