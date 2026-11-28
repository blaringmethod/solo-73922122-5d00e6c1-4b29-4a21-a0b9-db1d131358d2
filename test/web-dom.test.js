import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getAllNotchDistances, pointAtDistance, compiledEdges } from '../public/core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const htmlPath = path.join(__dirname, '..', 'public', 'index.html');

let dom;
let window;
let document;
let app;

test.before(async () => {
  dom = await JSDOM.fromFile(htmlPath, {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  window = dom.window;
  document = window.document;

  globalThis.window = window;
  globalThis.document = document;
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.SVGElement = window.SVGElement;
  globalThis.Node = window.Node;
  globalThis.Event = window.Event;
  globalThis.MouseEvent = window.MouseEvent;

  await import('../public/app.js');
  app = window.__patternApp;
  assert.ok(app, 'app should expose integration hook after initialization');

  const svg = document.querySelector('#pattern-svg');
  svg.createSVGPoint = () => ({
    x: 0,
    y: 0,
    matrixTransform() {
      return { x: this.x, y: this.y };
    },
  });
  svg.getScreenCTM = () => ({ inverse: () => ({}) });
});

test.after(() => {
  delete globalThis.window;
  delete globalThis.document;
  dom?.window.close();
});

function clickEdgeAtDistance(side, distance) {
  const state = app.getState();
  const edges = compiledEdges(state);
  const p = pointAtDistance(edges[side], distance);
  const path = document.querySelector(`path.edge-hit[data-side="${side}"]`);
  const event = new window.MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    clientX: p.x,
    clientY: p.y,
  });
  path.dispatchEvent(event);
  return p;
}

function setAlignmentValue(id, side, value) {
  const input = document.querySelector(`input[data-alignment-id="${id}"][data-side="${side}"]`);
  input.value = String(value);
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  return input;
}

test('web workflow: click, lock, then adjust alignment and preserve/roll back table', () => {
  // 1. A real SVG click creates N1 and its proportional B mate.
  clickEdgeAtDistance('A', 20);
  let state = app.getState();
  assert.equal(state.notches.length, 1);
  const n1 = state.notches[0];
  assert.equal(n1.manualSide, 'A');
  assert.equal(n1.status, 'proposed');

  const dimensionTable = document.querySelector('#dimension-table tbody');
  assert.match(dimensionTable.textContent, /N1-A/);
  assert.match(dimensionTable.textContent, /N1-B/);

  // 2. Click the actual lock button in the rendered notch card.
  const lockButton = document.querySelector(`button[data-lock-notch="${n1.id}"]`);
  assert.ok(lockButton);
  lockButton.click();

  state = app.getState();
  const lockedNotch = state.notches.find((n) => n.id === n1.id);
  assert.equal(lockedNotch.status, 'locked');
  const lockedAlignment = state.alignments.find((p) => p.notchId === n1.id);
  assert.ok(lockedAlignment, 'locking should create an alignment point');
  assert.equal(lockedAlignment.locked, true);

  const lockedInput = document.querySelector(
    `input[data-alignment-id="${lockedAlignment.id}"][data-side="a"]`,
  );
  assert.ok(lockedInput.disabled, 'locked A distance input should be disabled');
  assert.equal(app.updateAlignment(lockedAlignment.id, { a: 99 }).ok, false);
  assert.equal(app.updateAlignment(lockedAlignment.id, { a: 99 }).error.code, 'ALIGNMENT_LOCKED');

  // 3. Create a second manual notch after locking.
  clickEdgeAtDistance('A', 35);
  state = app.getState();
  assert.equal(state.notches.length, 2);
  const n2 = state.notches.find((n) => n.id !== n1.id);
  assert.equal(n2.status, 'proposed');
  const beforeAdjustRows = dimensionTable.textContent;
  const n2BBefore = getAllNotchDistances(state).find((x) => x.notch.id === n2.id).distances.b;

  // 4. Adjust unlocked P1 through its table input after the lock.
  setAlignmentValue('P1', 'a', 60);
  state = app.getState();
  assert.equal(state.alignments.find((p) => p.id === 'P1').a, 60);
  const afterAdjust = getAllNotchDistances(state);
  const n2After = afterAdjust.find((x) => x.notch.id === n2.id).distances;
  const n1After = afterAdjust.find((x) => x.notch.id === n1.id).distances;

  assert.equal(n2After.a, 35, 'manually clicked A coordinate stays at original arc distance');
  assert.notEqual(n2After.b, n2BBefore, 'proposed B mate is recalculated');
  assert.ok(Math.abs(n2After.b - n2BBefore) > 0.01);
  assert.ok(Math.abs(n1After.a - lockedNotch.a) < 1e-6);
  assert.ok(Math.abs(n1After.b - lockedNotch.b) < 1e-6);
  assert.match(dimensionTable.textContent, /35\.00/);

  // 5. Invalid crossing edit: alert explains conflict and table/graph data stay old.
  const validTableBeforeConflict = dimensionTable.textContent;
  const invalidInput = setAlignmentValue('P2', 'a', 50);
  const alertBox = document.querySelector('#alert');
  assert.equal(alertBox.hidden, false);
  assert.match(alertBox.textContent, /交叉|次序/);
  assert.equal(invalidInput.getAttribute('aria-invalid'), 'true');

  state = app.getState();
  assert.ok(Math.abs(state.alignments.find((p) => p.id === 'P2').a - 136.5) < 1e-6);
  assert.equal(dimensionTable.textContent, validTableBeforeConflict, 'dimension table must not change after conflict');

  // 6. A new click less than 3 mm from locked N1 is rejected and table stays.
  clickEdgeAtDistance('A', 21);
  state = app.getState();
  assert.equal(state.notches.length, 2, 'conflicting notch must not be committed');
  assert.match(document.querySelector('#alert').textContent, /不足 3 mm/);
  assert.equal(dimensionTable.textContent, validTableBeforeConflict);

  // SVG still contains exactly two committed notch groups/pairs.
  assert.equal(document.querySelectorAll('g.notch-mark[data-notch-side="A"]').length, 2);
  assert.equal(document.querySelectorAll('[data-alignment-id]').length >= 4, true);
});

test('dense bend markers are combined into one path per edge', () => {
  // The sample polylines have 5 points each; with combined vertex rendering
  // there must be a single vertex path per edge and no per-vertex circles.
  const vertexPaths = document.querySelectorAll('path.vertex');
  assert.equal(vertexPaths.length, 2);
  for (const path of vertexPaths) {
    const subPaths = path.getAttribute('d').match(/M /g);
    assert.ok(subPaths && subPaths.length >= 5, 'vertex path contains one sub-path per bend');
  }
  assert.equal(document.querySelectorAll('circle.vertex').length, 0);
  assert.equal(document.querySelectorAll('path.edge-line').length, 2);
  assert.equal(document.querySelectorAll('path.edge-hit').length, 2);
});

test('accepted line change locates the next click on the new polyline', () => {
  // Start from a clean sample via the reset button.
  document.querySelector('#reset-sample').click();
  assert.equal(app.getState().notches.length, 0);

  const newA = '0, 0\n50, 0\n100, 0\n150, 0\n200, 0';
  const newB = '0, 30\n55, 30\n110, 30\n165, 30\n220, 30';
  document.querySelector('#poly-a').value = newA;
  document.querySelector('#poly-b').value = newB;
  document.querySelector('#apply-polylines').click();
  const applyAlert = document.querySelector('#alert');
  assert.equal(applyAlert.classList.contains('success'), true, 'accepted line change shows a success notice');
  assert.match(applyAlert.textContent, /已应用/);

  const stateAfterApply = app.getState();
  assert.equal(stateAfterApply.polylines.A.length, 5);
  const totalA = compiledEdges(stateAfterApply).A.total;
  assert.equal(totalA, 200);

  // First click after the successful line change must project on the new line.
  const point = pointAtDistance(compiledEdges(stateAfterApply).A, 60);
  const hit = document.querySelector('path.edge-hit[data-side="A"]');
  hit.dispatchEvent(new window.MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    clientX: point.x,
    clientY: point.y,
  }));
  const after = app.getState();
  assert.equal(after.notches.length, 1);
  assert.ok(Math.abs(after.notches[0].manualDistance - 60) < 1e-6);
  assert.equal(after.notches[0].manualSide, 'A');
});

test('rejected line change keeps the old polyline for later clicks', () => {
  document.querySelector('#reset-sample').click();
  const before = app.getState();
  const oldPointsA = before.polylines.A;
  const oldTotalA = compiledEdges(before).A.total;

  // Invalid polyline: a zero-length segment, which parsePolylineText rejects.
  document.querySelector('#poly-a').value = '0, 0\n10, 0\n10, 0';
  document.querySelector('#poly-b').value = '0, 0\n20, 0';
  document.querySelector('#apply-polylines').click();

  const alertBox = document.querySelector('#alert');
  assert.equal(alertBox.hidden, false);
  assert.match(alertBox.textContent, /重合|长度为 0/);
  const unchanged = app.getState();
  assert.equal(unchanged, before, 'rejected change must keep the previous state reference');
  assert.equal(unchanged.polylines.A, oldPointsA);
  assert.equal(compiledEdges(unchanged).A.total, oldTotalA);

  // A subsequent click still lands on the old sample polyline.
  const point = pointAtDistance(compiledEdges(unchanged).A, 30);
  document.querySelector('path.edge-hit[data-side="A"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y }),
  );
  const after = app.getState();
  assert.equal(after.notches.length, 1);
  assert.ok(Math.abs(after.notches[0].manualDistance - 30) < 1e-6);
});

test('reset sample restores the built-in document and the first click uses it', () => {
  document.querySelector('#reset-sample').click();
  const restored = app.getState();
  assert.equal(restored.notches.length, 0);
  assert.equal(restored.alignments.length, 2);
  const point = pointAtDistance(compiledEdges(restored).A, 50);
  document.querySelector('path.edge-hit[data-side="A"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y }),
  );
  assert.equal(app.getState().notches.length, 1);
});

test('rejected notch keeps the displayed graph and dimension table unchanged', () => {
  document.querySelector('#reset-sample').click();
  const edgeA = compiledEdges(app.getState()).A;

  // First legal notch at 40 mm.
  let p = pointAtDistance(edgeA, 40);
  document.querySelector('path.edge-hit[data-side="A"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y }),
  );
  assert.equal(app.getState().notches.length, 1);

  const tableBefore = document.querySelector('#dimension-table tbody').textContent;
  const svgNotchesBefore = document.querySelectorAll('g.notch-mark').length;
  const stateBefore = app.getState();

  // A second notch only 2 mm away violates the 3 mm minimum gap and must roll back.
  p = pointAtDistance(edgeA, 42);
  document.querySelector('path.edge-hit[data-side="A"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y }),
  );

  assert.equal(app.getState(), stateBefore, 'failed commit returns the same state reference');
  assert.equal(app.getState().notches.length, 1);
  assert.match(document.querySelector('#alert').textContent, /不足 3 mm/);
  assert.equal(
    document.querySelector('#dimension-table tbody').textContent,
    tableBefore,
    'dimension table keeps the pre-conflict values',
  );
  assert.equal(
    document.querySelectorAll('g.notch-mark').length,
    svgNotchesBefore,
    'graph keeps the pre-conflict notch marks',
  );

  // After the rejection, a legal click far enough away still works on the same polyline.
  p = pointAtDistance(edgeA, 80);
  document.querySelector('path.edge-hit[data-side="A"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y }),
  );
  assert.equal(app.getState().notches.length, 2);
});
