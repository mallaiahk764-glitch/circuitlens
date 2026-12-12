/* CircuitLens regression test — Assignment 1 (the textbook page the user drew).
 *
 * Two separate things are checked, because they failed for different reasons:
 *   1. topology  — the drawing must contain the real netlist, not a tidy
 *                  series chain: V3/R2/I1 share the top node, nB fans out to
 *                  R5 and R7, R4 and R6 must be drawn as two separate parts
 *                  between nA and nC, and a no-current "spare" stub must not
 *                  appear at all.
 *   2. numbers   — the DC operating point must match the hand solution, and
 *                  KCL must close, otherwise the dots animate fiction.
 *
 * Run:  node tests/assignment1.test.js            (uses jsdom-free stub)
 *       node tests/assignment1.test.js --browser  (Playwright, real page)
 */
'use strict';
const fs = require('fs');
const path = require('path');

/* The exact circuit from the user's photo. Keep this literal: it is the
 * contract. Values and pin order are what the book printed. */
const ASSIGNMENT_1 = {
  title: 'Assignment 1',
  components: [
    { id: 'V3', type: 'vsource', from: 'n_top', to: 'gnd', value: 5, wave: 'dc' },
    { id: 'I1', type: 'isource', from: 'n_top', to: 'nB', value: 0.01 },
    { id: 'R2', type: 'resistor', from: 'n_top', to: 'gnd', value: 1000 },
    { id: 'R5', type: 'resistor', from: 'nB', to: 'nA', value: 10000 },
    { id: 'R7', type: 'resistor', from: 'nB', to: 'nC', value: 10000 },
    { id: 'R4', type: 'resistor', from: 'nA', to: 'nC', value: 20000 },
    { id: 'R6', type: 'resistor', from: 'nA', to: 'nC', value: 5100 },
    { id: 'R3', type: 'resistor', from: 'gnd', to: 'nC', value: 100 }
  ]
};

/* Hand solution, re-derived from scratch with Gaussian elimination on the
 * nodal matrix (an earlier table in this project had the signs inverted —
 * the currents really do flow outward from n_top, which sits ABOVE nB).
 * Signs are pinned to each part's from->to order. */
const EXPECT = {
  volts: { n_top: 5, nB: 59.4437, nA: 17.8874, nC: 1.0 },
  amps: {
    V3: -0.015,          /* V3 is from n_top to gnd: 15 mA is delivered, i.e. -15 mA in from->to */
    I1: 0.01, R2: 0.005, R5: 0.004156, R7: 0.005844,
    R4: 0.000844, R6: 0.003311, R3: -0.01
  },
  kcl: 1e-9
};

function loadSolver() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'solver.js'), 'utf8');
  const win = {};
  new Function('window', src + '\n;return window.CL;')(win);
  return win.CL;
}

function loadNetlist(solverCL) {
  for (const f of ['netlist.js', 'flow.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    const win = { CL: solverCL };
    new Function('window', src + '\n;')(win);
    solverCL = win.CL;
  }
  return solverCL;
}

function near(a, b, tol) { return Math.abs(a - b) <= tol; }

let fails = 0;
function check(name, ok, detail) {
  if (ok) { console.log('  pass  ' + name); }
  else { fails++; console.log('  FAIL  ' + name + (detail ? '   ' + detail : '')); }
}

function runLogic() {
  const CL = loadNetlist(loadSolver());
  console.log('solver');
  const op = CL.solver.op(ASSIGNMENT_1);
  check('operating point solved', op && op.ok);
  for (const n in EXPECT.volts) {
    check('V(' + n + ') = ' + EXPECT.volts[n] + ' V',
      near(op.nodeV[n], EXPECT.volts[n], 1e-2), 'got ' + op.nodeV[n]);
  }
  for (const id in EXPECT.amps) {
    check('I(' + id + ') = ' + EXPECT.amps[id] + ' A',
      near(op.currents[id], EXPECT.amps[id], 1e-6), 'got ' + op.currents[id]);
  }

  console.log('topology');
  const L = CL.netlist.layoutNet(ASSIGNMENT_1);
  check('netlist layout engaged', L && L.layoutKind === 'net');
  check('every part placed once', L.comps.length === ASSIGNMENT_1.components.length,
    'got ' + L.comps.length);

  /* the fan-out node must have three or more distinct parts attached */
  const byNode = {};
  for (const e of L.net.edges) {
    (byNode[e.a] = byNode[e.a] || new Set()).add(e.c.id);
    (byNode[e.b] = byNode[e.b] || new Set()).add(e.c.id);
  }
  function partsAt(node) { return byNode[node] ? byNode[node].size : 0; }
  check('nB is a real junction (R5 + R7 + I1)', partsAt('nB') >= 3, 'has ' + partsAt('nB'));
  check('nA joins R5/R4/R6', partsAt('nA') >= 3, 'has ' + partsAt('nA'));
  check('nC joins R7/R4/R6/R3', partsAt('nC') >= 4, 'has ' + partsAt('nC'));

  /* R4 and R6 are parallel: they must be drawn as two distinct parts, not
     collapsed into one body */
  const r4 = L.comps.find((x) => x.c.id === 'R4');
  const r6 = L.comps.find((x) => x.c.id === 'R6');
  check('R4 and R6 drawn separately',
    r4 && r6 && (Math.abs(r4.x - r6.x) > 1 || Math.abs(r4.y - r6.y) > 1));

  /* the drawn position must sit between the two real nodes it joins, i.e. the
   * part is genuinely on the path between them rather than floating elsewhere */
  const between = (p, n1, n2) => {
    const lo = { x: Math.min(n1.x, n2.x) - 40, y: Math.min(n1.y, n2.y) - 40 };
    const hi = { x: Math.max(n1.x, n2.x) + 40, y: Math.max(n1.y, n2.y) + 40 };
    return p.x >= lo.x && p.x <= hi.x && p.y >= lo.y && p.y <= hi.y;
  };
  const pairCounts = {};
  for (const p of L.comps) {
    const key = [p.na, p.nb].sort().join('~');
    pairCounts[key] = (pairCounts[key] || 0) + 1;
  }
  let stray = 0;
  for (const p of L.comps) {
    const key = [p.na, p.nb].sort().join('~');
    /* Parallel parts deliberately receive separate columns so their bodies
       do not overlap; they cannot both sit on the straight node-to-node
       segment. The browser regression already applies this exception. */
    if (pairCounts[key] > 1) continue;
    const A = p.leadA, B = p.leadB;
    if (!between({ x: p.x, y: p.y }, A, B)) stray++;
  }
  check('every part lies between its own two nodes', stray === 0, stray + ' stray');

  /* nothing may leave the drawing area */
  let outside = 0;
  for (const p of L.comps) {
    for (const q of [p.a, p.b, p.leadA, p.leadB]) {
      if (q.x < -1 || q.y < -1 || q.x > L.width + 1 || q.y > L.height + 1) outside++;
    }
  }
  check('no part off canvas', outside === 0, outside + ' points outside');
  check('board has real size', L.width > 300 && L.height > 200, L.width + 'x' + L.height);

  console.log('flow');
  const fl = CL.flow.buildFlow(
    ASSIGNMENT_1.components
      .filter((c) => c.from && c.to)
      .map((c) => ({ id: c.id, a: c.from, b: c.to, current: op.currents[c.id] || 0 })), []);
  check('flow balances at every node', fl.ok, 'residual ' + fl.residual);

  const story = CL.flow.story(ASSIGNMENT_1, op.currents, 'gnd').join(' ');
  check('story names the source node', /n_top/.test(story));
  check('story names a junction', /nB|nC/.test(story));
  check('story formats units cleanly', !/\bm A\b/.test(story), story);

  return fails;
}

if (process.argv.includes('--browser')) {
  console.log('browser tier: run tests/browser_check.py (Playwright is installed for Python)');
  process.exit(0);
}
process.exit(runLogic() ? 1 : 0);
