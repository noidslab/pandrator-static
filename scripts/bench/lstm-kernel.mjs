// Benchmark controls reuse the production shader transformations.
import { parallelLstm, isKnownLstmSource } from '../../src/lib/tts/webgpu/kernels.mjs';
export { parallelLstm, isKnownLstmSource };

export function installLstmExperiment(expectedSource) {
  const modules = new WeakMap();
  const pipelines = new WeakMap();
  const passes = new WeakMap();
  const state = { enabled: false, replacedShaders: 0, candidateDispatches: 0 };
  const createShader = GPUDevice.prototype.createShaderModule;
  GPUDevice.prototype.createShaderModule = function (descriptor) {
    const original = createShader.call(this, descriptor);
    if (descriptor.label === 'LstmCell') {
      if (!isKnownLstmSource(descriptor.code, expectedSource)) {
        console.warn('LSTM_SHADER_MISMATCH ' + descriptor.code);
        throw new Error('LSTM shader differs from captured fixture');
      }
      modules.set(
        original,
        createShader.call(this, { ...descriptor, code: parallelLstm(descriptor.code) })
      );
      state.replacedShaders++;
    }
    return original;
  };
  for (const method of ['createComputePipeline', 'createComputePipelineAsync']) {
    const create = GPUDevice.prototype[method];
    GPUDevice.prototype[method] = function (descriptor) {
      const alternate = modules.get(descriptor.compute.module);
      const original = create.call(this, descriptor);
      if (!alternate) return original;
      const candidate = create.call(this, {
        ...descriptor,
        compute: { ...descriptor.compute, module: alternate }
      });
      if (method.endsWith('Async'))
        return Promise.all([original, candidate]).then(([a, b]) => {
          pipelines.set(a, b);
          return a;
        });
      pipelines.set(original, candidate);
      return original;
    };
  }
  const setPipeline = GPUComputePassEncoder.prototype.setPipeline;
  GPUComputePassEncoder.prototype.setPipeline = function (pipeline) {
    const candidate = state.enabled && pipelines.get(pipeline);
    passes.set(this, !!candidate);
    return setPipeline.call(this, candidate || pipeline);
  };
  const dispatch = GPUComputePassEncoder.prototype.dispatchWorkgroups;
  GPUComputePassEncoder.prototype.dispatchWorkgroups = function (x, y = 1, z = 1) {
    if (passes.get(this)) {
      if (y !== 1 || z !== 1 || x * 256 > 65535)
        throw new Error('Unsupported experimental LSTM dispatch');
      state.candidateDispatches++;
      return dispatch.call(this, x * 256, y, z);
    }
    return dispatch.call(this, x, y, z);
  };
  return state;
}
