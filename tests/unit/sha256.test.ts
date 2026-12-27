/**
 * Incremental SHA-256 vs known vectors and vs WebCrypto (bounded-read
 * hashing requirement from section 5).
 */
import { describe, expect, it } from 'vitest';
import { Sha256, sha256Blob, sha256Hex } from '../../src/lib/util/sha256';

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe('Sha256', () => {
  it('matches FIPS 180-4 known vectors', () => {
    expect(sha256Hex(new Uint8Array(0))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
    expect(sha256Hex(utf8('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    // 56-byte message forces the two-block padding path.
    expect(sha256Hex(utf8('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
    );
  });

  it('is insensitive to chunking (incremental updates)', () => {
    const message = utf8('The quick brown fox jumps over the lazy dog. '.repeat(97));
    const oneShot = sha256Hex(message);
    const bytewise = new Sha256();
    for (const byte of message) bytewise.update(new Uint8Array([byte]));
    expect(bytewise.digestHex()).toBe(oneShot);
    const oddChunks = new Sha256();
    for (let i = 0; i < message.length; i += 7) {
      oddChunks.update(message.subarray(i, i + 7));
    }
    expect(oddChunks.digestHex()).toBe(oneShot);
  });

  it('agrees with WebCrypto on random inputs', async () => {
    for (let i = 0; i < 8; i += 1) {
      const length = 1 + ((i * 7919) % 300_000);
      const data = new Uint8Array(length);
      for (let j = 0; j < length; j += 1) data[j] = (i * 31 + j * 17) & 0xff;
      const subtle = await crypto.subtle.digest('SHA-256', data as BufferSource);
      const reference = [...new Uint8Array(subtle)]
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      expect(sha256Hex(data)).toBe(reference);
    }
  });

  it('sha256Blob reads in bounded slices and matches one-shot hashing', async () => {
    const data = new Uint8Array(5 * 1024 * 1024 + 123);
    for (let i = 0; i < data.length; i += 1) data[i] = (i * 131 + 41) & 0xff;
    const blob = new Blob([data as unknown as BlobPart]);
    expect(await sha256Blob(blob, 64 * 1024)).toBe(sha256Hex(data));
    expect(await sha256Blob(blob)).toBe(sha256Hex(data));
  });

  it('rejects use after digest', () => {
    const hasher = new Sha256().update(utf8('x'));
    hasher.digestHex();
    expect(() => hasher.digestHex()).toThrow(/twice/);
    expect(() => hasher.update(utf8('y'))).toThrow(/after digest/);
  });
});
