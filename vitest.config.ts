import { defineConfig } from 'vitest/config';

/**
 * Default config for a bare `vitest` / `npx vitest run`: the fast unit suite.
 * Without this, vitest's default globs also pick up `tests/e2e/*.spec.ts`,
 * whose Playwright `test()` calls fail confusingly outside a Playwright run.
 *
 * Explicit configs remain the source of truth for CI:
 *   npm test  →  unit + wasm + integration (see package.json).
 */
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node'
  }
});
