// End-to-end DOM smoke test driven through real controls/events:
// large pattern apply -> 30 clicks -> lock -> line change -> conflict rollback.
import { JSDOM } from 'jsdom';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const htmlPath = path.join(__dirname, '..', 'public', 'index.html');

const SEGMENTS = 20000;
const CLICKS = 30;

function buildPolyline(seed) {
  const points = [];
  for (let i = 0; i <= SEGMENTS; i += 1) {
    points.push({ x: i * seed.dx, y: seed.base + Math.sin(i / seed.wave + seed.phase) * seed.amp });
  }
  return points;
}
const toText = (points) => points.map((p) => `${p.x.toFixed(4)}, ${p.y.toFixed(4)}`).join('\n');

const dom = await JSDOM.fromFile(htmlPath, { runScripts: 'outside-only', pretendToBeVisual: true });
const { window } = dom;
const { document } = window;
globalThis.window = window;
globalThis.document = document;
globalThis.HTMLElement = window.HTMLElement;
globalThis.SVGElement = window.SVGElement;
globalThis.Node = window.Node;
globalThis.Event = window.Event;
globalThis.MouseEvent = window.MouseEvent;

await import(pathToFileURL(path.join(__dirname, '..', 'public', 'app.js')).href);
const app = window.__patternApp;

const svg = document.querySelector('#pattern-svg');
svg.createSVGPoint = () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } });
svg.getScreenCTM = () => ({ inverse: () => ({}) });

const { compilePolyline, pointAtDistance } = await import(
  pathToFileURL(path.join(__dirname, '..', 'public', 'core.js')).href
);

let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures += 1;
};
const edgesNow = (s) => ({ A: compilePolyline(s.polylines.A), B: compilePolyline(s.polylines.B) });

// 1. Apply a large pattern through the textarea + button.
const polyA = buildPolyline({ dx: 10, base: 0, wave: 137, phase: 0, amp: 40 });
const polyB = buildPolyline({ dx: 9.5, base: 90, wave: 151, phase: 1.3, amp: 30 });
document.querySelector('#poly-a').value = toText(polyA);
document.querySelector('#poly-b').value = toText(polyB);
document.querySelector('#apply-polylines').click();
let st = app.getState();
check('large polylines applied (20001 points each)', st.polylines.A.length === SEGMENTS + 1);
check('vertex marks combined into 2 path nodes', document.querySelectorAll('path.vertex').length === 2);
check('no per-vertex circle nodes', document.querySelectorAll('circle.vertex').length === 0);

// 2. 30 legal clicks in a fixed alternating order via real SVG click events.
const rowsBefore = () => document.querySelectorAll('#dimension-table tbody tr').length;
for (let k = 0; k < CLICKS; k += 1) {
  const side = k % 2 === 0 ? 'A' : 'B';
  const fraction = 0.03 + 0.94 * (k / (CLICKS - 1));
  const edges = edgesNow(app.getState());
  const d = edges[side].total * fraction;
  const p = pointAtDistance(edges[side], d);
  document.querySelector(`path.edge-hit[data-side="${side}"]`).dispatchEvent(
    new window.MouseEvent('click', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y }),
  );
}
st = app.getState();
check('30 notches committed', st.notches.length === CLICKS);
check('dimension table has 60 rows (A+B per notch)', rowsBefore() === CLICKS * 2);
check('SVG notch mark groups = 60', document.querySelectorAll('g.notch-mark').length === CLICKS * 2);
check('total SVG nodes stay small independent of segment count', svg.querySelectorAll('*').length < 600);

// 3. Lock the first pair via its card button; it must create a fixed alignment.
const firstId = st.notches[0].id;
const lockBtn = document.querySelector(`button[data-lock-notch="${firstId}"]`);
check('lock button rendered for proposed notch', Boolean(lockBtn));
lockBtn?.click();
st = app.getState();
check('first notch locked', st.notches.find((n) => n.id === firstId).status === 'locked');
check('locked alignment point created', st.alignments.some((p) => p.notchId === firstId && p.locked));
check('dimension table still 60 rows after lock', rowsBefore() === CLICKS * 2);

// 4. Accepted line change on a clean document: the first click locates on the
//    NEW polyline. Reset first so locked alignment points from the large
//    pattern cannot make the shorter replacement polylines invalid.
document.querySelector('#reset-sample').click();
const newA = [{ x: 0, y: 0 }, { x: 60, y: 5 }, { x: 120, y: 0 }, { x: 180, y: -4 }, { x: 240, y: 0 }];
const newB = [{ x: 0, y: 50 }, { x: 70, y: 54 }, { x: 140, y: 48 }, { x: 210, y: 52 }];
document.querySelector('#poly-a').value = toText(newA);
document.querySelector('#poly-b').value = toText(newB);
document.querySelector('#apply-polylines').click();
st = app.getState();
const newTotal = compilePolyline(st.polylines.A).total;
check('line change accepted and recompiled (5 points)', st.polylines.A.length === 5 && newTotal > 240 && newTotal < 242);
const newEdgeA = compilePolyline(st.polylines.A);
const np = pointAtDistance(newEdgeA, 100);
document.querySelector('path.edge-hit[data-side="A"]').dispatchEvent(
  new window.MouseEvent('click', { bubbles: true, cancelable: true, clientX: np.x, clientY: np.y }),
);
const afterNewClick = app.getState();
const added = afterNewClick.notches.find((n) => n.id === 'N1');
check('first click after line change locates on new polyline', Boolean(added) && Math.abs(added.manualDistance - 100) < 1e-6);

// 5. Rejected line change (zero-length segment): old geometry retained.
const stateRefBeforeReject = app.getState();
document.querySelector('#poly-a').value = '0, 0\n10, 0\n10, 0';
document.querySelector('#poly-b').value = '0, 0\n20, 0';
document.querySelector('#apply-polylines').click();
check('rejected line change keeps same state reference', app.getState() === stateRefBeforeReject);
check('error alert shown', !document.querySelector('#alert').hidden && !document.querySelector('#alert').classList.contains('success'));

// 5b. A line change that cannot contain an existing locked alignment point is
//     also rejected, leaving the current graph and dimensions in place.
const lockedRef = app.getState();
const tiny = [{ x: 0, y: 0 }, { x: 2, y: 0 }];
document.querySelector('#poly-a').value = toText(tiny);
document.querySelector('#poly-b').value = toText(tiny);
document.querySelector('#apply-polylines').click();
check('out-of-range replacement keeps the same state reference', app.getState() === lockedRef);
check('out-of-range rejection surfaces an error alert', !document.querySelector('#alert').classList.contains('success'));

// 6. Rejected notch (3 mm rule): graph + table unchanged. Pick an existing
//    manual A-side notch and click 2 mm next to it so the rule is guaranteed.
const tableText = document.querySelector('#dimension-table tbody').textContent;
const notchCount = app.getState().notches.length;
const markCount = document.querySelectorAll('g.notch-mark').length;
const anchor = app.getState().notches.find((n) => n.manualSide === 'A');
check('an A-side manual notch exists as conflict anchor', Boolean(anchor));
const edgeA2 = compilePolyline(app.getState().polylines.A);
const crowded = pointAtDistance(edgeA2, Math.min(anchor.manualDistance + 2, edgeA2.total - 0.5));
document.querySelector('path.edge-hit[data-side="A"]').dispatchEvent(
  new window.MouseEvent('click', { bubbles: true, cancelable: true, clientX: crowded.x, clientY: crowded.y }),
);
check('conflicting notch rejected', app.getState().notches.length === notchCount);
check('error mentions 3 mm rule', /不足 3 mm/.test(document.querySelector('#alert').textContent));
check('dimension table unchanged after conflict', document.querySelector('#dimension-table tbody').textContent === tableText);
check('graph marks unchanged after conflict', document.querySelectorAll('g.notch-mark').length === markCount);

// 7. Reset restores the built-in sample.
document.querySelector('#reset-sample').click();
const restored = app.getState();
check('reset restores sample (no notches, 2 alignments)', restored.notches.length === 0 && restored.alignments.length === 2);
check('reset clears the alert', document.querySelector('#alert').hidden);

console.log(failures === 0 ? '\nALL E2E CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
