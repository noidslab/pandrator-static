/// <reference lib="webworker" />
/**
 * Runs Phonon's own worker, exactly as published, after preparing the browser
 * for it. In Firefox its GPU results are otherwise noticed so late that the GPU
 * is idle most of the time. Where the GPU has a clock, the figures Phonon reports
 * for each passage also get `gpuMs`, the time the GPU was calculating.
 */
import {
  parseStagedManifest,
  PHONON_MANIFEST_PATH,
  PHONON_ROOT
} from '../lib/assets/model-manifest';
import { serveSplitFiles } from '../lib/assets/split-files';
import { timeGpu } from '../lib/tts/webgpu/time-gpu.mjs';
import { wakeReadbacks, type GpuDevice } from '../lib/tts/webgpu/wake-readbacks.mjs';
import { assetRoot } from './asset-root';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

interface Adapter {
  features: ReadonlySet<string>;
  requestDevice(descriptor?: { requiredFeatures?: string[] }): Promise<GpuDevice>;
}
const { GPUAdapter } = self as { GPUAdapter?: { prototype: Adapter } };
const CLOCK = 'timestamp-query';
let gpuTime: { take: () => number } | null = null;

if (GPUAdapter) {
  const requestDevice = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (this: Adapter, descriptor = {}) {
    const timed = this.features.has(CLOCK);
    const device = await requestDevice.call(this, {
      ...descriptor,
      requiredFeatures: [...(descriptor.requiredFeatures ?? []), ...(timed ? [CLOCK] : [])]
    });
    if (timed) gpuTime = timeGpu(device);
    if (/Firefox\//.test(navigator.userAgent)) wakeReadbacks(device);
    return device;
  };
}

const post = ctx.postMessage.bind(ctx) as (message: unknown, transfer: Transferable[]) => void;
ctx.postMessage = (message: { type?: string; value?: { gpuMs?: number } }, transfer = []) => {
  // Every spoken passage ends in one result.
  if (gpuTime && message.type === 'result' && message.value) message.value.gpuMs = gpuTime.take();
  post(message, transfer as Transferable[]);
};

// The first message arrives while Phonon's worker is still loading: hold it back.
const early: MessageEvent[] = [];
const hold = (event: MessageEvent): void => {
  event.stopImmediatePropagation();
  early.push(event);
};
ctx.addEventListener('message', hold);

/** Phonon downloads its model itself, by the name of the whole file. */
async function findSplitFiles(): Promise<void> {
  const response = await fetch(`${assetRoot()}${PHONON_MANIFEST_PATH}`);
  if (!response.ok) throw new Error(`Phonon manifest missing (${response.status})`);
  const { files } = parseStagedManifest(await response.json());
  serveSplitFiles(files, `${assetRoot()}${PHONON_ROOT}`);
}

Promise.all([
  import(/* @vite-ignore */ `${assetRoot()}${PHONON_ROOT}runtime/worker.js`),
  findSplitFiles()
]).then(
  () => {
    ctx.removeEventListener('message', hold);
    for (const event of early) ctx.onmessage?.(event);
  },
  (error: unknown) => {
    // Thrown outside the promise, so whoever started this worker hears of it.
    setTimeout(() => {
      throw error;
    });
  }
);
