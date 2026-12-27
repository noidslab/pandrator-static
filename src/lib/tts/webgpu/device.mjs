import lstmSource from './lstm-original.wgsl?raw';
import convSource from './conv-vector-original.wgsl?raw';
import { isKnownLstmSource, parallelLstm, unrollConv } from './kernels.mjs';

/** Decorate only our owned native device, never browser prototypes or vendor files. */
export function optimizeDevice(device, { firefox = false, version = '' } = {}) {
  const state = { lstmShaders: 0, convShaders: 0, lstmDispatches: 0, readbackSubmits: 0 };
  const modules = new WeakSet();
  const pipelines = new WeakSet();
  const compatible = version === '1.30.0';
  let stopped = false;
  const timers = new Set();
  const stop = () => {
    stopped = true;
    for (const timer of timers) clearInterval(timer);
    timers.clear();
  };
  device.lost.then(stop, stop);
  const destroy = device.destroy.bind(device);
  device.destroy = () => {
    stop();
    destroy();
  };
  const createShader = device.createShaderModule.bind(device);
  device.createShaderModule = (descriptor) => {
    let code = descriptor.code;
    const lstm =
      compatible && descriptor.label === 'LstmCell' && isKnownLstmSource(code, lstmSource);
    if (lstm) {
      code = parallelLstm(code);
      state.lstmShaders++;
    }
    if (compatible && firefox && descriptor.label === 'Conv2dMM' && code === convSource) {
      code = unrollConv(code);
      state.convShaders++;
    }
    const module = createShader({ ...descriptor, code });
    if (lstm) modules.add(module);
    return module;
  };
  for (const method of ['createComputePipeline', 'createComputePipelineAsync']) {
    const create = device[method].bind(device);
    device[method] = (descriptor) => {
      const result = create(descriptor);
      const track = (pipeline) => {
        if (modules.has(descriptor.compute.module)) pipelines.add(pipeline);
        return pipeline;
      };
      return method.endsWith('Async') ? result.then(track) : track(result);
    };
  }
  const createEncoder = device.createCommandEncoder.bind(device);
  device.createCommandEncoder = (...args) => {
    const encoder = createEncoder(...args);
    const begin = encoder.beginComputePass.bind(encoder);
    encoder.beginComputePass = (...args) => {
      const pass = begin(...args);
      let parallel = false;
      const set = pass.setPipeline.bind(pass);
      const dispatch = pass.dispatchWorkgroups.bind(pass);
      pass.setPipeline = (pipeline) => {
        parallel = pipelines.has(pipeline);
        return set(pipeline);
      };
      pass.dispatchWorkgroups = (x, y = 1, z = 1) => {
        if (parallel) {
          if (y !== 1 || z !== 1 || x * 256 > device.limits.maxComputeWorkgroupsPerDimension)
            throw new Error('Unsupported optimized LSTM dispatch');
          state.lstmDispatches++;
          x *= 256;
        }
        return dispatch(x, y, z);
      };
      const indirect = pass.dispatchWorkgroupsIndirect.bind(pass);
      pass.dispatchWorkgroupsIndirect = (...args) => {
        if (parallel) throw new Error('Indirect optimized LSTM dispatch is unsupported');
        return indirect(...args);
      };
      return pass;
    };
    return encoder;
  };
  // Firefox polls mappings at ~100ms. Empty submissions wake its poller.
  // Remove when https://bugzilla.mozilla.org/show_bug.cgi?id=1870699 ships.
  const createBuffer = device.createBuffer.bind(device);
  device.createBuffer = (descriptor) => {
    const buffer = createBuffer(descriptor);
    if (firefox && descriptor.usage & 1) {
      // GPUBufferUsage.MAP_READ
      const map = buffer.mapAsync.bind(buffer);
      buffer.mapAsync = (...args) => {
        const pending = map(...args);
        if (stopped) return pending;
        let ticks = 0;
        const clear = () => {
          clearInterval(timer);
          timers.delete(timer);
        };
        const timer = setInterval(() => {
          try {
            device.queue.submit([]);
            state.readbackSubmits++;
          } catch {
            clear();
          }
          if (++ticks >= 500) clear(); // Bound work even if the device stalls.
        }, 4);
        timers.add(timer);
        return pending.finally(clear);
      };
    }
    return buffer;
  };
  return state;
}

export async function createOptimizedDevice(gpu, version, firefox) {
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter available');
  // Match ORT's native WebGPU EP limit negotiation; default limits are too small.
  const limits = [
    'maxBindGroups',
    'maxStorageBuffersPerShaderStage',
    'maxStorageBufferBindingSize',
    'maxBufferSize',
    'maxComputeWorkgroupStorageSize',
    'maxComputeInvocationsPerWorkgroup',
    'maxComputeWorkgroupSizeX',
    'maxComputeWorkgroupSizeY',
    'maxComputeWorkgroupSizeZ',
    'maxComputeWorkgroupsPerDimension'
  ];
  const device = await adapter.requestDevice({
    requiredFeatures: ['shader-f16', 'subgroups'].filter((name) => adapter.features.has(name)),
    requiredLimits: Object.fromEntries(limits.map((name) => [name, adapter.limits[name]]))
  });
  try {
    const stats = optimizeDevice(device, { version, firefox });
    return { device, stats };
  } catch (error) {
    device.destroy();
    throw error;
  }
}
