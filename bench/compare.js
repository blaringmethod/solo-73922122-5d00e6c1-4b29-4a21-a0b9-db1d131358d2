// Run baseline and optimized benchmarks back to back and print a comparison.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');

function run(label, dir) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'bench.js'), label, dir], {
    encoding: 'utf8',
    cwd: root,
  });
  if (r.status !== 0) {
    process.stderr.write(r.stderr);
    throw new Error(`benchmark ${label} failed`);
  }
  return JSON.parse(r.stdout);
}

const runs = [];
for (let i = 0; i < 3; i += 1) {
  runs.push(run(`baseline-${i + 1}`, path.join(root, '.baseline')));
  runs.push(run(`optimized-${i + 1}`, root));
}

const pick = (name) => runs.filter((r) => r.label.startsWith(name)).map((r) => r.medianMs);
const base = pick('baseline');
const opt = pick('optimized');
const baseMedian = base.sort((a, b) => a - b)[1];
const optMedian = opt.sort((a, b) => a - b)[1];

const summary = {
  pattern: '20,000 segments per edge (A and B), 30 legal clicks, same order, jsdom DOM events',
  baselineMedianMs_runs: base,
  optimizedMedianMs_runs: opt,
  baselineMedianMs: Number(baseMedian.toFixed(2)),
  optimizedMedianMs: Number(optMedian.toFixed(2)),
  speedup: Number((baseMedian / optMedian).toFixed(1)),
  target: 'optimized median <= 50% of baseline median',
  targetMet: optMedian <= baseMedian * 0.5,
  baselineSvgNodes: runs.find((r) => r.label.startsWith('baseline')).svgNodesAfterLastClick,
  optimizedSvgNodes: runs.find((r) => r.label.startsWith('optimized')).svgNodesAfterLastClick,
};
console.log(JSON.stringify(summary, null, 2));
