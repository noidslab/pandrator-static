import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO_ROOT = path.resolve(WEB_ROOT, 'python');

function run(script: string, args: string[] = []): { status: number; stderr: string } {
  try {
    const stdout = execFileSync('node', [path.join(WEB_ROOT, 'scripts', script), ...args], {
      cwd: WEB_ROOT,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
    return { status: 0, stderr: stdout };
  } catch (error) {
    const failure = error as { status?: number; stderr?: string };
    return { status: failure.status ?? 1, stderr: failure.stderr ?? '' };
  }
}

describe('packaging integrity (M02.2)', () => {
  it('pack-python --check passes against current sources', () => {
    const { status, stderr } = run('pack-python.mjs', ['--check']);
    expect(stderr).toContain('check passed');
    expect(status).toBe(0);
  });

  it('manifest hashes match the real source files', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(WEB_ROOT, 'public', 'python', 'MANIFEST.json'), 'utf8')
    ) as { sources: { path: string; sha256: string }[] };
    expect(manifest.sources.length).toBeGreaterThanOrEqual(9);
    for (const file of manifest.sources) {
      const sourceBytes = readFileSync(path.join(REPO_ROOT, file.path));
      const digest = createHash('sha256').update(sourceBytes).digest('hex');
      expect(digest, `hash drift for ${file.path}`).toBe(file.sha256);
    }
  });

  it('detects tampering with generated package content', () => {
    const generated = path.join(WEB_ROOT, 'public', 'python', 'pandrator-core.zip');
    const original = readFileSync(generated);
    try {
      writeFileSync(generated, Buffer.concat([original, Buffer.from('tampered')]));
      const { status, stderr } = run('pack-python.mjs', ['--check']);
      expect(status).not.toBe(0);
      expect(stderr).toContain('drifted');
    } finally {
      writeFileSync(generated, original);
    }
    const { status } = run('pack-python.mjs', ['--check']);
    expect(status).toBe(0);
  });

  it('stage-runtime-assets --check passes for the pinned interpreter', () => {
    const { status, stderr } = run('stage-runtime-assets.mjs', ['--check']);
    expect(stderr).toContain('check passed');
    expect(status).toBe(0);
  });

  it('fixture generator reproduces the committed EPUB bytes', () => {
    const fixtures = path.join(WEB_ROOT, 'tests', 'fixtures', 'build-fixtures.mjs');
    try {
      const stdout = execFileSync('node', [fixtures, '--verify'], {
        cwd: WEB_ROOT,
        encoding: 'utf8'
      });
      expect(stdout).toContain('verify passed');
    } catch (error) {
      const failure = error as { stderr?: string };
      expect.fail(`fixture verify failed: ${failure.stderr ?? error}`);
    }
  });
});
