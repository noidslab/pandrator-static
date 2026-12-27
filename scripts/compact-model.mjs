/**
 * Store an ONNX model's decoder weights at half precision (deterministic).
 *
 * Every large FP32 weight of the audio decoder is written as FP16 followed by
 * a standard `Cast` back to FP32. ONNX Runtime folds those casts while
 * loading, so inference — including the custom WebGPU shaders — still runs the
 * same FP32 graph. Only the download shrinks (325 MB to 218 MB). The text and
 * timing networks stay untouched because they are sensitive to rounding.
 *
 * This edits the protobuf wire format directly: ONNX fields that are not
 * rewritten are copied byte for byte, and no ONNX library is needed.
 */
const FLOAT = 1;
const FLOAT16 = 10;
const MIN_ELEMENTS = 256;
const MODEL_GRAPH = 7;
const GRAPH_NODE = 1;
const GRAPH_INITIALIZER = 5;

function readVarint(bytes, offset) {
  let value = 0;
  let scale = 1;
  let cursor = offset;
  for (;;) {
    const byte = bytes[cursor];
    cursor += 1;
    value += (byte & 0x7f) * scale;
    if (byte < 0x80) return [value, cursor];
    scale *= 128;
  }
}

function varint(value) {
  const out = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 128) | 0x80);
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
  return Buffer.from(out);
}

/** @returns {Generator<{ field: number, wire: number, value: number, raw: Buffer, body: Buffer }>} */
function* fields(bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const start = offset;
    let key;
    [key, offset] = readVarint(bytes, offset);
    const wire = key % 8;
    let value = 0;
    let bodyStart = offset;
    if (wire === 0) [value, offset] = readVarint(bytes, offset);
    else if (wire === 1) offset += 8;
    else if (wire === 5) offset += 4;
    else if (wire === 2) {
      [value, offset] = readVarint(bytes, offset);
      bodyStart = offset;
      offset += value;
    } else throw new Error(`Unsupported protobuf wire type ${wire}`);
    if (offset > bytes.length) throw new Error('Truncated ONNX model');
    yield {
      field: Math.floor(key / 8),
      wire,
      value,
      raw: bytes.subarray(start, offset),
      body: bytes.subarray(bodyStart, offset)
    };
  }
}

const numberField = (field, value) => Buffer.concat([varint(field * 8), varint(value)]);
const bytesField = (field, body) =>
  Buffer.concat([varint(field * 8 + 2), varint(body.length), Buffer.from(body)]);

/** IEEE half precision, round to nearest even; refuses values it cannot hold. */
export function toHalf(value) {
  const magnitude = Math.abs(value);
  const sign = value < 0 || Object.is(value, -0) ? 0x8000 : 0;
  if (!(magnitude < 65_520)) throw new Error(`Weight out of half-precision range: ${value}`);
  const exponent = magnitude < 2 ** -14 ? -14 : Math.floor(Math.log2(magnitude));
  const scaled = magnitude / 2 ** (exponent - 10);
  const floor = Math.floor(scaled);
  const rest = scaled - floor;
  const mantissa = rest > 0.5 || (rest === 0.5 && floor % 2 === 1) ? floor + 1 : floor;
  // Subnormals have no implicit bit; a carry moves cleanly into the exponent.
  return sign | (exponent === -14 ? mantissa : ((exponent + 14) << 10) + mantissa);
}

function compactTensor(body) {
  const kept = [];
  let name = '';
  let type = 0;
  let raw = null;
  for (const entry of fields(body)) {
    if (entry.field === 8) name = entry.body.toString('utf8');
    else if (entry.field === 2) type = entry.value;
    else if (entry.field === 9) raw = entry.body;
    else kept.push(entry.raw);
  }
  if (type !== FLOAT || !raw || raw.length < MIN_ELEMENTS * 4 || !name.includes('decoder')) {
    return null;
  }
  const half = Buffer.alloc(raw.length / 2);
  for (let i = 0; i < raw.length; i += 4) half.writeUInt16LE(toHalf(raw.readFloatLE(i)), i / 2);
  const stored = `${name}__f16`;
  const tensor = Buffer.concat([
    ...kept,
    numberField(2, FLOAT16),
    bytesField(8, Buffer.from(stored)),
    bytesField(9, half)
  ]);
  const toFloat = Buffer.concat([
    bytesField(1, Buffer.from('to')),
    numberField(3, FLOAT),
    numberField(20, 2)
  ]);
  const cast = Buffer.concat([
    bytesField(1, Buffer.from(stored)),
    bytesField(2, Buffer.from(name)),
    bytesField(3, Buffer.from(`${name}__f32`)),
    bytesField(4, Buffer.from('Cast')),
    bytesField(5, toFloat)
  ]);
  return { tensor, cast };
}

/** @param {Uint8Array} source @returns {Buffer} */
export function compactModel(source) {
  const bytes = Buffer.from(source.buffer, source.byteOffset, source.byteLength);
  return Buffer.concat(
    [...fields(bytes)].map((entry) => {
      if (entry.field !== MODEL_GRAPH) return entry.raw;
      const casts = [];
      const rest = [];
      for (const part of fields(entry.body)) {
        const compact = part.field === GRAPH_INITIALIZER ? compactTensor(part.body) : null;
        if (compact) {
          casts.push(bytesField(GRAPH_NODE, compact.cast));
          rest.push(bytesField(GRAPH_INITIALIZER, compact.tensor));
        } else rest.push(part.raw);
      }
      // Casts come first: ONNX nodes must be topologically ordered.
      return bytesField(MODEL_GRAPH, Buffer.concat([...casts, ...rest]));
    })
  );
}
