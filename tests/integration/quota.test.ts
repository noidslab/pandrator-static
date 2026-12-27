/**
 * M04.5 / M04.6 — storage estimate, persistence refusal as a normal outcome,
 * shortfall math, and quota-error detection (no retry loops anywhere).
 */
import { describe, expect, it } from 'vitest';
import {
  estimateStorage,
  isQuotaExceeded,
  spaceShortfall,
  QuotaExceededError
} from '../../src/lib/storage/quota';

describe('isQuotaExceeded', () => {
  it('detects DOMException-style quota errors', () => {
    expect(isQuotaExceeded({ name: 'QuotaExceededError', message: '' })).toBe(true);
    expect(isQuotaExceeded({ name: 'Error', code: 22, message: 'legacy' })).toBe(true);
    expect(isQuotaExceeded(new Error('storage quota exceeded'))).toBe(true);
  });

  it('does not flag unrelated errors', () => {
    expect(isQuotaExceeded(new Error('disk on fire'))).toBe(false);
    expect(isQuotaExceeded(null)).toBe(false);
    expect(isQuotaExceeded('quota')).toBe(false);
  });

  it('QuotaExceededError carries the name and optional cause', () => {
    const error = new QuotaExceededError(new Error('inner'));
    expect(error.name).toBe('QuotaExceededError');
    expect(error.cause).toBeInstanceOf(Error);
    expect(isQuotaExceeded(error)).toBe(true);
  });
});

describe('spaceShortfall (M04.6: required vs available)', () => {
  it('computes missing bytes from quota minus usage', () => {
    const shortfall = spaceShortfall(1000, { usageBytes: 600, quotaBytes: 1000 });
    expect(shortfall).toEqual({
      requiredBytes: 1000,
      availableBytes: 400,
      missingBytes: 600
    });
  });

  it('reports zero available when the estimate is missing', () => {
    const shortfall = spaceShortfall(1000, { usageBytes: null, quotaBytes: null });
    expect(shortfall.availableBytes).toBe(0);
    expect(shortfall.missingBytes).toBe(1000);
  });

  it('never reports negative available space', () => {
    const shortfall = spaceShortfall(10, { usageBytes: 5000, quotaBytes: 1000 });
    expect(shortfall.availableBytes).toBe(0);
    expect(shortfall.missingBytes).toBe(10);
  });
});

describe('estimateStorage', () => {
  it('degrades to unsupported without navigator.storage', async () => {
    const status = await estimateStorage();
    // Node exposes a navigator without the Storage API — a normal path that
    // must not throw (M04.5: handle refusal/absence normally).
    expect(status.persistence === 'unsupported' || status.persistence === 'granted').toBe(true);
    if (status.persistence === 'unsupported') {
      expect(status.usageBytes).toBeNull();
      expect(status.quotaBytes).toBeNull();
    }
  });
});
