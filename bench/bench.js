// Benchmark: 30 legal notch clicks on a large pattern (20,000 segments per edge),
// same browser-like DOM (jsdom), same click order, measuring click -> chart update.
// Usage: node bench/bench.js <label> <appUrl> <htmlPath>
import { JSDOM } from 'jsdom';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import performance from 'node:perf_hooks';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const label = process.argv[2] || 'run';
const root = process.argv[3] || path.join(__dirname, '..');
const appUrl = process.argv[4] || pathToFileURL(path.join(root, 'public', 'app.js')).href;
const coreUrl = process.argv[5] || pathToFileURL(path.join(root, 'public', 'core.js')).href;
const htmlPath = process.argv[6] || path.join(root, 'public', 'index.html');

const SEGMENTS = 20000;
const CLICKS = 30;

function buildPolyline(seed) {
  const points = [];
  for (let i = 0; i <= SEGMENTS; i += 1) {
    points.push({
      x: i * (seed.dx || 10),
      y: seed.base + Math.sin(i / seed.wave + seed.phase) * seed.amp,
    });
  }
  return points;
}

function polylineToText(points) {
  return points.map((p) => `${p.x.toFixed(4)}, ${p.y.toFixed(4)}`).join('\n');
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

async function main() {
  const dom = await JSDOM.fromFile(htmlPath, {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const { document } = window;

  globalThis.window = window;
  globalThis.document = document;
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.SVGElement = window.SVGElement;
  globalThis.Node = window.Node;
  globalThis.Event = window.Event;
  globalThis.MouseEvent = window.MouseEvent;
  globalThis.getComputedStyle = window.getComputedStyle.bind(window);

  await import(`${appUrl}?variant=${encodeURIComponent(label)}`);
  const app = window.__patternApp;
  if (!app) throw new Error('app hook missing');

  const svg = document.querySelector('#pattern-svg');
  svg.createSVGPoint = function createPoint() {
    return {
      x: 0,
      y: 0,
      matrixTransform() {
        return { x: this.x, y: this.y };
      },
    };
  };
  svg.getScreenCTM = () => ({ inverse: () => ({}) });

  // Load the large pattern through the real textarea + "apply polylines" flow.
  const polyA = buildPolyline({ dx: 10, base: 0, wave: 137, phase: 0, amp: 40 });
  const polyB = buildPolyline({ dx: 9.5, base: 90, wave: 151, phase: 1.3, amp: 30 });
  document.querySelector('#poly-a').value = polylineToText(polyA);
  document.querySelector('#poly-b').value = polylineToText(polyB);
  document.querySelector('#apply-polylines').click();

  const state = app.getState();
  const { compilePolyline, pointAtDistance } = await import(`${coreUrl}?variant=${encodeURIComponent(label)}`);
  const edges = { A: compilePolyline(state.polylines.A), B: compilePolyline(state.polylines.B) };

  // Deterministic legal clicks: same order for every variant, alternating sides.
  const plan = [];
  for (let k = 0; k < CLICKS; k += 1) {
    const side = k % 2 === 0 ? 'A' : 'B';
    const fraction = 0.03 + 0.94 * (k / (CLICKS - 1));
    const distance = edges[side].total * fraction;
    const p = pointAtDistance(edges[side], distance);
    plan.push({ side, x: p.x, y: p.y, expectedDistance: distance });
  }

  // Warm-up render is already done by apply-polylines; time each click separately.
  const durations = [];
  const nodeSamples = [];
  for (const step of plan) {
    const target = document.querySelector(`path.edge-hit[data-side="${step.side}"]`);
    const event = new window.MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      clientX: step.x,
      clientY: step.y,
    });
    const start = performance.performance.now();
    target.dispatchEvent(event);
    const end = performance.performance.now();
    durations.push(end - start);
    nodeSamples.push(svg.querySelectorAll('*').length);
  }

  const finalState = app.getState();
  const dimensionRows = document.querySelectorAll('#dimension-table tbody tr').length;
  const alert = document.querySelector('#alert');

  const result = {
    label,
    segmentsPerEdge: SEGMENTS,
    clicks: CLICKS,
    committedNotches: finalState.notches.length,
    dimensionRows,
    alertHidden: alert.hidden,
    alertText: alert.hidden ? '' : alert.textContent,
    medianMs: Number(median(durations).toFixed(3)),
    meanMs: Number((durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(3)),
    minMs: Number(Math.min(...durations).toFixed(3)),
    maxMs: Number(Math.max(...durations).toFixed(3)),
    svgNodesAfterLastClick: nodeSamples[nodeSamples.length - 1],
  };
  console.log(JSON.stringify(result, null, 2));
  dom.window.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
