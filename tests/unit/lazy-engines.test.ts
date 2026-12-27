/**
 * TextEngine laziness (M09.1): the text worker (and with it Pyodide and the
 * portable Python package) must not exist until the first import request.
 *
 * Node has no `Worker` global, so if either constructor or `dispose()`
 * eagerly spawned a worker this test would throw ReferenceError.
 */
import { describe, expect, it } from 'vitest';
import { TextEngine } from '../../src/lib/text/import';
import { TtsEngine } from '../../src/lib/tts/tts';

describe('lazy engine construction (M09.1)', () => {
  it('TextEngine construction and disposal touch no worker', () => {
    const engine = new TextEngine();
    engine.dispose(); // resolving pending entries on an empty engine is a no-op
    expect(true).toBe(true);
  });

  it('TtsEngine constructs without invoking its worker factory', () => {
    let factoryCalls = 0;
    const engine = new TtsEngine(() => {
      factoryCalls += 1;
      throw new Error('factory must not run during construction');
    });
    expect(factoryCalls).toBe(0);
    // cancel with no worker is a safe no-op (M09.5)
    expect(engine.cancelPending()).toEqual([]);
    expect(factoryCalls).toBe(0);
    engine.dispose();
    expect(factoryCalls).toBe(0);
  });
});
