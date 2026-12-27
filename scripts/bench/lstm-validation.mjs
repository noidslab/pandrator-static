import { parallelLstm } from './lstm-kernel.mjs';
function buffer(device, data, usage) {
  const result = device.createBuffer({
    size: data.byteLength,
    usage: usage | GPUBufferUsage.COPY_DST
  });
  device.queue.writeBuffer(result, 0, data);
  return result;
}
// Deterministic synthetic inputs validate the exact captured shader interface,
// both directions, nonzero timesteps, and several matrix sizes against JS math.
export async function microcheck(source) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const device = await adapter.requestDevice({
    requiredFeatures: ['timestamp-query'],
    requiredLimits: { maxStorageBuffersPerShaderStage: 9 }
  });
  const errors = [];
  device.addEventListener('uncapturederror', (e) => errors.push(String(e.error)));
  const pipelines = await Promise.all(
    [source, parallelLstm(source)].map((code) =>
      device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module: device.createShaderModule({ code }), entryPoint: 'main' }
      })
    )
  );
  let seed = 19381;
  const random = (n, scale) =>
    Float32Array.from({ length: n }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed / 4294967296 - 0.5) * scale;
    });
  const results = [];
  for (const [I, H, dir] of [
    [512, 128, 0],
    [512, 256, 1],
    [256, 512, 0],
    [37, 33, 1]
  ]) {
    const B = 1,
      T = 4,
      t = 2,
      D = 2;
    const arrays = [
      random(T * B * I, 1),
      random(D * 4 * H * I, 0.1),
      random(D * 4 * H * H, 0.1),
      random(B * H, 1),
      random(B * H, 1),
      random(D * 8 * H, 0.1)
    ];
    const [x, w, r, h, c, b] = arrays;
    const reference = [new Float32Array(H), new Float32Array(H), new Float32Array(T * D * H)];
    const sigmoid = (v) => 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, v))));
    const tanh = (v) => Math.tanh(Math.max(-10, Math.min(10, v)));
    for (let j = 0; j < H; j++) {
      const gates = [];
      for (let g = 0; g < 4; g++) {
        let v = 0;
        for (let k = 0; k < I; k++) v += x[t * I + k] * w[(dir * 4 * H + g * H + j) * I + k];
        for (let k = 0; k < H; k++) v += h[k] * r[(dir * 4 * H + g * H + j) * H + k];
        gates.push(v + b[dir * 8 * H + g * H + j] + b[dir * 8 * H + (g + 4) * H + j]);
      }
      const cv = sigmoid(gates[2]) * c[j] + sigmoid(gates[0]) * tanh(gates[3]);
      const hv = sigmoid(gates[1]) * tanh(cv);
      reference[0][j] = hv;
      reference[1][j] = cv;
      reference[2][(t * D + dir) * H + j] = hv;
    }
    const inputs = arrays.map((a) => buffer(device, a, GPUBufferUsage.STORAGE));
    const uniform = buffer(
      device,
      new Uint32Array([B, I, H, dir, D, t, T, 0]),
      GPUBufferUsage.UNIFORM
    );
    const outputs = pipelines.map(() =>
      reference.map((a) =>
        buffer(device, new Float32Array(a.length), GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC)
      )
    );
    const groups = pipelines.map((p, i) =>
      device.createBindGroup({
        layout: p.getBindGroupLayout(0),
        entries: [...inputs, ...outputs[i], uniform].map((buf, binding) => ({
          binding,
          resource: { buffer: buf }
        }))
      })
    );
    const query = device.createQuerySet({ type: 'timestamp', count: 8 });
    const queryBuffer = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC
    });
    const readback = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
    // Untimed warmup of each pipeline followed by ABBA, 16 cells per timing.
    const encoder = device.createCommandEncoder();
    for (const variant of [0, 1]) {
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipelines[variant]);
      pass.setBindGroup(0, groups[variant]);
      pass.dispatchWorkgroups(variant ? Math.ceil(H / 256) * 256 : Math.ceil(H / 256));
      pass.end();
    }
    const order = [0, 1, 1, 0];
    for (let n = 0; n < order.length; n++) {
      const v = order[n];
      const pass = encoder.beginComputePass({
        timestampWrites: {
          querySet: query,
          beginningOfPassWriteIndex: n * 2,
          endOfPassWriteIndex: n * 2 + 1
        }
      });
      pass.setPipeline(pipelines[v]);
      pass.setBindGroup(0, groups[v]);
      for (let j = 0; j < 16; j++)
        pass.dispatchWorkgroups(v ? Math.ceil(H / 256) * 256 : Math.ceil(H / 256));
      pass.end();
    }
    encoder.resolveQuerySet(query, 0, 8, queryBuffer, 0);
    encoder.copyBufferToBuffer(queryBuffer, 0, readback, 0, 64);
    const dataReads = outputs.map((list) =>
      list.map((buf) => {
        const dest = device.createBuffer({
          size: buf.size,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
        });
        encoder.copyBufferToBuffer(buf, 0, dest, 0, buf.size);
        return dest;
      })
    );
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const times = new BigUint64Array(readback.getMappedRange());
    const timing = order.map((variant, n) => ({
      variant: variant ? 'parallel' : 'original',
      cellMs: Number(times[2 * n + 1] - times[2 * n]) / 1e6 / 16
    }));
    const maxError = [];
    const actual = [];
    for (let v = 0; v < 2; v++) {
      let error = 0;
      const parts = [];
      for (let j = 0; j < 3; j++) {
        const buf = dataReads[v][j];
        await buf.mapAsync(GPUMapMode.READ);
        const values = new Float32Array(buf.getMappedRange()).slice();
        parts.push(values);
        for (let k = 0; k < values.length; k++) {
          if (!Number.isFinite(values[k])) throw new Error('Non-finite cell');
          error = Math.max(error, Math.abs(values[k] - reference[j][k]));
        }
        buf.unmap();
        buf.destroy();
      }
      maxError.push(error);
      actual.push(parts);
    }
    let pairError = 0;
    for (let j = 0; j < 3; j++)
      for (let k = 0; k < actual[0][j].length; k++)
        pairError = Math.max(pairError, Math.abs(actual[0][j][k] - actual[1][j][k]));
    if (Math.max(...maxError) > 1e-5 || pairError > 1e-5)
      throw new Error(`Cell validation failed: ${maxError}; pair ${pairError}`);
    results.push({
      inputSize: I,
      hiddenSize: H,
      direction: dir,
      timestep: t,
      maxErrorVsCpu: maxError,
      maxErrorVsOriginal: pairError,
      timing
    });
    readback.unmap();
    for (const b of [...inputs, uniform, ...outputs.flat(), queryBuffer, readback]) b.destroy();
    query.destroy();
  }
  device.destroy();
  if (errors.length) throw new Error(errors.join('\n'));
  return results;
}
