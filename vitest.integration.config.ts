import { defineConfig } from 'vitest/config';

/**
 * Integration tests: storage commit/recovery, backup round trip, quota
 * handling (M04+). fake-indexeddb provides IndexedDB in node (setup.ts).
 */
export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
    setupFiles: ['tests/integration/setup.ts'],
    passWithNoTests: false
  }
});
