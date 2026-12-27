/**
 * Adds up how long the GPU itself worked, from its own clock, for a device whose
 * command encoders hold one compute pass each, as Phonon's do. The device needs
 * the `timestamp-query` feature.
 */
const SLOTS = 32;
const MAP_READ = 1;
const COPY_SRC = 4;
const COPY_DST = 8;
const QUERY_RESOLVE = 512;

/**
 * @param {any} device
 * @returns {{ take: () => number }} `take` gives the milliseconds since it was last asked.
 *   The newest pass or two may only show up the next time.
 */
export function timeGpu(device) {
  let nanoseconds = 0;
  let slot = 0;
  const createBuffer = device.createBuffer.bind(device);
  const times = device.createQuerySet({ type: 'timestamp', count: SLOTS * 2 });
  const resolved = createBuffer({ size: 16, usage: QUERY_RESOLVE | COPY_SRC });
  /** @type {any[]} */
  const free = [];
  const read = async (/** @type {any} */ buffer) => {
    try {
      await buffer.mapAsync(MAP_READ);
      const [start, end] = new BigUint64Array(buffer.getMappedRange());
      if (end > start) nanoseconds += Number(end - start);
      buffer.unmap();
      free.push(buffer);
    } catch {
      // The device is gone; so is the need for its figures.
    }
  };
  const createCommandEncoder = device.createCommandEncoder.bind(device);
  device.createCommandEncoder = (/** @type {any[]} */ ...args) => {
    const encoder = createCommandEncoder(...args);
    const beginComputePass = encoder.beginComputePass.bind(encoder);
    const finish = encoder.finish.bind(encoder);
    let first = -1;
    encoder.beginComputePass = (/** @type {object} */ descriptor = {}) => {
      if (first >= 0) return beginComputePass(descriptor);
      first = slot * 2;
      slot = (slot + 1) % SLOTS;
      return beginComputePass({
        ...descriptor,
        timestampWrites: {
          querySet: times,
          beginningOfPassWriteIndex: first,
          endOfPassWriteIndex: first + 1
        }
      });
    };
    encoder.finish = (/** @type {any[]} */ ...options) => {
      if (first < 0) return finish(...options);
      const buffer = free.pop() ?? createBuffer({ size: 16, usage: MAP_READ | COPY_DST });
      encoder.resolveQuerySet(times, first, 2, resolved, 0);
      encoder.copyBufferToBuffer(resolved, 0, buffer, 0, 16);
      const commands = finish(...options);
      // The caller submits in this same task; only then may the buffer be mapped.
      queueMicrotask(() => void read(buffer));
      return commands;
    };
    return encoder;
  };
  return {
    take() {
      const ms = nanoseconds / 1e6;
      nanoseconds = 0;
      return ms;
    }
  };
}
