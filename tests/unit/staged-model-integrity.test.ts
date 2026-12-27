import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { modelForVoice, runtimeForVoice } from '../../src/lib/jobs/manifest';
import { PHONON_VOICES, phononVoice } from '../../src/lib/tts/voices';

it('staging rejects corrupted cached bytes even if their local manifest was rewritten', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const config = `${root}public/models/kokoro/config.json`;
  const manifestPath = `${root}public/models/kokoro/MANIFEST.json`;
  const original = readFileSync(config);
  const originalManifest = readFileSync(manifestPath);
  const broken = Buffer.from('{"damaged":true}');
  try {
    const manifest = JSON.parse(originalManifest.toString());
    const entry = manifest.files.find((file: { path: string }) => file.path === 'config.json');
    entry.bytes = broken.length;
    entry.sha256 = createHash('sha256').update(broken).digest('hex');
    writeFileSync(config, broken);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    let errorOutput = '';
    try {
      execFileSync('node', ['scripts/stage-tts-assets.mjs', '--check'], {
        cwd: root,
        stdio: 'pipe'
      });
    } catch (error) {
      errorOutput = String((error as { stderr: Buffer }).stderr);
    }
    expect(errorOutput).toContain('differs from pinned upstream digest');
  } finally {
    writeFileSync(config, original);
    writeFileSync(manifestPath, originalManifest);
  }
});

it('Supertonic is staged exactly as pinned, with its licence, and identifies saved audio', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  execFileSync('node', ['scripts/stage-supertonic-assets.mjs', '--check'], { cwd: root });
  const lock = JSON.parse(readFileSync(`${root}scripts/supertonic-assets.lock.json`, 'utf8'));
  expect(Object.keys(lock.files)).toContain('LICENSE.txt');
  expect(modelForVoice('st_f1', { modelId: 'k', modelRevision: 'k' })).toEqual({
    modelId: lock.modelRepo,
    modelRevision: lock.revision
  });
});

it('Phonon is staged exactly as pinned, matches its voice list, and identifies saved audio', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  execFileSync('node', ['scripts/stage-phonon-assets.mjs', '--check'], { cwd: root });
  const lock = JSON.parse(readFileSync(`${root}scripts/phonon-assets.lock.json`, 'utf8'));
  const staged = Object.keys(lock.files).filter((path) => path.startsWith('voices/'));
  const offered = PHONON_VOICES.map(({ id }) => `voices/${phononVoice(id)}.safetensors`);
  expect(offered.sort()).toEqual(staged.sort());
  expect(Object.keys(lock.files)).toContain('LICENSE.txt');
  expect(modelForVoice('ph_hugh', { modelId: 'k', modelRevision: 'k' })).toEqual({
    modelId: lock.modelRepo,
    modelRevision: lock.revision
  });
  expect(runtimeForVoice('ph_hugh', 'webgpu').runtimeVersion).toBe(lock.runtime);
});
