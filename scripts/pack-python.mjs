#!/usr/bin/env node
// Keep the npm entry point; Python's standard library writes the deterministic ZIP.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

execFileSync(
  process.env.PYTHON ?? 'python3',
  [fileURLToPath(new URL('./pack-python.py', import.meta.url)), ...process.argv.slice(2)],
  { stdio: 'inherit' }
);
