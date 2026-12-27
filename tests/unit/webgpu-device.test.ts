import { afterEach, describe, expect, it, vi } from 'vitest';
import { optimizeDevice } from '../../src/lib/tts/webgpu/device.mjs';
import lstm from '../../src/lib/tts/webgpu/lstm-original.wgsl?raw';
import conv from '../../src/lib/tts/webgpu/conv-vector-original.wgsl?raw';

function fakeDevice() {
  const pass = {
    setPipeline: vi.fn((..._args: unknown[]) => {}),
    dispatchWorkgroups: vi.fn((..._args: unknown[]) => {}),
    dispatchWorkgroupsIndirect: vi.fn((..._args: unknown[]) => {})
  };
  const dispatch = pass.dispatchWorkgroups;
  const shader = vi.fn((descriptor: { code: string }) => ({ ...descriptor }));
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const mapping = new Promise<void>((a, b) => {
    resolve = a;
    reject = b;
  });
  const device = {
    limits: { maxComputeWorkgroupsPerDimension: 65535 },
    lost: new Promise(() => {}),
    destroy: vi.fn((..._args: unknown[]) => {}),
    queue: { submit: vi.fn((..._args: unknown[]) => {}) },
    createShaderModule: shader,
    createComputePipeline: vi.fn((..._args: unknown[]) => ({})),
    createComputePipelineAsync: vi.fn(async (..._args: unknown[]) => ({})),
    createCommandEncoder: () => ({ beginComputePass: () => pass }),
    createBuffer: (..._args: unknown[]) => ({ mapAsync: () => mapping })
  };
  return { device, shader, dispatch, resolve, reject };
}
afterEach(() => vi.useRealTimers());
describe('owned WebGPU optimization adapter', () => {
  it('only remaps dispatches using the exact known LSTM and pinned runtime', async () => {
    const { device, dispatch, shader } = fakeDevice();
    const stats = optimizeDevice(device, { version: '1.30.0' });
    const module = device.createShaderModule({ label: 'LstmCell', code: lstm } as never);
    expect(shader.mock.calls[0][0].code).toContain('partial: array');
    const pipeline = await device.createComputePipelineAsync({ compute: { module } } as never);
    const pass = device.createCommandEncoder().beginComputePass();
    pass.setPipeline(pipeline);
    pass.dispatchWorkgroups(2);
    expect(dispatch).toHaveBeenLastCalledWith(512, 1, 1);
    expect(() => pass.dispatchWorkgroups(1, 2)).toThrow('Unsupported');
    expect(() => pass.dispatchWorkgroupsIndirect({})).toThrow('Indirect');
    pass.setPipeline({});
    pass.dispatchWorkgroups(2);
    expect(dispatch).toHaveBeenLastCalledWith(2, 1, 1);
    expect(stats.lstmDispatches).toBe(1);
    const unknown = lstm + '\n';
    device.createShaderModule({ label: 'LstmCell', code: unknown } as never);
    expect(shader.mock.lastCall?.[0].code).toBe(unknown);
  });
  it('leaves upgraded runtime shaders unchanged and other devices untouched', () => {
    const a = fakeDevice(),
      b = fakeDevice();
    const original = b.device.createShaderModule;
    optimizeDevice(a.device, { version: '1.31.0', firefox: true });
    a.device.createShaderModule({ label: 'LstmCell', code: lstm } as never);
    expect(a.shader.mock.lastCall?.[0].code).toBe(lstm);
    expect(b.device.createShaderModule).toBe(original);
  });
  it('unrolls only the known Firefox convolution', () => {
    const { device, shader } = fakeDevice();
    optimizeDevice(device, { version: '1.30.0', firefox: true });
    device.createShaderModule({ label: 'Conv2dMM', code: conv } as never);
    expect(shader.mock.lastCall?.[0].code).toContain('let ACached3');
  });
  it.each(['resolve', 'reject', 'destroy', 'cap'] as const)(
    'bounds and clears Firefox readback work: %s',
    async (end) => {
      vi.useFakeTimers();
      const fake = fakeDevice();
      optimizeDevice(fake.device, { firefox: true });
      const result = fake.device
        .createBuffer({ usage: 1 } as never)
        .mapAsync()
        .catch(() => {});
      vi.advanceTimersByTime(8);
      expect(fake.device.queue.submit).toHaveBeenCalledTimes(2);
      if (end === 'resolve') fake.resolve();
      if (end === 'reject') fake.reject(new Error('mapping failed'));
      if (end === 'destroy') fake.device.destroy();
      if (end === 'cap') vi.advanceTimersByTime(3000);
      if (end === 'resolve' || end === 'reject') await result;
      const count = fake.device.queue.submit.mock.calls.length;
      vi.advanceTimersByTime(3000);
      expect(fake.device.queue.submit).toHaveBeenCalledTimes(count);
      expect(count).toBeLessThanOrEqual(500);
      expect(vi.getTimerCount()).toBe(0);
    }
  );
});
