/**
 * Capability probe for the static application (M01.4).
 *
 * Required capabilities block the workflow with a usable explanation;
 * optional capabilities only shape what the UI offers (for example WebGPU
 * changes inference speed, not availability).
 */
import { probeWebGpuAdapter, type WebGpuAccess } from './tts/backend-selection';

export interface CapabilityResult {
  id: string;
  label: string;
  required: boolean;
  ok: boolean;
  detail: string;
  /** What the user can do about a missing capability. */
  explanation: string;
}

async function probeOpfs(): Promise<boolean> {
  try {
    const storage = navigator.storage;
    if (!storage || typeof storage.getDirectory !== 'function') return false;
    await storage.getDirectory();
    return true;
  } catch {
    return false;
  }
}

function probeSecureContext(): boolean {
  return window.isSecureContext;
}

export async function runCapabilityCheck(): Promise<CapabilityResult[]> {
  const hasWorker = typeof Worker !== 'undefined';
  const indexedDbOk = await new Promise<boolean>((resolve) => {
    try {
      const request = indexedDB.open('capability-probe-v1');
      request.onsuccess = () => {
        request.result.close();
        indexedDB.deleteDatabase('capability-probe-v1');
        resolve(true);
      };
      request.onerror = () => resolve(false);
      request.onblocked = () => resolve(false);
    } catch {
      resolve(false);
    }
  });

  const opfsOk = await probeOpfs();
  const webLocksOk = typeof navigator !== 'undefined' && 'locks' in navigator;
  const wasmOk =
    typeof WebAssembly !== 'undefined' && typeof WebAssembly.instantiate === 'function';
  const gpuOk = Boolean(
    await probeWebGpuAdapter((navigator as Navigator & { gpu?: WebGpuAccess }).gpu)
  );
  const broadcastOk = typeof BroadcastChannel !== 'undefined';
  const savePickerOk = typeof window !== 'undefined' && 'showSaveFilePicker' in window;
  const wakeLockOk = typeof navigator !== 'undefined' && 'wakeLock' in navigator;

  const secure = probeSecureContext();

  return [
    {
      id: 'secure-context',
      label: 'Secure context (HTTPS or localhost)',
      required: true,
      ok: secure,
      detail: secure ? 'available' : 'page is not a secure context',
      explanation:
        'Open this application over HTTPS or from localhost. Browsers only expose workers, OPFS, and WebGPU inside a secure context.'
    },
    {
      id: 'web-worker',
      label: 'Web Workers',
      required: true,
      ok: hasWorker,
      detail: hasWorker ? 'available' : 'missing',
      explanation:
        'This browser does not expose Web Workers, which the application needs to keep text and speech work off the interface thread.'
    },
    {
      id: 'indexeddb',
      label: 'IndexedDB',
      required: true,
      ok: indexedDbOk,
      detail: indexedDbOk ? 'available' : 'missing or blocked',
      explanation:
        'IndexedDB stores project records and take selections. Enable site storage, or leave any private-browsing storage blocking for this site.'
    },
    {
      id: 'opfs',
      label: 'Origin Private File System (OPFS)',
      required: true,
      ok: opfsOk,
      detail: opfsOk ? 'available' : 'missing',
      explanation:
        'OPFS holds source files and generated audio. Update the browser, and avoid hardened privacy modes that disable the File System Access API.'
    },
    {
      id: 'web-locks',
      label: 'Web Locks',
      required: true,
      ok: webLocksOk,
      detail: webLocksOk ? 'available' : 'missing',
      explanation:
        'Web Locks prevent two tabs from generating the same project at once. Update the browser to a current desktop release.'
    },
    {
      id: 'wasm',
      label: 'WebAssembly',
      required: true,
      ok: wasmOk,
      detail: wasmOk ? 'available' : 'missing',
      explanation:
        'WebAssembly runs the portable text pipeline and speech model. Enable WebAssembly in the browser settings if it was disabled.'
    },
    {
      id: 'webgpu',
      label: 'WebGPU (optional, faster speech)',
      required: false,
      ok: gpuOk,
      detail: gpuOk
        ? 'adapter available — inference verified when speech runs'
        : 'no usable adapter — using WASM CPU inference',
      explanation:
        'Without WebGPU the application still synthesises speech on the CPU. A current Chrome or Edge on a machine with a GPU enables the fast path.'
    },
    {
      id: 'broadcast-channel',
      label: 'BroadcastChannel (optional, multi-tab progress)',
      required: false,
      ok: broadcastOk,
      detail: broadcastOk ? 'available' : 'missing',
      explanation: 'Other tabs cannot mirror live progress; single-tab use is unaffected.'
    },
    {
      id: 'save-file-picker',
      label: 'Save dialog (optional, direct export)',
      required: false,
      ok: savePickerOk,
      detail: savePickerOk ? 'available' : 'missing — downloads still work',
      explanation:
        'Without the File System Access save picker, exports download through the browser download manager.'
    },
    {
      id: 'wake-lock',
      label: 'Screen wake lock (optional)',
      required: false,
      ok: wakeLockOk,
      detail: wakeLockOk ? 'available' : 'missing',
      explanation: 'The screen may sleep during long generation; keep the device awake manually.'
    }
  ];
}

export function missingRequired(results: CapabilityResult[]): CapabilityResult[] {
  return results.filter((result) => result.required && !result.ok);
}
