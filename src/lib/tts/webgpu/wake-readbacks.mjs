/**
 * Firefox notices that a GPU result is ready only about every 100 ms. An empty
 * submission makes it look, so send one every few milliseconds while a result is
 * awaited. device.mjs does the same for ONNX Runtime's device.
 * Remove both when https://bugzilla.mozilla.org/show_bug.cgi?id=1870699 ships.
 */
const EVERY_MS = 4;
/** Bounds the work if the GPU stalls: two seconds without any result. */
const MAX_TICKS = 500;
const MAP_READ = 1;

/**
 * The part of a GPUDevice used here.
 * @typedef {{ mapAsync: (...args: any[]) => Promise<unknown> }} GpuBuffer
 * @typedef {{
 *   queue: { submit: (commands: object[]) => void },
 *   createBuffer: (descriptor: { size: number, usage: number }) => GpuBuffer
 * }} GpuDevice
 */

/** @param {GpuDevice} device */
export function wakeReadbacks(device) {
  let waiting = 0;
  let ticks = 0;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let timer;
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };
  const wake = () => {
    try {
      device.queue.submit([]);
    } catch {
      stop();
    }
    if (++ticks >= MAX_TICKS) stop();
  };
  const settled = () => {
    waiting -= 1;
    ticks = 0;
    if (waiting === 0) stop();
  };
  const createBuffer = device.createBuffer.bind(device);
  device.createBuffer = (descriptor) => {
    const buffer = createBuffer(descriptor);
    if (descriptor.usage & MAP_READ) {
      const map = buffer.mapAsync.bind(buffer);
      buffer.mapAsync = (...args) => {
        const pending = map(...args);
        waiting += 1;
        ticks = 0;
        timer ??= setInterval(wake, EVERY_MS);
        pending.then(settled, settled);
        return pending;
      };
    }
    return buffer;
  };
}
