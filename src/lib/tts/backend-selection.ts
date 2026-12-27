/**
 * Pre-flight backend decision (M03.6): pick WebGPU vs WASM before any model
 * code loads.
 *
 * The adapter probe exists to protect kokoro's module-level session-create
 * memo (`let R; R ??= first create`): a failed WebGPU attempt poisons that
 * promise, after which every WASM create re-throws the stale WebGPU error —
 * inside the worker the fallback could never recover (M03.6 poisoned-session
 * report). Probing first means the poisoned path is never entered.
 *
 * Kept free of `navigator`/worker globals so the decision table is unit
 * testable; the worker supplies the probe.
 */
import type { TtsBackend } from './protocol';

export interface WebGpuAccess {
  requestAdapter(options: { powerPreference: 'high-performance' }): Promise<unknown>;
}

/** Match the adapter preference used by the bundled Transformers.js runtime. */
export async function probeWebGpuAdapter(gpu: WebGpuAccess | undefined): Promise<unknown> {
  try {
    return (await gpu?.requestAdapter({ powerPreference: 'high-performance' })) ?? null;
  } catch {
    return null;
  }
}

export interface BackendChoice {
  device: TtsBackend;
  /** Human-readable reasons when the choice is a fallback, not a preference. */
  notes: string[];
}

export async function chooseInitialBackend(input: {
  preferDevice: TtsBackend;
  hasNavigatorGpu: boolean;
  fp32WeightsStaged: boolean;
  probeAdapter: () => Promise<unknown>;
}): Promise<BackendChoice> {
  const notes: string[] = [];
  let wantsWebgpu = input.preferDevice === 'webgpu' && input.hasNavigatorGpu;
  if (wantsWebgpu && !input.fp32WeightsStaged) {
    wantsWebgpu = false;
    notes.push('fp32 WebGPU weights are not staged; using WASM');
  }
  if (wantsWebgpu) {
    let adapter: unknown;
    try {
      adapter = await input.probeAdapter();
    } catch {
      adapter = null;
    }
    if (!adapter) {
      wantsWebgpu = false;
      notes.push('WebGPU is not available (no GPU adapter); using WASM');
    }
  }
  const device: TtsBackend = wantsWebgpu ? 'webgpu' : 'wasm';
  if (input.preferDevice === 'webgpu' && device === 'wasm' && notes.length === 0) {
    notes.push('WebGPU is not available in this browser; using WASM');
  }
  return { device, notes };
}
