/** Small deterministic workload; timings are observations, not CI thresholds. */
import assert from 'node:assert/strict';
import { groupBy } from '../../src/lib/util/group-by.ts';
const segments = Array.from({ length: 4000 }, (_, id) => ({ id, chapterId: String(id % 40) }));
let oldVisits = 0;
const before = performance.now();
const reference = segments.map(
  (segment) =>
    segments
      .filter((candidate) => {
        oldVisits++;
        return candidate.chapterId === segment.chapterId;
      })
      .at(-1).id === segment.id
);
const oldMs = performance.now() - before;
let indexedVisits = 0;
const after = performance.now();
const index = groupBy(segments, (segment) => {
  indexedVisits++;
  return segment.chapterId;
});
const indexed = segments.map((segment) => index.get(segment.chapterId).at(-1).id === segment.id);
const indexedMs = performance.now() - after;
assert.deepEqual(indexed, reference);
console.log(
  JSON.stringify(
    { segments: segments.length, oldMs, indexedMs, oldVisits, indexedVisits, sameResults: true },
    null,
    2
  )
);
