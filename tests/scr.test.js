'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const window = { CL: {} };
for (const name of ['solver', 'netlist', 'flow', 'schematic', 'three', 'ai', 'library', 'analyses']) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', name + '.js'), 'utf8');
  new Function('window', source + '\n;')(window);
}
const CL = window.CL;

function circuit({ gateWave = 'dc', gateValue = 0, gateAmp = 0, mainWave = 'dc', load = 100 } = {}) {
  return {
    title: 'SCR gate and latch regression',
    components: [
      { id: 'VMAIN', type: 'vsource', from: 'vcc', to: 'gnd', value: 5,
        wave: mainWave, amp: 2, offset: 3, freq: 5, duty: 0.5 },
      { id: 'RLOAD', type: 'resistor', from: 'vcc', to: 'anode', value: load },
      { id: 'SCR1', type: 'scr', pins: { anode: 'anode', cathode: 'gnd', gate: 'gate' },
        igt: 0.005, il: 0.02, ih: 0.01, von: 1, ron: 0.05, rg: 10, vbo: 400 },
      { id: 'RG', type: 'resistor', from: 'drive', to: 'gate', value: 330 },
      { id: 'VGATE', type: 'vsource', from: 'drive', to: 'gnd', value: gateValue,
        wave: gateWave, amp: gateAmp, offset: 0, freq: 10, duty: 0.05 }
    ]
  };
}

function indexAt(result, time) {
  const step = result.t[1] - result.t[0];
  return Math.round(time / step);
}

test('AI sanitizer recognizes SCR/thyristor aliases and retains all three pins', () => {
  const out = CL.ai.sanitise({
    title: 'Controlled rectifier',
    components: [
      { id: 'V1', type: 'battery', from: 'vcc', to: 'gnd', value: 5 },
      { id: 'R1', type: 'resistor', from: 'vcc', to: 'anode', value: 100 },
      { id: 'T1', type: 'Thyristor', pins: { A: 'anode', K: 'gnd', G: 'gate' },
        igt: '5 mA', il: '20 mA', ih: '10 mA' }
    ]
  });
  assert.equal(out.error, undefined);
  const scr = out.circuit.components.find((c) => c.id === 'T1');
  assert.equal(scr.type, 'scr');
  assert.deepEqual(scr.pins, { anode: 'anode', cathode: 'gnd', gate: 'gate' });
  assert.equal(scr.igt, 0.005);
  assert.equal(scr.il, 0.02);
  assert.equal(scr.ih, 0.01);
});

test('unsupported AI parts are named clearly instead of being silently dropped', () => {
  const out = CL.ai.sanitise({ components: [
    { id: 'R1', type: 'resistor', from: 'a', to: 'b', value: 100 },
    { id: 'X1', type: 'triac', from: 'a', to: 'b' }
  ] });
  assert.match(out.error, /Unsupported AI component type\(s\): triac/);
  assert.match(out.error, /circuit was not partially loaded/i);
  assert.equal(out.circuit, undefined);
});

test('the built-in Find match loads a working SCR example without requiring an AI response', () => {
  const item = CL.library.match('scr circuit');
  assert.equal(item && item.id, 'scr-latch');
  const op = CL.solver.op(item.circuit);
  assert.equal(op.scrOn.T1, true);
  assert.ok(op.currents.T1 > item.circuit.components.find((c) => c.id === 'T1').il);
  assert.ok(op.gateCurrents.T1 > item.circuit.components.find((c) => c.id === 'T1').igt);
  assert.ok(CL.analyses.plan(item.circuit).some((entry) => entry.id === 'transient'));
});

test('an SCR blocks without gate current, then triggers and stays latched after the pulse', () => {
  const noGate = CL.solver.op(circuit());
  assert.equal(noGate.scrOn.SCR1, false);
  assert.ok(Math.abs(noGate.currents.SCR1) < 1e-6, String(noGate.currents.SCR1));
  assert.ok(Math.abs(noGate.gateCurrents.SCR1) < 1e-8, String(noGate.gateCurrents.SCR1));

  const driven = circuit({ gateWave: 'pulse', gateAmp: 5 });
  const op = CL.solver.op(driven);
  assert.equal(op.scrOn.SCR1, true);
  assert.ok(op.gateCurrents.SCR1 > driven.components[2].igt, String(op.gateCurrents.SCR1));
  assert.ok(op.currents.SCR1 > driven.components[2].il, String(op.currents.SCR1));

  const tr = CL.solver.tran(driven, 0.02, 0.0001);
  assert.equal(tr.ok, true);
  const i = indexAt(tr, 0.01);
  assert.ok(Math.abs(tr.cur['SCR1:ig'][i]) < 1e-8, String(tr.cur['SCR1:ig'][i]));
  assert.equal(tr.scrOn.SCR1[i], 1);
  assert.ok(tr.cur.SCR1[i] > driven.components[2].ih, String(tr.cur.SCR1[i]));
});

test('the SCR releases when anode current falls below holding current', () => {
  const c = circuit({ gateWave: 'pulse', gateAmp: 5, mainWave: 'square' });
  const tr = CL.solver.tran(c, 0.19, 0.0005);
  assert.equal(tr.ok, true);
  const conducting = indexAt(tr, 0.05);
  const belowHolding = indexAt(tr, 0.15);
  assert.equal(tr.scrOn.SCR1[conducting], 1);
  assert.ok(tr.cur.SCR1[conducting] > c.components[2].ih);
  assert.equal(tr.scrOn.SCR1[belowHolding], 0);
  assert.ok(Math.abs(tr.cur.SCR1[belowHolding]) < 1e-6, String(tr.cur.SCR1[belowHolding]));
});

test('SCR receives three-pin schematic and 3D layout, pads, copper, and gate-current flow', () => {
  const c = circuit({ gateValue: 5 });
  const layout = CL.schematic.chooseLayout(c, {});
  const placed = layout.comps.find((p) => p.c.type === 'scr');
  assert.ok(placed && placed.multi);
  assert.deepEqual(Object.keys(placed.termPts).sort(), ['anode', 'cathode', 'gate']);
  assert.notDeepEqual(placed.termPts.anode, placed.termPts.cathode);
  assert.notDeepEqual(placed.termPts.gate, placed.termPts.cathode);

  const rendered = CL.schematic.render(c, {});
  assert.match(rendered.svg, /data-type="scr"/);
  assert.match(rendered.svg, /M 22 20 L 8 6/);
  for (const node of ['anode', 'gate']) assert.ok(rendered.svg.includes(node), node);

  const op = CL.solver.op(c);
  const scene = CL.three.buildScene(c, layout, op);
  assert.ok(scene.faces.some((f) => f.color === 'rgb(41,51,63)'));
  assert.ok(scene.pads.length > 0);
  assert.ok(scene.traces.length > 0);
  assert.ok(scene.flows.some((f) => f.part === 'SCR1'));
  assert.ok(scene.flows.some((f) => f.part === 'SCR1:ig'));
  assert.ok(scene.kclResidual < 1e-8, String(scene.kclResidual));
});
