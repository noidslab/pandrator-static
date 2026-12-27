import { createHash } from 'node:crypto';

/** Hash each independent asset inventory into the shipped service worker.
 * @param {string} source
 * @param {{shell: string, model: string, supertonic: string, phonon: string, python: string, runtime: string}} inputs
 */
export function stampCacheVersions(source, inputs) {
  let output = source;
  for (const [group, input] of Object.entries(inputs)) {
    const marker =
      group === 'shell'
        ? '__PANDRATOR_SW_VERSION__'
        : `__PANDRATOR_${group.toUpperCase()}_VERSION__`;
    if (!source.includes(marker))
      throw new Error(`Missing service-worker version marker: ${group}`);
    const version = createHash('sha256').update(input).digest('hex').slice(0, 16);
    output = output.replaceAll(marker, version);
  }
  return output;
}
