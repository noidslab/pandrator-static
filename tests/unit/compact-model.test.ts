import { expect, it } from 'vitest';
import { compactModel, toHalf } from '../../scripts/compact-model.mjs';

it('rounds weights to half precision exactly', () => {
  expect([0, -0, 1, -1.5, 65504, 6e-8, 2.98e-8, 0.1, 1.9999].map((value) => toHalf(value))).toEqual(
    [0, 0x8000, 0x3c00, 0xbe00, 0x7bff, 1, 0, 0x2e66, 0x4000]
  );
  expect(() => toHalf(70_000)).toThrow('range');
  expect(() => toHalf(Number.NaN)).toThrow('range');
});

it('rewrites only large decoder weights and copies everything else', () => {
  const field = (id: number, body: number[] | Buffer) => {
    const bytes = Buffer.from(body);
    const size =
      bytes.length < 128 ? [bytes.length] : [(bytes.length % 128) | 128, bytes.length >> 7];
    return Buffer.concat([Buffer.from([id * 8 + 2, ...size]), bytes]);
  };
  const tensor = (name: string, count: number) =>
    field(
      5,
      Buffer.concat([
        Buffer.from([2 * 8, 1]),
        field(8, Buffer.from(name)),
        field(9, Buffer.from(new Float32Array(count).fill(0.5).buffer))
      ])
    );
  const small = tensor('decoder.bias', 4);
  const other = tensor('bert.weight', 300);
  const model = (...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    return field(7, body);
  };
  const untouched = model(small, other);
  expect(compactModel(untouched).equals(untouched)).toBe(true);
  const output = compactModel(model(small, other, tensor('decoder.weight', 300)));
  expect(output.includes(small)).toBe(true);
  expect(output.includes(other)).toBe(true);
  expect(output.includes('decoder.weight__f16')).toBe(true);
  expect(output.includes('Cast')).toBe(true);
  expect(output.length).toBeLessThan(model(small, other, tensor('decoder.weight', 300)).length);
});
