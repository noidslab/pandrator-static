// Benchmark controls reuse the production shader transformations.
import { unrollConv } from '../../src/lib/tts/webgpu/kernels.mjs';
export { unrollConv };

export function installConvExperiment(expected) {
  const state = { enabled: false, replacedShaders: 0, selectedPasses: 0 };
  const modules = new WeakMap(),
    pipelines = new WeakMap();
  const createShader = GPUDevice.prototype.createShaderModule;
  GPUDevice.prototype.createShaderModule = function (descriptor) {
    const original = createShader.call(this, descriptor);
    if (descriptor.label === 'Conv2dMM' && descriptor.code === expected) {
      modules.set(original, createShader.call(this, { ...descriptor, code: unrollConv(expected) }));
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
    const alternate = state.enabled && pipelines.get(pipeline);
    if (alternate) state.selectedPasses++;
    return setPipeline.call(this, alternate || pipeline);
  };
  return state;
}
