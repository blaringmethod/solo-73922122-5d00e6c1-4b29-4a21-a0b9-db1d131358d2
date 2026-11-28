import test from 'node:test';
import assert from 'node:assert/strict';

import {
  addNotchAtDistance,
  cloneStateShallowPolylines,
  compilePolyline,
  createSampleState,
  formatMm,
  getAllNotchDistances,
  lockNotchPair,
  mapAcross,
  nearestDistance,
  nearestProjection,
  parsePolylineText,
  pointAtDistance,
  updateAlignment,
  validateDoc,
} from '../public/core.js';

function simpleState() {
  return {
    version: 1,
    seq: 1,
    polylines: {
      A: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      B: [{ x: 0, y: 10 }, { x: 80, y: 10 }],
    },
    alignments: [
      { id: 'P1', label: 'P1', a: 40, b: 32, locked: false, kind: 'manual' },
    ],
    notches: [],
  };
}

test('sample document is internally valid', () => {
  const result = validateDoc(createSampleState());
  assert.equal(result.ok, true, result.error?.message);
});

test('parse polyline text accepts comma and newline coordinates', () => {
  const parsed = parsePolylineText('0, 0\n40,-5\n80 ,0');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.points[1], { x: 40, y: -5 });
  assert.equal(parsePolylineText('0,0\n1').ok, false);
});

test('arc table and nearest projection return millimetres from start', () => {
  const poly = compilePolyline([{ x: 0, y: 0 }, { x: 30, y: 40 }, { x: 60, y: 40 }]);
  assert.equal(poly.total, 80);
  assert.equal(nearestDistance(poly, 35, 55), 55);
  assert.equal(nearestDistance(poly, 60, 40), 80);
});

test('notch on A maps by arc ratio inside alignment segment', () => {
  const state = simpleState();
  const result = addNotchAtDistance(state, 'A', 20);
  assert.equal(result.ok, true, result.error?.message);
  const distances = getAllNotchDistances(result.state)[0].distances;
  assert.equal(distances.a, 20);
  assert.equal(formatMm(distances.b), '16.00');
});

test('notch on B maps back to A by the same segment ratio', () => {
  const result = addNotchAtDistance(simpleState(), 'B', 16);
  assert.equal(result.ok, true);
  const distances = getAllNotchDistances(result.state)[0].distances;
  assert.equal(distances.b, 16);
  assert.equal(distances.a, 20);
});

test('alignment adjustment keeps manual click fixed and recomputes only mate', () => {
  let result = addNotchAtDistance(simpleState(), 'A', 20);
  assert.equal(result.ok, true);
  const before = result.state;
  assert.equal(formatMm(getAllNotchDistances(before)[0].distances.b), '16.00');

  const adjusted = updateAlignment(before, 'P1', { a: 50 });
  assert.equal(adjusted.ok, true, adjusted.error?.message);
  const distances = getAllNotchDistances(adjusted.state)[0].distances;
  assert.equal(distances.a, 20, 'manual arc position must not move');
  assert.equal(distances.b, 12.8, 'mate uses 20/50 of first paired segment');
});

test('locked pair becomes immovable alignment point and survives later adjustment', () => {
  let added = addNotchAtDistance(simpleState(), 'A', 70);
  assert.equal(added.ok, true);
  const notchId = added.notchId;

  let locked = lockNotchPair(added.state, notchId);
  assert.equal(locked.ok, true, locked.error?.message);
  const lockedAlignment = locked.state.alignments.find((p) => p.notchId === notchId);
  assert.ok(lockedAlignment);
  assert.equal(lockedAlignment.locked, true);
  assert.equal(lockedAlignment.a, 70);
  assert.equal(lockedAlignment.b, 56);

  const moveLocked = updateAlignment(locked.state, lockedAlignment.id, { a: 71 });
  assert.equal(moveLocked.ok, false);
  assert.equal(moveLocked.error.code, 'ALIGNMENT_LOCKED');
  assert.equal(moveLocked.state, locked.state, 'failed update must return prior state reference');

  const moveP1 = updateAlignment(locked.state, 'P1', { a: 45, b: 32 });
  assert.equal(moveP1.ok, true, moveP1.error?.message);
  const stillLocked = moveP1.state.alignments.find((p) => p.id === lockedAlignment.id);
  assert.equal(stillLocked.a, 70);
  assert.equal(stillLocked.b, 56);
});

test('crossing alignment edit is rejected and previous state is preserved', () => {
  let added = addNotchAtDistance(simpleState(), 'A', 70);
  let locked = lockNotchPair(added.state, added.notchId);
  const lockedId = locked.state.alignments.find((p) => p.kind === 'locked-notch').id;

  // Move P1 beyond the locked A coordinate while B remains before locked B.
  const bad = updateAlignment(locked.state, 'P1', { a: 80 });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'ALIGNMENT_CROSSING');
  assert.equal(bad.state, locked.state);
  assert.equal(bad.state.alignments.find((p) => p.id === 'P1').a, 40);
  assert.ok(bad.state.alignments.find((p) => p.id === lockedId).locked);
});

test('coincident alignment edit is rejected', () => {
  let added = addNotchAtDistance(simpleState(), 'A', 70);
  let locked = lockNotchPair(added.state, added.notchId);
  const bad = updateAlignment(locked.state, 'P1', { b: 56 });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'ALIGNMENT_COINCIDENT');
  assert.equal(bad.state, locked.state);
});

test('same-side notches under 3 mm are rejected without changing document', () => {
  const state = simpleState();
  const first = addNotchAtDistance(state, 'A', 20);
  assert.equal(first.ok, true);
  const tooClose = addNotchAtDistance(first.state, 'A', 22.5);
  assert.equal(tooClose.ok, false);
  assert.equal(tooClose.error.code, 'NOTCH_TOO_CLOSE');
  assert.equal(tooClose.state, first.state);
  assert.equal(tooClose.state.notches.length, 1);
});

test('exactly 3 mm gap is allowed when both sides satisfy spacing', () => {
  const state = {
    ...simpleState(),
    polylines: {
      A: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      B: [{ x: 0, y: 20 }, { x: 100, y: 20 }],
    },
    alignments: [],
  };
  const first = addNotchAtDistance(state, 'A', 20);
  const exact = addNotchAtDistance(first.state, 'A', 23);
  assert.equal(exact.ok, true, exact.error?.message);
  assert.equal(exact.state.notches.length, 2);
});

test('mapAcross clamps endpoint positions to paired endpoints', () => {
  const state = simpleState();
  assert.equal(mapAcross(state, 'A', 0).distance, 0);
  assert.equal(mapAcross(state, 'A', 100).distance, 80);
});

test('nearest projection tie resolves to the segment met first from the start end', () => {
  // Symmetric V: segment 0 (0,0)->(10,10) and segment 1 (10,10)->(20,0) are
  // equally long. Point (10,14) sits on the symmetry axis, so its squared
  // distance to both segments is identical (16); the strict metric comparison
  // must keep segment 0, the first one met from the stitch-start end.
  const poly = compilePolyline([
    { x: 0, y: 0 },
    { x: 10, y: 10 },
    { x: 20, y: 0 },
  ]);
  const projection = nearestProjection(poly, 10, 14);
  assert.equal(projection.segmentIndex, 0);
  // Projection foot is the shared apex (10,10) at arc distance sqrt(200).
  assert.ok(Math.abs(projection.distance - Math.hypot(10, 10)) < 1e-9);
  assert.equal(nearestDistance(poly, 10, 14), projection.distance);

  // An asymmetric point closer to segment 1 still picks the genuinely closer one.
  const closerToSecond = nearestProjection(poly, 19, 0);
  assert.equal(closerToSecond.segmentIndex, 1);
});

test('compilePolyline caches geometry by array identity and carries drawing data', () => {
  const points = [{ x: 0, y: 0 }, { x: 30, y: 40 }, { x: 60, y: 40 }];
  const first = compilePolyline(points);
  const second = compilePolyline(points);
  assert.equal(second, first, 'unchanged points array must reuse the cached compilation');
  assert.equal(second.outlinePath, 'M 0.000 0.000 L 30.000 40.000 L 60.000 40.000');
  assert.match(second.vertexPath, /^M 0\.000 0\.000 m -1\.150 0 a/);
  // One sub-path per vertex in the combined marker path.
  assert.equal(second.vertexPath.match(/M /g).length, points.length);
  assert.deepEqual(second.bounds, { minX: 0, maxX: 60, minY: 0, maxY: 40 });

  // Replacing the polyline with a new array recompiles (cache miss once).
  const replaced = compilePolyline(points.map((p) => ({ x: p.x, y: p.y + 5 })));
  assert.notEqual(replaced, first);
  assert.equal(replaced.bounds.minY, 5);
});

test('pointAtDistance binary search stays exact on a 20k-segment polyline', () => {
  const pointCount = 20001;
  const dense = [];
  for (let i = 0; i < pointCount; i += 1) {
    dense.push({ x: i * 1.5, y: Math.sin(i / 97) * 3 });
  }
  const poly = compilePolyline(dense);
  assert.equal(poly.segmentLengths.length, pointCount - 1);

  // Endpoints clamp correctly.
  assert.equal(pointAtDistance(poly, 0).segmentIndex, 0);
  const endHit = pointAtDistance(poly, poly.total);
  assert.equal(endHit.segmentIndex, poly.segmentLengths.length - 1);
  assert.equal(endHit.ratio, 1);

  // Every exact vertex cumulative distance resolves to the right segment.
  for (let i = 1; i < poly.cumulative.length - 1; i += 997) {
    const hit = pointAtDistance(poly, poly.cumulative[i]);
    const point = dense[i];
    assert.ok(Math.abs(hit.x - point.x) < 1e-9 && Math.abs(hit.y - point.y) < 1e-9);
    assert.ok(hit.segmentIndex === i || hit.segmentIndex === i - 1, 'vertex lands on an adjacent segment');
  }

  // Interior samples are monotonic in x and stay on the polyline.
  let previousX = -Infinity;
  for (let k = 1; k <= 50; k += 1) {
    const d = (poly.total * k) / 51;
    const hit = pointAtDistance(poly, d);
    assert.ok(hit.distance >= 0 && hit.distance <= poly.total);
    assert.ok(hit.x >= previousX);
    previousX = hit.x;
  }
});

test('transaction clones share immutable polyline arrays but isolate mutable state', () => {
  const previous = createSampleState();
  const cloned = cloneStateShallowPolylines(previous);
  assert.equal(cloned.polylines.A, previous.polylines.A);
  assert.equal(cloned.polylines.B, previous.polylines.B);
  assert.notEqual(cloned.notches, previous.notches);
  assert.notEqual(cloned.alignments, previous.alignments);
  assert.notEqual(cloned.counters, previous.counters);

  const result = addNotchAtDistance(previous, 'A', 20);
  assert.equal(result.ok, true, result.error?.message);
  assert.equal(result.state.polylines.A, previous.polylines.A, 'committed state shares the same geometry array');
  assert.notEqual(result.state.notches, previous.notches);
  assert.equal(previous.notches.length, 0, 'rejected/previous state stays isolated from the commit');
});
