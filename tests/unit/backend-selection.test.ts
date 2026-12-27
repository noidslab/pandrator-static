import { describe, expect, it, vi } from 'vitest';
import { chooseInitialBackend, probeWebGpuAdapter } from '../../src/lib/tts/backend-selection';

const base = {
  preferDevice: 'webgpu' as const,
  hasNavigatorGpu: true,
  fp32WeightsStaged: true,
  probeAdapter: async () => ({})
};

describe('probeWebGpuAdapter', () => {
  it('requests the same high-performance adapter as the inference runtime', async () => {
    const adapter = {};
    const requestAdapter = vi.fn(async () => adapter);
    expect(await probeWebGpuAdapter({ requestAdapter })).toBe(adapter);
    expect(requestAdapter).toHaveBeenCalledWith({ powerPreference: 'high-performance' });
  });

  it('does not claim support when the API exists but no usable adapter does', async () => {
    expect(await probeWebGpuAdapter(undefined)).toBeNull();
    expect(await probeWebGpuAdapter({ requestAdapter: async () => null })).toBeNull();
    expect(
      await probeWebGpuAdapter({
        requestAdapter: async () => {
          throw new Error('blocked');
        }
      })
    ).toBeNull();
  });
});

describe('chooseInitialBackend decision table (M03.6 / M12)', () => {
  it('uses WebGPU when preferred, GPU present, weights staged, adapter healthy', async () => {
    const probe = vi.fn(async () => ({ name: 'adapter' }));
    const choice = await chooseInitialBackend({ ...base, probeAdapter: probe });
    expect(choice).toEqual({ device: 'webgpu', notes: [] });
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('forces WASM without a fallback note when WASM is explicitly preferred', async () => {
    const probe = vi.fn(async () => ({}));
    const choice = await chooseInitialBackend({
      ...base,
      preferDevice: 'wasm',
      probeAdapter: probe
    });
    expect(choice).toEqual({ device: 'wasm', notes: [] });
    // A forced choice is a preference, not a fallback: never probe the GPU.
    expect(probe).not.toHaveBeenCalled();
  });

  it('falls back with the generic note when navigator.gpu is missing', async () => {
    const choice = await chooseInitialBackend({ ...base, hasNavigatorGpu: false });
    expect(choice.device).toBe('wasm');
    expect(choice.notes).toEqual(['WebGPU is not available in this browser; using WASM']);
  });

  it('falls back with the staged-weights note and skips the probe entirely', async () => {
    const probe = vi.fn(async () => ({}));
    const choice = await chooseInitialBackend({
      ...base,
      fp32WeightsStaged: false,
      probeAdapter: probe
    });
    expect(choice.device).toBe('wasm');
    expect(choice.notes).toEqual(['fp32 WebGPU weights are not staged; using WASM']);
    expect(probe).not.toHaveBeenCalled();
  });

  it('falls back when the adapter probe returns null (poison-path prevention)', async () => {
    const choice = await chooseInitialBackend({ ...base, probeAdapter: async () => null });
    expect(choice.device).toBe('wasm');
    expect(choice.notes).toEqual(['WebGPU is not available (no GPU adapter); using WASM']);
  });

  it('falls back when the adapter probe rejects', async () => {
    const choice = await chooseInitialBackend({
      ...base,
      probeAdapter: async () => {
        throw new Error('adapter exploded');
      }
    });
    expect(choice.device).toBe('wasm');
    expect(choice.notes).toEqual(['WebGPU is not available (no GPU adapter); using WASM']);
  });

  it('keeps notes ordered: staged-weights note wins over the generic note', async () => {
    // fp32 missing → no probe; the generic note must NOT be appended.
    const choice = await chooseInitialBackend({ ...base, fp32WeightsStaged: false });
    expect(choice.notes).toHaveLength(1);
    expect(choice.notes[0]).toContain('not staged');
  });
});
