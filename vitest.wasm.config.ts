import { defineConfig } from 'vitest/config';

/**
 * WASM parity tests (M02.9): run the generated Python package under native
 * CPython and under Pyodide and compare against committed expectations.
 * Pyodide startup makes these the slowest unit-level tests.
 */
export default defineConfig({
  test: {
    include: ['tests/wasm/**/*.test.ts'],
    environment: 'node',
    testTimeout: 180_000,
    hookTimeout: 180_000,
    pool: 'forks',
    fileParallelism: false
  }
});
