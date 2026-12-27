// Tiny direct WebGPU probe: no ONNX model or runtime involved.
globalThis.onmessage = async () => {
  let device;
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    device = await adapter.requestDevice();
    const errors = [];
    device.addEventListener('uncapturederror', (e) => errors.push(String(e.error)));
    const runs = [];
    for (const size of [32, 808800]) {
      const expected = new Uint32Array(size / 4).fill(0x12345678);
      const source = device.createBuffer({
        size,
        usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
      });
      const target = device.createBuffer({
        size,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
      });
      device.queue.writeBuffer(source, 0, expected);
      await device.queue.onSubmittedWorkDone();
      // Reverse the order for the second round to expose ordering effects.
      for (let round = 0; round < 2; round++)
        for (const mode of round
          ? ['pump', 'concurrent-fence', 'fence-first', 'direct']
          : ['direct', 'fence-first', 'concurrent-fence', 'pump']) {
          const encoder = device.createCommandEncoder();
          encoder.copyBufferToBuffer(source, 0, target, 0, size);
          const before = performance.now();
          device.queue.submit([encoder.finish()]);
          let pumps = 0,
            timer;
          try {
            if (mode === 'fence-first') await device.queue.onSubmittedWorkDone();
            const pending = target.mapAsync(GPUMapMode.READ);
            if (mode === 'pump')
              timer = setInterval(() => {
                if (pumps >= 100) {
                  clearInterval(timer);
                  return;
                }
                pumps++;
                device.queue.submit([]);
              }, 4);
            if (mode === 'concurrent-fence')
              await Promise.all([pending, device.queue.onSubmittedWorkDone()]);
            else await pending;
            const elapsedMs = performance.now() - before;
            const values = new Uint32Array(target.getMappedRange());
            if (values.some((v) => v !== 0x12345678)) throw new Error('Readback content mismatch');
            target.unmap();
            runs.push({ size, round, mode, elapsedMs, pumps });
          } finally {
            clearInterval(timer);
          }
        }
      source.destroy();
      target.destroy();
    }
    if (errors.length) throw new Error(errors.join('\n'));
    globalThis.postMessage({
      done: true,
      runs,
      logs: [],
      adapter: { vendor: adapter.info?.vendor, architecture: adapter.info?.architecture },
      features: [...adapter.features]
    });
  } catch (error) {
    globalThis.postMessage({ error: String(error) });
  } finally {
    device?.destroy();
  }
};
