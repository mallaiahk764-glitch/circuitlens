/* Regression test for the "Nodal Analysis Practice Circuit" audit.
 *
 * Every number here was WRONG in the build the user screenshotted (image-4/5/6):
 * the current source was read as 10 A instead of 10 mA, which multiplied every
 * node voltage and power by 1000; V3 read -10 V instead of +10 V; the parts
 * table said 0 mA / 0 uW because it printed the t=0 snapshot of a square source
 * that happens to be 0 V at t=0; and the explanation described a 5 V DC / 10 mA
 * circuit that did not exist on screen.
 *
 * Values below are from an independent MNA solve, not from the app.
 *
 * Run: node tests/nodal_audit.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

/* The circuit as the page draws it.
 *
 * The important subtlety, straight off the CircuitLab drawing: I1 sits ON the
 * top rail with its arrow pointing LEFT, away from NODE_B. So the source does
 * not inject at NODE_B — it pulls current out of NODE_B and pushes it into the
 * node on the far side of R2, i.e. the V3 output rail. Getting this backwards
 * changes every node voltage, so the direction is taken from the glyph and
 * modelled as `from: NODE_B, to: vin`.
 */
const CIRCUIT = {
  title: 'Nodal Analysis Practice Circuit',
  components: [
    { id: 'V3', type: 'vsource', from: 'vin', to: 'gnd', value: 10, wave: 'square', amp: 10, freq: 50 },
    { id: 'R2', type: 'resistor', from: 'vin', to: 'node_b', value: 100 },
    { id: 'I1', type: 'isource', from: 'node_b', to: 'vin', value: 0.01 },
    { id: 'R5', type: 'resistor', from: 'node_b', to: 'node_a', value: 10000 },
    { id: 'R7', type: 'resistor', from: 'node_b', to: 'node_c', value: 10000 },
    { id: 'R4', type: 'resistor', from: 'node_a', to: 'node_c', value: 20000 },
    { id: 'R6', type: 'resistor', from: 'node_a', to: 'node_c', value: 5100 },
    { id: 'R3', type: 'resistor', from: 'node_c', to: 'gnd', value: 100 }
  ]
};

/* Independent MNA reference (see the audit turn). */
const REFERENCE = {
  nodeV: { vin: 10, node_b: 8.8511, node_a: 2.6634, node_c: 0.1489 },
  /* V3 supplies only 1.49 mA: I1 dumps its 10 mA straight back onto the vin
     rail, so of the 11.49 mA that leaves down R2, 10 mA already came from I1
     and only the remainder has to come through the source. */
  currents: { V3: -0.0014890, I1: 0.01 },
  power: { R7: 0.0075728 }
};

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('  pass  ' + name);
  else { fails++; console.log('  FAIL  ' + name + (detail ? '   ' + detail : '')); }
}
function near(a, b, tol) { return Number.isFinite(a) && Math.abs(a - b) <= tol; }

function loadCL() {
  let CL = {};
  for (const f of ['solver', 'netlist', 'flow', 'schematic', 'ai', 'analyses']) {
    const win = { CL };
    new Function('window', fs.readFileSync(path.join(__dirname, '..', 'src', f + '.js'), 'utf8') + '\n;')(win);
    CL = win.CL;
  }
  return CL;
}

const CL = loadCL();

console.log('units (the 10 mA bug)');
{
  const s = CL.ai.scalar;
  check('"10 mA" is 0.01, not 10', near(s('10 mA', null, 'current'), 0.01, 1e-12), String(s('10 mA', null, 'current')));
  check('"10mA" is 0.01', near(s('10mA', null, 'current'), 0.01, 1e-12));
  check('"0.5 A" is 0.5', near(s('0.5 A', null, 'current'), 0.5, 1e-12));
  check('"5 V" is 5', near(s('5 V', null, 'voltage'), 5, 1e-12));
  check('"470 uF" is 4.7e-4', near(s('470 uF', null, 'capacitance'), 4.7e-4, 1e-12));
  check('"4k7" is 4700', near(s('4k7', null, 'resistance'), 4700, 1e-9));
  check('a bare 10 stays 10', near(s('10', null, 'current'), 10, 1e-12));
}

console.log('operating point');
{
  const op = CL.solver.op(CIRCUIT);
  check('solved', op && op.ok);
  for (const n of ['vin', 'node_b', 'node_a', 'node_c']) {
    check('V(' + n + ') = ' + REFERENCE.nodeV[n] + ' V',
      near(op.nodeV[n], REFERENCE.nodeV[n], 2e-2), 'got ' + op.nodeV[n]);
  }
  check('I(V3) is V3\'s own branch current, not the source value',
    near(Math.abs(op.currents.V3), 0.0014890, 2e-5), 'got ' + op.currents.V3);
  check('I(R2) is not reported as zero', Math.abs(op.currents.R2) > 1e-5, 'got ' + op.currents.R2);
  check('P(R2) is not reported as zero', op.power.R2 > 1e-4, 'got ' + op.power.R2);
  check('P(R7) matches', near(op.power.R7, REFERENCE.power.R7, 1e-5), 'got ' + op.power.R7);

  /* KCL at every node */
  let worst = 0;
  const bal = {};
  for (const c of CIRCUIT.components) {
    const i = op.currents[c.id] || 0;
    if (!c.from) continue;
    bal[c.from] = (bal[c.from] || 0) + i;
    bal[c.to] = (bal[c.to] || 0) - i;
  }
  for (const n in bal) worst = Math.max(worst, Math.abs(bal[n]));
  check('KCL closes at every node', worst < 1e-9, 'worst ' + worst);
}

console.log('transient / AC');
{
  /* a square source is 0 V exactly at t=0 — the app must not report that
     snapshot as the circuit's working point */
  const r = CL.solver.tran(CIRCUIT, 0.04, 0.04 / 400);
  check('transient solves', r && r.ok);
  const t = r.t, v = r.traces['node_c'], vv = r.traces['vin'];
  const mid = Math.floor(t.length / 2);
  check('V(vin) actually swings (not a flat line)',
    Math.max(...Array.from(vv)) - Math.min(...Array.from(vv)) > 5,
    'range ' + (Math.max(...Array.from(vv)) - Math.min(...Array.from(vv))));
  check('V(node_c) follows the drive',
    Math.max(...Array.from(v)) - Math.min(...Array.from(v)) > 1e-3,
    'range ' + (Math.max(...Array.from(v)) - Math.min(...Array.from(v))));
}

console.log('schematic glyphs');
{
  const out = CL.schematic.render(CIRCUIT, {});
  const svg = out && out.svg ? out.svg : String(out || '');
  check('renders', typeof svg === 'string' && svg.length > 500);
  check('source labels keep the value', /10/.test(svg));
  /* node names must survive verbatim */
  for (const n of ['node_b', 'node_a', 'node_c']) {
    check('node label "' + n + '" is drawn as written', svg.indexOf(n) >= 0);
  }
}

process.exit(fails ? 1 : 0);
