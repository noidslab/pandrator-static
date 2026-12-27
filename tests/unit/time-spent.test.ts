import { expect, it } from 'vitest';
import type { GenerationProgress } from '../../src/lib/jobs/engine';
import { timeSpent } from '../../src/lib/jobs/time-spent';
import { timeGpu } from '../../src/lib/tts/webgpu/time-gpu.mjs';

type Throughput = NonNullable<GenerationProgress['throughput']>;

function shares(facts: Partial<Throughput>, elapsedMs = 1000): Record<string, number> {
  const throughput = { audioSeconds: 9, engineLoadMs: 0, gpuMs: null, workers: 1, ...facts };
  const progress = { elapsedMs, throughput } as GenerationProgress;
  return Object.fromEntries(
    timeSpent(progress).map(({ id, share }) => [id, Math.round(share * 100)])
  );
}

it('splits the time of a run into shares of the whole', () => {
  expect(shares({ synthesisMs: 700, gpuMs: 600, engineLoadMs: 100 })).toEqual({
    gpu: 60,
    around: 10,
    waiting: 20,
    loading: 10
  });
  // Without the GPU's clock, speaking is not split up.
  expect(shares({ synthesisMs: 900 })).toEqual({ gpu: 90, waiting: 10 });
  // Two workers have twice the time.
  expect(shares({ synthesisMs: 1000, workers: 2 })).toEqual({ gpu: 50, waiting: 50 });
  // Clocks that disagree a little never give more than the whole.
  expect(shares({ synthesisMs: 1010, gpuMs: 1020 })).toEqual({ gpu: 100 });
  expect(shares({ synthesisMs: 0, audioSeconds: 0 })).toEqual({});
});

it('adds up GPU time from the start and end of each pass', async () => {
  const passes: { timestampWrites?: { beginningOfPassWriteIndex: number } }[] = [];
  const device = {
    createQuerySet: () => ({}),
    createBuffer: () => ({
      mapAsync: async () => undefined,
      getMappedRange: () => new BigUint64Array([1_000_000n, 3_500_000n]).buffer,
      unmap: () => undefined
    }),
    createCommandEncoder: () => ({
      beginComputePass: (descriptor: (typeof passes)[number]) => passes.push(descriptor),
      resolveQuerySet: () => undefined,
      copyBufferToBuffer: () => undefined,
      finish: () => 'commands'
    })
  };
  const time = timeGpu(device);
  const record = (compute: boolean): void => {
    const encoder = device.createCommandEncoder();
    if (compute) encoder.beginComputePass({});
    expect(encoder.finish()).toBe('commands');
  };
  record(true);
  record(true);
  record(false);
  await new Promise((done) => setTimeout(done));
  expect(time.take()).toBe(5);
  expect(time.take()).toBe(0);
  expect(passes.map((pass) => pass.timestampWrites?.beginningOfPassWriteIndex)).toEqual([0, 2]);
});
