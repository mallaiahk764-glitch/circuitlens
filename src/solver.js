/* ============================================================================
 * CircuitLens — SPICE-class MNA solver (compact)
 * Supports: R, C, L, V, I, D, LED, Zener, SCR (gate-triggered, latching), BJT, opamp, switch, gnd
 * Analyses: .op, .tran, .ac, .dcSweep (nested)
 * Pure JS, no deps. Global: window.CL
 * ==========================================================================*/
(function () {
  const CL = (window.CL = window.CL || {});

  const VT = 0.025852;          // thermal voltage @ 300K
  const GMIN = 1e-12;           // tiny conductance to ground (prevents singular)
  const VTE = 0.35;             // exp arg limit (convergence)
  const EPS = 1e-9;

  /* ---------------------------- linear algebra ---------------------------- */
  // Partial-pivot Gaussian elimination. A is n x n (array of Float64Array), b length n.
  function solveReal(A, b) {
    const n = b.length;
    for (let c = 0; c < n; c++) {
      let piv = c, best = Math.abs(A[c][c]);
      for (let r = c + 1; r < n; r++) {
        const v = Math.abs(A[r][c]);
        if (v > best) { best = v; piv = r; }
      }
      if (best < 1e-300) return null;
      if (piv !== c) { const t = A[piv]; A[piv] = A[c]; A[c] = t;
        const tb = b[piv]; b[piv] = b[c]; b[c] = tb; }
      const d = A[c][c];
      for (let r = c + 1; r < n; r++) {
        const f = A[r][c] / d;
        if (f === 0) continue;
        for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
        b[r] -= f * b[c];
      }
    }
    const x = new Float64Array(n);
    for (let i = n - 1; i >= 0; i--) {
      let s = b[i];
      for (let k = i + 1; k < n; k++) s -= A[i][k] * x[k];
      x[i] = s / A[i][i];
    }
    return x;
  }

  // Complex LU solve. A: n x n of [re,im], b: n of [re,im]
  function solveComplex(A, b) {
    const n = b.length;
    for (let c = 0; c < n; c++) {
      let piv = c, best = A[c][c][0] * A[c][c][0] + A[c][c][1] * A[c][c][1];
      for (let r = c + 1; r < n; r++) {
        const v = A[r][c][0] * A[r][c][0] + A[r][c][1] * A[r][c][1];
        if (v > best) { best = v; piv = r; }
      }
      if (best < 1e-300) return null;
      if (piv !== c) { const t = A[piv]; A[piv] = A[c]; A[c] = t;
        const tb = b[piv]; b[piv] = b[c]; b[c] = tb; }
      const dr = A[c][c][0], di = A[c][c][1];
      const dd = dr * dr + di * di;
      for (let r = c + 1; r < n; r++) {
        const ar = A[r][c][0], ai = A[r][c][1];
        const fr = (ar * dr + ai * di) / dd, fi = (ai * dr - ar * di) / dd;
        if (fr === 0 && fi === 0) continue;
        for (let k = c; k < n; k++) {
          const mr = A[c][k][0], mi = A[c][k][1];
          A[r][k][0] -= fr * mr - fi * mi;
          A[r][k][1] -= fr * mi + fi * mr;
        }
        const br2 = b[c][0], bi2 = b[c][1];
        b[r][0] -= fr * br2 - fi * bi2;
        b[r][1] -= fr * bi2 + fi * br2;
      }
    }
    const x = Array.from({ length: n }, () => [0, 0]);
    for (let i = n - 1; i >= 0; i--) {
      let sr = b[i][0], si = b[i][1];
      for (let k = i + 1; k < n; k++) {
        sr -= A[i][k][0] * x[k][0] - A[i][k][1] * x[k][1];
        si -= A[i][k][0] * x[k][1] + A[i][k][1] * x[k][0];
      }
      const dr = A[i][i][0], di = A[i][i][1];
      const dd = dr * dr + di * di;
      x[i][0] = (sr * dr + si * di) / dd;
      x[i][1] = (si * dr - sr * di) / dd;
    }
    return x;
  }

  /* Drop row/column 0 (the ground reference) and solve the compact system.
     Internal stamping keeps raw node indices; only the solve is compacted.  */
  function solveCompact(G, B) {
    const n = B.length;
    const m = n - 1;
    if (m <= 0) return new Float64Array(n);
    const A = new Array(m);
    for (let i = 0; i < m; i++) {
      const row = new Float64Array(m);
      for (let j = 0; j < m; j++) row[j] = G[i + 1][j + 1];
      A[i] = row;
    }
    const b = new Float64Array(m);
    for (let i = 0; i < m; i++) b[i] = B[i + 1];
    const x = solveReal(A, b);
    if (!x) return null;
    const out = new Float64Array(n);
    for (let i = 0; i < m; i++) out[i + 1] = x[i];
    return out;
  }

  function solveCompactC(A, B) {
    const n = B.length;
    const m = n - 1;
    if (m <= 0) return [[0, 0]];
    const M = new Array(m);
    for (let i = 0; i < m; i++) {
      const row = new Array(m);
      for (let j = 0; j < m; j++) row[j] = A[i + 1][j + 1];
      M[i] = row;
    }
    const b = new Array(m);
    for (let i = 0; i < m; i++) b[i] = B[i + 1];
    const x = solveComplex(M, b);
    if (!x) return null;
    const out = new Array(n);
    out[0] = [0, 0];
    for (let i = 0; i < m; i++) out[i + 1] = x[i];
    return out;
  }

  /* ------------------------------ netlist prep ---------------------------- */
  const TWO = new Set(['resistor', 'capacitor', 'inductor', 'vsource', 'isource',
    'diode', 'led', 'zener', 'switch', 'pot', 'bulb']);

  function build(circuit) {
    const src = circuit.components || [];
    const work = [];          // expanded element list
    const map = {};           // original id -> {j, rs} element ids
    const INTERNAL = /:/;

    for (const c of src) {
      if (c.type === 'scr') {
        /* The internal gate-cathode junction is fed through a small gate
           resistance. This keeps an ideal voltage source on G from forcing an
           unbounded trigger current and gives the trigger threshold a physical
           current to measure. */
        const gatePin = pinOf(c, 'g') || (c.id + ':floating-gate');
        const gateNode = c.id + ':gate-junction';
        work.push(Object.assign({}, c, { _gatePin: gatePin, _gateNode: gateNode }));
        work.push({ id: c.id + ':rg', type: 'resistor', from: gatePin, to: gateNode,
          value: Math.max(num(c.rg, 10), 1e-3), _orig: c.id, _internal: true });
        continue;
      }
      if (c.type === 'pot') {
        const wn = c.wiperNode || (c.id + ':w');
        const w = Math.min(Math.max(num(c.wiper, 0.5), 0), 1);
        const R = Math.max(num(c.value, 10000), 1);
        const r1 = { id: c.id + ':a', type: 'resistor', from: c.from, to: wn, value: Math.max(R * w, 1e-3), _orig: c.id, _internal: true };
        const r2 = { id: c.id + ':b', type: 'resistor', from: wn, to: c.to, value: Math.max(R * (1 - w), 1e-3), _orig: c.id, _internal: true };
        work.push(r1, r2);
        map[c.id] = { j: r1.id, rs: null, wiperNode: wn };
        continue;
      }
      const isJunction = c.type === 'diode' || c.type === 'led' || c.type === 'zener';
      const rs = num(c.rs, c.type === 'led' ? 8 : 0.5);
      if (isJunction && rs > 1e-4) {
        const jnode = c.id + ':j';
        const jEl = Object.assign({}, c, { id: c.id + ':d', from: c.from, to: jnode, rs: 0, _orig: c.id });
        const rEl = { id: c.id + ':rs', type: 'resistor', from: jnode, to: c.to,
                      value: rs, _orig: c.id, _internal: true };
        work.push(jEl, rEl);
        map[c.id] = { j: jEl.id, rs: rEl.id };
      } else {
        work.push(c);
        if (isJunction) map[c.id] = { j: c.id, rs: null };
      }
    }

    const nodeSet = new Set(['gnd']);
    for (const c of work) {
      for (const k of ['from', 'to']) if (c[k]) nodeSet.add(c[k]);
      if (c.pins) for (const k in c.pins) nodeSet.add(c.pins[k]);
      if (c._gatePin) nodeSet.add(c._gatePin);
      if (c._gateNode) nodeSet.add(c._gateNode);
    }
    const nodes = [...nodeSet];
    const idx = {};
    nodes.forEach((n, i) => (idx[n] = i));
    const nn = nodes.length - 1;

    let br = 0;
    for (const c of work) {
      if (c.type === 'vsource' || c.type === 'opamp') c._br = nn + 1 + br++;
      else c._br = -1;
    }
    return { comps: work, nodes, idx, nn, size: nn + 1 + br, nbr: br, map, INTERNAL };
  }

  const PIN_ALIASES = {
    a: ['a', 'anode'], k: ['k', 'cathode'], g: ['g', 'gate', 'gateNode'],
    c: ['c', 'collector', 'drain'], b: ['b', 'base', 'gate'], e: ['e', 'emitter', 'source'],
    'in+': ['in+', 'inp', 'plus', 'noninverting', 'non-inverting', 'v+'],
    'in-': ['in-', 'inn', 'minus', 'inverting', 'v-'],
    out: ['out', 'output', 'o']
  };
  /* Accept both short SPICE pin names and the long names a language model
     tends to invent ("collector", "emitter", ...). */
  function pinOf(c, key) {
    if (c.pins) {
      for (const alias of (PIN_ALIASES[key] || [key])) {
        if (c.pins[alias] !== undefined) return c.pins[alias];
      }
    }
    if (c[key] !== undefined) return c[key];
    for (const alias of (PIN_ALIASES[key] || [])) {
      if (c[alias] !== undefined) return c[alias];
    }
    return undefined;
  }

  /* voltage/current source value at time t */
  function srcValue(c, t) {
    const w = c.wave || 'dc';
    const a = num(c.amp, 1), f = num(c.freq, 50), ph = num(c.phase, 0) * Math.PI / 180;
    const d = num(c.offset, 0);
    if (w === 'dc') return num(c.value, a);
    if (w === 'sine') return d + a * Math.sin(2 * Math.PI * f * t + ph);
    if (w === 'square') {
      const per = 1 / f, tt = ((t + ph / (2 * Math.PI) / f) % per + per) % per;
      return d + (tt < per * num(c.duty, 0.5) ? a : -a);
    }
    if (w === 'pulse') {
      const per = 1 / f, tt = ((t % per) + per) % per;
      return d + (tt < per * num(c.duty, 0.5) ? a : 0);
    }
    if (w === 'triangle') {
      const per = 1 / f, tt = ((t % per) + per) % per;
      return d + a * (4 * Math.abs(tt / per - 0.5) - 1);
    }
    return d;
  }

  // exp with linear extension past the limit: value & derivative stay continuous
  function safeExp(x) {
    if (x > VTE2) return Math.exp(VTE2) * (1 + (x - VTE2));
    return Math.exp(x);
  }
  const VTE2 = 60;

  const KNEE = 0.08;   // zener knee softness (V)
  const VMAX = 1e7;    // reject solutions with absurd node voltages
  const EMPTY_MAP = new Map();

  function near(a, b) { return Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1); }

  function num(v, dflt) {
    const n = typeof v === 'number' ? v : parseFloat(v);
    return Number.isFinite(n) ? n : dflt;
  }

  /* ------------------------------- stamping ------------------------------- */
  // Generic stamp of conductance g between nodes a,b
  function stampG(G, a, b, g) {
    if (a > 0) G[a][a] += g;
    if (b > 0) G[b][b] += g;
    if (a > 0 && b > 0) { G[a][b] -= g; G[b][a] -= g; }
  }
  function stampI(b_, a, bb, i) {   // current source a -> bb
    if (a > 0) b_[a] -= i;
    if (bb > 0) b_[bb] += i;
  }

  /* ---------------------------------------------------------------------- *
   * Newton solve of one operating point at time t (transient) or t=null (dc)
   * state: previous solution + capacitor voltages / inductor currents
   * ---------------------------------------------------------------------- */
  /* Seed each nonlinear device's limiter reference from the last accepted
     solution. Stale limiter state across steps/retries is what makes Newton
     oscillate on diode circuits.                                              */
  function seedLimiters(comps, prev) {
    const V = (n) => (prev && prev.nodeV && n) ? (prev.nodeV[n] || 0) : 0;
    for (const c of comps) {
      if (c.type === 'diode' || c.type === 'led' || c.type === 'zener') {
        c._vj = V(c.from) - V(c.to);
      } else if (c.type === 'scr') {
        c._vgk = V(c._gateNode) - V(pinOf(c, 'k'));
      } else if (c.type === 'bjt') {
        const npn = (c.polarity || 'npn') === 'npn';
        const s2 = npn ? 1 : -1;
        c._vbe = s2 * (V(pinOf(c, 'b')) - V(pinOf(c, 'e')));
        c._vbc = s2 * (V(pinOf(c, 'b')) - V(pinOf(c, 'c')));
      }
    }
  }

  function newtonPass(sys, t, h, prev, opts) {
    opts = opts || {};
    optsTrace = opts.trace || null;
    seedLimiters(sys.comps, prev);

    const N = (n) => (n === 'gnd' || n == null ? 0 : sys.idx[n]);
    const capG = makeCompanion(sys, h, prev);
    const verify = (st, alpha) => {
      if (!st || !st.x) return false;
      for (let i = 0; i < st.x.length; i++) {
        if (!isFinite(st.x[i]) || Math.abs(st.x[i]) > VMAX) return false;
      }
      const res = kclResidual(sys, st.x, t, h, GMIN, capG, N, alpha);
      return !!(res && res.ok);
    };

    const anyNonlinear = sys.comps.some((c) => c.type === 'diode' || c.type === 'led' ||
      c.type === 'zener' || c.type === 'bjt' || c.type === 'scr');

    // 1) straight Newton from the previous solution
    let r = newtonCore(sys, t, h, prev, GMIN, prev && prev.x, 1);
    if (r && (r.converged || !anyNonlinear) && verify(r, 1)) { r.converged = true; return r; }

    if (!anyNonlinear) {
      const st = r || finish(sys, new Float64Array(sys.size), t, h, prev);
      st.converged = false;
      return st;
    }

    // 2) source stepping: ramp independent sources 0 -> full scale. At alpha=0
    //    the network is passive, so this walks a continuous solution path.
    // Only ever advance from a VERIFIED solution; a failed attempt leaves a
    // poisoned iterate that would otherwise corrupt every later rung.
    const ZERO = new Float64Array(sys.size);
    let guess = (prev && prev.x) || ZERO;
    let best = null;
    const steps = [0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 1.0];
    for (const al of steps) {
      let got = null;
      for (const startX of [guess, ZERO]) {
        seedLimiters(sys.comps, best || prev);
        const r2 = newtonCore(sys, t, h, prev, GMIN, startX, al);
        if (r2 && verify(r2, al)) { got = r2; break; }
      }
      if (got) {
        best = got; guess = got.x;
        if (al === 1) { got.converged = true; return got; }
      }
    }

    // 3) gmin stepping from the best point reached so far
    const ladder = [1e-3, 1e-4, 1e-5, 1e-6, 1e-7, 1e-8, 1e-9, 1e-10, 1e-11, GMIN];
    let g = best ? best : null;
    for (const gg of ladder) {
      let got = null;
      for (const startX of [(g && g.x) || guess, ZERO]) {
        seedLimiters(sys.comps, g || prev);
        const r3 = newtonCore(sys, t, h, prev, gg, startX, 1);
        if (r3 && verify(r3, 1)) { got = r3; break; }
      }
      if (got) {
        g = got; guess = got.x;
        if (gg === GMIN) { got.converged = true; return got; }
      }
    }

    // nothing verified: report honestly, never as converged
    const out = g || best || r || finish(sys, new Float64Array(sys.size), t, h, prev);
    out.converged = false;
    return out;
  }

  /* The main SCR path is a hysteretic device, so its conducting state is
     resolved OUTSIDE Newton's inner iterations. First solve using the state
     carried from the previous accepted timestep. An off SCR may trigger from
     gate current (or forward breakover); an on SCR remains latched above IH
     and turns off below IH. The IL check is used on the initial trigger. */
  function newton(sys, t, h, prev, opts) {
    const scrs = sys.comps.filter((c) => c.type === 'scr');
    if (!scrs.length) return newtonPass(sys, t, h, prev, opts);

    const wasLatched = (prev && prev.scrOn) || {};
    for (const c of scrs) c._scrMode = wasLatched[c.id] ? 'on' : 'off';
    let r = newtonPass(sys, t, h, prev, opts);
    if (!r) return r;

    const maxPasses = Math.max(3, scrs.length * 2 + 2);
    const latch = {};
    for (let pass = 0; pass < maxPasses; pass++) {
      let changed = false;
      for (const c of scrs) {
        const anode = pinOf(c, 'a'), cathode = pinOf(c, 'k');
        const vak = (r.nodeV[anode] || 0) - (r.nodeV[cathode] || 0);
        const ia = r.branch[c.id] || 0;
        const ig = (r.elem && r.elem[c.id + ':ig']) || 0;
        const gateFired = ig >= Math.max(num(c.igt, 0.005), 0);
        const breakover = vak >= Math.max(num(c.vbo, 400), 0);

        if (c._scrMode !== 'on') {
          latch[c.id] = false;
          if (vak > 0 && (gateFired || breakover)) {
            c._scrMode = 'on';
            changed = true;
          }
          continue;
        }

        const threshold = wasLatched[c.id]
          ? Math.max(num(c.ih, 0.01), 0)
          : Math.max(num(c.il, 0.02), 0);
        if (vak > 0 && ia >= threshold) {
          latch[c.id] = true;
        } else if (vak > 0 && (gateFired || breakover)) {
          /* Gate drive can hold the device conducting while it is below IL,
             but it is not marked latched; it must turn off when the gate pulse
             is removed. */
          latch[c.id] = false;
        } else {
          c._scrMode = 'off';
          latch[c.id] = false;
          changed = true;
        }
      }
      if (!changed) {
        r.scrOn = Object.assign({}, latch);
        r.scrModes = Object.fromEntries(scrs.map((c) => [c.id, c._scrMode]));
        return r;
      }
      r = newtonPass(sys, t, h, prev, opts);
      if (!r) return r;
    }

    for (const c of scrs) {
      const anode = pinOf(c, 'a'), cathode = pinOf(c, 'k');
      const vak = (r.nodeV[anode] || 0) - (r.nodeV[cathode] || 0);
      const ia = r.branch[c.id] || 0;
      const threshold = wasLatched[c.id] ? Math.max(num(c.ih, 0.01), 0) : Math.max(num(c.il, 0.02), 0);
      latch[c.id] = c._scrMode === 'on' && vak > 0 && ia >= threshold;
    }
    r.scrOn = Object.assign({}, latch);
    r.scrModes = Object.fromEntries(scrs.map((c) => [c.id, c._scrMode]));
    return r;
  }

  function makeCompanion(sys, h, prev) {
    const capG = new Map();
    if (h > 0 && prev) {
      for (const c of sys.comps) {
        if (c.type === 'capacitor') {
          const C = Math.max(num(c.value, 1e-6), 1e-18);
          const g = C / h;
          const vprev = (prev.capV && prev.capV[c.id] !== undefined)
            ? prev.capV[c.id] : num(c.v0, 0);
          capG.set(c, { g, ieq: -g * vprev });
        } else if (c.type === 'inductor') {
          const L = Math.max(num(c.value, 1e-3), 1e-15);
          const g = h / L;
          const iprev = (prev.indI && prev.indI[c.id] !== undefined)
            ? prev.indI[c.id] : num(c.i0, 0);
          capG.set(c, { g, ieq: -iprev });
        }
      }
    }
    return capG;
  }

  function newtonCore(sys, t, h, prev, gmin, x0, alpha) {
    const A = (alpha === undefined) ? 1 : alpha;
    const { comps, idx, nn, size } = sys;
    const N = (n) => (n === 'gnd' || n == null ? 0 : idx[n]);
    const x = new Float64Array(size);
    if (x0) for (let i = 0; i < Math.min(size, x0.length); i++) {
      const v = x0[i];
      x[i] = isFinite(v) ? v : 0;
    }

    // Cold start: seed junctions near their typical forward drop. Without this,
    // Newton starts at vbe=0 where the device is electrically invisible, and the
    // node capacitance-free network has no gradient to pull it into conduction.
    if (!x0) {
      for (const c of comps) {
        if (c.type === 'diode' || c.type === 'led' || c.type === 'zener') {
          const a = N(c.from), b = N(c.to);
          if (a > 0 && !(b > 0)) x[a] = c.type === 'led' ? 1.9 : 0.6;
        } else if (c.type === 'scr') {
          const gN = N(c._gateNode), kN = N(pinOf(c, 'k'));
          if (gN > 0) x[gN] = (kN > 0 ? x[kN] : 0) + 0.6;
        } else if (c.type === 'bjt') {
          const bN = N(pinOf(c, 'b')), eN = N(pinOf(c, 'e')), cN = N(pinOf(c, 'c'));
          const sg = (c.polarity || 'npn') === 'npn' ? 1 : -1;
          if (bN > 0) x[bN] = 0.65 * sg;
          if (eN > 0) x[eN] = 0;
          if (cN > 0) x[cN] = 0.2 * sg;
        }
      }
    }

    const maxIter = 250;
    const prevSol0 = Float64Array.from(x);
    const capG = makeCompanion(sys, h, prev);

    let converged = false;
    let nonlinear = false;
    for (const c of comps) {
      const ty = c.type;
      if (ty === 'diode' || ty === 'led' || ty === 'zener' || ty === 'bjt' || ty === 'scr') { nonlinear = true; break; }
    }
    for (let iter = 0; iter < maxIter; iter++) {
      _limited = false;
      const G = Array.from({ length: size }, () => new Float64Array(size));
      const B = new Float64Array(size);

      for (let i = 1; i <= nn; i++) G[i][i] += gmin;

      for (const c of comps) {
        const ty = c.type;
        if (ty === 'resistor' || ty === 'bulb' || ty === 'pot') {
          stampG(G, N(c.from), N(c.to), 1 / Math.max(num(c.value, 1000), 1e-6));
        } else if (ty === 'switch') {
          const closed = c.closed !== undefined ? c.closed : (c.normallyClosed ? !c.pressed : c.pressed);
          stampG(G, N(c.from), N(c.to), 1 / (closed ? Math.max(num(c.ron, 0.05), 1e-3) : num(c.roff, 1e9)));
        } else if (ty === 'capacitor') {
          const a = N(c.from), b = N(c.to);
          if (capG.has(c)) { const d = capG.get(c); stampG(G, a, b, d.g); stampI(B, a, b, d.ieq); }
          else stampG(G, a, b, 1e-12);
        } else if (ty === 'inductor') {
          const a = N(c.from), b = N(c.to);
          if (capG.has(c)) { const d = capG.get(c); stampG(G, a, b, d.g); stampI(B, a, b, -d.ieq); }
          else stampG(G, a, b, 1e6);
        } else if (ty === 'vsource') {
          const a = N(c.from), b = N(c.to), k = c._br;
          const v = srcValue(c, t === null ? 0 : t) * A;
          if (a > 0) { G[a][k] += 1; G[k][a] += 1; }
          if (b > 0) { G[b][k] -= 1; G[k][b] -= 1; }
          B[k] += v;
        } else if (ty === 'isource') {
          stampI(B, N(c.from), N(c.to), srcValue(c, t === null ? 0 : t) * A);
        } else if (ty === 'diode' || ty === 'led' || ty === 'zener') {
          stampDiode(G, B, c, x, N);
        } else if (ty === 'scr') {
          stampScr(G, B, c, x, N);
        } else if (ty === 'bjt') {
          stampBjt(G, B, c, x, N);
        } else if (ty === 'opamp') {
          stampOpamp(G, B, c, x, N);
        }
      }

      const sol = solveCompact(G, B);
      if (!sol || !isFiniteVec(sol)) return null;

      let blown = false;
      for (let i = 0; i < size; i++) {
        if (!isFinite(sol[i])) { blown = true; break; }
        if (Math.abs(sol[i]) > VMAX) { blown = true; break; }
      }
      if (blown) return finish(sys, Float64Array.from(prevSol0), t, h, prev);
      const prevSol = Float64Array.from(x);
      // Damp only the node-voltage rows: those are where an exponential device
      // can throw Newton far out of range. Branch-current rows (voltage
      // sources, op-amps) are solved exactly and must take the full step,
      // otherwise their residual never satisfies the convergence test.
      let worstNode = 0;
      for (let i = 1; i <= nn; i++) {
        const d = Math.abs(sol[i] - x[i]);
        const m = Math.max(Math.abs(sol[i]), Math.abs(x[i]), 0.2);
        if (d / m > worstNode) worstNode = d / m;
      }
      const dampNode = worstNode > 4 ? 0.4 : (worstNode > 1.5 ? 0.75 : 1.0);
      // Hard clamp while a junction limiter is active. Without it, a limited
      // device behaves as a current source and Newton "marches" the node past
      // the operating point (the classic limiter deadlock).
      const stepCap = _limited ? 0.25 : Infinity;
      for (let i = 0; i < size; i++) {
        if (i >= 1 && i <= nn) {
          let d = dampNode * (sol[i] - x[i]);
          if (Math.abs(d) > stepCap) d = Math.sign(d) * stepCap;
          x[i] += d;
        } else {
          x[i] = sol[i];
        }
      }
      if (optsTrace) optsTrace(iter, x, _limited);

      // Genuine convergence test: rebuild the network at x with the limiters
      // OFF and measure the KCL residual of the real device equations.
      // delta test (reltol 1e-3, vntol 1e-6) together with the residual test
      let deltaOK = true;
      for (let i = 1; i < size; i++) {
        const d = Math.abs(sol[i] - prevSol[i]);
        const tol = 1e-3 * Math.max(Math.abs(sol[i]), Math.abs(prevSol[i])) + 1e-6;
        if (d > tol) { deltaOK = false; break; }
      }
      if (deltaOK) {
        const res2 = kclResidual(sys, x, t, h, gmin, capG, N, A);
        if (res2 && res2.ok && (nonlinear ? iter > 1 : true)) { converged = true; break; }
      }
      // steady monotone progress with shrinking steps: accept on iteration cap
      if (iter === maxIter - 1) {
        const res3 = kclResidual(sys, x, t, h, gmin, capG, N, A);
        if (res3 && res3.ok) { converged = true; }
      }
    }
    const st = finish(sys, x, t, h, prev);
    st.converged = converged;
    return st;
  }

  /* KCL residual of the actual (unlimited) device equations at solution x. */
  function kclResidual(sys, x, t, h, gmin, capG, N, alpha) {
    const A = (alpha === undefined) ? 1 : alpha;
    const { comps, nn, size } = sys;
    _noLimit = true;
    try {
      const G = Array.from({ length: size }, () => new Float64Array(size));
      const B = new Float64Array(size);
      for (let i = 1; i <= nn; i++) G[i][i] += gmin;
      for (const c of comps) {
        const ty = c.type;
        if (ty === 'resistor' || ty === 'bulb' || ty === 'pot') {
          stampG(G, N(c.from), N(c.to), 1 / Math.max(num(c.value, 1000), 1e-6));
        } else if (ty === 'switch') {
          const closed = c.closed !== undefined ? c.closed : (c.normallyClosed ? !c.pressed : c.pressed);
          stampG(G, N(c.from), N(c.to), 1 / (closed ? Math.max(num(c.ron, 0.05), 1e-3) : num(c.roff, 1e9)));
        } else if (ty === 'capacitor') {
          const a = N(c.from), b = N(c.to);
          if (capG.has(c)) { const d = capG.get(c); stampG(G, a, b, d.g); stampI(B, a, b, d.ieq); }
          else stampG(G, a, b, 1e-12);
        } else if (ty === 'inductor') {
          const a = N(c.from), b = N(c.to);
          if (capG.has(c)) { const d = capG.get(c); stampG(G, a, b, d.g); stampI(B, a, b, -d.ieq); }
          else stampG(G, a, b, 1e6);
        } else if (ty === 'vsource') {
          const a = N(c.from), b = N(c.to), k = c._br;
          const v = srcValue(c, t === null ? 0 : t) * A;
          if (a > 0) { G[a][k] += 1; G[k][a] += 1; }
          if (b > 0) { G[b][k] -= 1; G[k][b] -= 1; }
          B[k] += v;
        } else if (ty === 'isource') {
          stampI(B, N(c.from), N(c.to), srcValue(c, t === null ? 0 : t) * A);
        } else if (ty === 'diode' || ty === 'led' || ty === 'zener') {
          stampDiode(G, B, c, x, N);
        } else if (ty === 'scr') {
          stampScr(G, B, c, x, N);
        } else if (ty === 'bjt') {
          stampBjt(G, B, c, x, N);
        } else if (ty === 'opamp') {
          stampOpamp(G, B, c, x, N);
        }
      }
      // SPICE convergence test: |residual| <= reltol*|row scale| + abstol.
      // The absolute floor is what rejects "solutions" built on 1e18 scaling
      // where two enormous terms happen to cancel in double precision.
      let worst = 0;
      for (let i = 1; i < size; i++) {
        let r2 = -B[i], scale = Math.abs(B[i]);
        for (let k = 1; k < size; k++) {
          const gk = G[i][k];
          if (gk) { r2 += gk * x[k]; scale += Math.abs(gk * x[k]); }
        }
        const tol = 1e-7 * scale + 1e-9;
        const excess = (Math.abs(r2) - tol) / tol;
        if (!isFinite(excess)) return { ok: false, worst: Infinity };
        if (excess > worst) worst = excess;
      }
      return { ok: worst <= 0, worst };
    } finally { _noLimit = false; }
  }

  let optsTrace = null;

  function isFiniteVec(v) {
    for (let i = 0; i < v.length; i++) if (!isFinite(v[i])) return false;
    return true;
  }
  // nudge junction limiters back toward the true node voltages between solves
  function limitState(comps) {
    for (const c of comps) {
      if (c._vj !== undefined) c._vj *= 0.5;
      if (c._vbe !== undefined) c._vbe *= 0.5;
      if (c._vbc !== undefined) c._vbc *= 0.5;
    }
  }

  /* SPICE pn junction voltage limiting: keeps Newton from overshooting an
     exponential by more than ~one decade per iteration. */
  let _limited = false;
  let _noLimit = false;
  function pnjlim(vnew, vold, vt, vcrit) {
    if (_noLimit) return vnew;
    if (!(vnew > vcrit) || Math.abs(vnew - vold) <= 2 * vt) return vnew;
    _limited = true;
    if (vold > 0) {
      const arg = 1 + (vnew - vold) / vt;
      return arg > 0 ? vold + vt * Math.log(arg) : vcrit;
    }
    return vnew > vcrit ? vt * Math.log(Math.max(vnew, 1e-12) / vt) : vnew;
  }
  function vcritOf(Is, nVt) { return nVt * Math.log(nVt / (Math.SQRT2 * Math.max(Is, 1e-30))); }

  function stampDiode(G, B, c, x, N) {
    const a = N(c.from), b = N(c.to);
    const isLed = c.type === 'led', isZ = c.type === 'zener';
    const Is = Math.max(num(c.is, isLed ? 1e-21 : 1e-14), 1e-26);
    const nVt = num(c.n, isLed ? 1.8 : 1.05) * VT;
    const Rs = Math.max(num(c.rs, 0), 0);
    const gminD = 1e-10;
    const vcrit = vcritOf(Is, nVt);

    const va = x[a] || 0, vb = x[b] || 0;
    let vd = va - vb;
    // limit against the value used on the previous iteration
    const vold = c._vj === undefined ? 0 : c._vj;
    vd = pnjlim(vd, vold, nVt, vcrit);
    if (!_noLimit) c._vj = vd;

    const eF = safeExp(vd / nVt);
    let id = Is * (eF - 1) + gminD * vd;
    let gd = Is / nVt * eF + gminD;
    if (isZ) {
      // reverse breakdown as a smooth linear knee: I = softplus(-vd - vbr)/Rz
      const vbr = Math.abs(num(c.vbr, num(c.vz, 5.1)));
      const Rz = Math.max(num(c.rz, 5), 0.05);
      const gz = 1 / Rz;
      const x = (-vd - vbr) / KNEE;
      const sp = x > 30 ? x : Math.log(1 + Math.exp(x));     // softplus
      const sig = x > 30 ? 1 : 1 / (1 + Math.exp(-x));
      id -= gz * KNEE * sp;
      gd += gz * sig;
    }
    // junction only (any series resistance is a separate resistor element)
    stampG(G, a, b, gd);
    stampI(B, a, b, id - gd * vd);
  }

  function scrGateCurrent(c, vgk) {
    const Is = Math.max(num(c.gateIs, 1e-14), 1e-26);
    const nVt = Math.max(num(c.gateN, 1.05), 0.2) * VT;
    return Is * (safeExp(vgk / nVt) - 1) + 1e-10 * vgk;
  }

  function stampScr(G, B, c, x, N) {
    const a = N(pinOf(c, 'a')), k = N(pinOf(c, 'k'));
    const g = N(c._gateNode), kc = N(pinOf(c, 'k'));
    const Is = Math.max(num(c.gateIs, 1e-14), 1e-26);
    const nVt = Math.max(num(c.gateN, 1.05), 0.2) * VT;
    const vcrit = vcritOf(Is, nVt);
    const raw = (x[g] || 0) - (x[kc] || 0);
    const vold = c._vgk === undefined ? 0 : c._vgk;
    const vgk = pnjlim(raw, vold, nVt, vcrit);
    if (!_noLimit) c._vgk = vgk;
    const e = safeExp(vgk / nVt);
    const ig = Is * (e - 1) + 1e-10 * vgk;
    const gg = Is / nVt * e + 1e-10;
    stampG(G, g, kc, gg);
    stampI(B, g, kc, ig - gg * vgk);

    if (c._scrMode === 'on') {
      const ron = Math.max(num(c.ron, 0.05), 1e-4);
      const von = Math.max(num(c.von, 1.0), 0);
      const gm = 1 / ron;
      stampG(G, a, k, gm);
      stampI(B, a, k, -gm * von);
    } else {
      const roff = Math.max(num(c.roff, 1e9), 1);
      stampG(G, a, k, 1 / roff);
    }
  }

  function stampBjt(G, B, c, x, N) {
    const cN = N(pinOf(c, 'c')), bN = N(pinOf(c, 'b')), eN = N(pinOf(c, 'e'));
    const npn = (c.polarity || 'npn') === 'npn';
    const Is = Math.max(num(c.is, 1e-15), 1e-22);
    const beta = Math.max(num(c.beta, num(c.hfe, 100)), 1);
    const br = Math.max(num(c.betaR, 1), 1);
    const vaf = Math.max(num(c.vaf, 0), 0);
    const s = npn ? 1 : -1;
    const V = (n) => (n > 0 ? x[n] || 0 : 0);
    const vcrit = vcritOf(Is, VT);

    // node voltages of this iterate
    const Vc = V(cN), Vb = V(bN), Ve = V(eN);

    // junction voltages, limited to ~one decade of change per iteration
    let vbe = pnjlim(s * (Vb - Ve), c._vbe === undefined ? 0 : c._vbe, VT, vcrit);
    let vbc = pnjlim(s * (Vb - Vc), c._vbc === undefined ? 0 : c._vbc, VT, vcrit);
    if (!_noLimit) { c._vbe = vbe; c._vbc = vbc; }

    // device currents at the limited point (device coordinates)
    const eF = safeExp(vbe / VT);
    const eR = safeExp(vbc / VT);
    const iF = Is * (eF - 1);
    const iR = Is * (eR - 1);
    let Ic = iF - iR * (1 + 1 / br);
    let Ib = iF / beta + iR / br;

    // dynamic resistance of each junction at the limiting point
    const gmF = Is / VT * eF;          // d iF / d vbe
    const gmR = Is / VT * eR;          // d iR / d vbc

    // Early effect: output conductance across C-E
    let go = 0;
    const vce = vbe - vbc;
    if (vaf > 0 && vce > -vaf) go = Math.max(iF, 0) / (beta * (vaf + vce) + beta * 1e-9);

    // element currents actually injected, device -> node convention
    Ic *= s; Ib *= s;
    const Ie = -(Ic + Ib);

    // Jacobian of [Ic, Ib, Ie] w.r.t. node voltages [Vc, Vb, Ve]
    // dvbe/dVb = s, dvbe/dVe = -s ; dvbc/dVb = s, dvbc/dVc = -s.
    // Injected currents already carry one factor of s, so every derivative
    // below carries s*s = +1 — identical for NPN and PNP.
    const dIcdVc = gmR * (1 + 1 / br);
    const dIcdVb = gmF - gmR * (1 + 1 / br);
    const dIcdVe = -gmF;
    const dIbdVc = gmR / br;
    const dIbdVb = gmF / beta + gmR / br;
    const dIbdVe = -gmF / beta;
    const J = [
      [dIcdVc, dIcdVb, dIcdVe],
      [dIbdVc, dIbdVb, dIbdVe],
      [0, 0, 0]
    ];
    for (let k = 0; k < 3; k++) J[2][k] = -(J[0][k] + J[1][k]);
    if (go > 0) {
      // conductance from C to E
      J[0][0] += go; J[0][2] -= go;
      J[2][0] -= go; J[2][2] += go;
      Ic += go * (Vc - Ve);
      const Ie2 = -(Ic + Ib);
      // recompute equivalent using the updated Ic
      var Ie_use = Ie2;
    }
    const Iel = [Ic, Ib, (typeof Ie_use === 'number' ? Ie_use : Ie)];

    // Equivalent Norton built from the LIMITED junction voltages so that the
    // companion source stays bounded even when the node voltages are far off.
    const Vnode = [s * (vbe - vbc), s * vbe, 0];   // Vc, Vb, Ve at the limited point
    const nd = [cN, bN, eN];
    for (let r = 0; r < 3; r++) {
      let eq = Iel[r];
      for (let k = 0; k < 3; k++) eq -= J[r][k] * Vnode[k];
      for (let k = 0; k < 3; k++) {
        const g = J[r][k];
        if (g && nd[r] > 0 && nd[k] > 0) G[nd[r]][nd[k]] += g;
      }
      if (nd[r] > 0) B[nd[r]] -= eq;
    }
  }

  /* An ideal op-amp with output rails. One row per op-amp, one unknown (the
     current it pushes out), and the row says exactly one thing:
         V(out) - A*(V(in+) - V(in-)) = 0
     It is a voltage-controlled VOLTAGE source. The previous version also wrote
     A*(vp-vm) into the right-hand side, so the same gain was counted twice:
     with the library's gain of 1e6 a 0.2 V input demanded 400 kV, the clamp
     caught it, the linearisation then switched itself off, and the row
     degenerated to "V(out) = whatever it already was". Every current in the
     inverting amplifier solved to ~1e-19 A, which is why that circuit drew no
     electrons at all. Never mix a solved value into B and its dependence into
     G for the same device — pick one form. */
  function stampOpamp(G, B, c, x, N) {
    const p = N(pinOf(c, 'in+')), m = N(pinOf(c, 'in-')),
      o = N(pinOf(c, 'out')), k = c._br;
    const A = num(c.gain, 1e5);
    const vcc = num(c.vcc, num(c.rail, 15)), vee = -Math.abs(num(c.vee, num(c.rail, 15)));

    /* KCL: the branch current k is the current the output sources into `out`. */
    if (o > 0) { G[o][k] += 1; G[k][o] += 1; }

    /* Linear region: V(out) - A*(V+ - V-) = 0. */
    const vp = x[p] || 0, vm = x[m] || 0;
    const want = A * (vp - vm);
    const headroom = vcc - 0.1, floor = vee + 0.1;
    const clamped = want > headroom || want < floor;

    if (!clamped) {
      if (p > 0) G[k][p] -= A;
      if (m > 0) G[k][m] += A;
      return;
    }

    /* Saturated: the output is a fixed rail voltage, so the row becomes
       V(out) = rail and carries no input dependence. */
    B[k] += want > headroom ? headroom : floor;
  }

  /* extract results from solution vector */
  function finish(sys, x, t, h, prev) {
    const { comps, nodes, nn, map } = sys;
    const V = (n) => (n === 'gnd' || n == null ? 0 : x[sys.idx[n]] || 0);
    const nodeV = {};
    for (const n of nodes) nodeV[n] = n === 'gnd' ? 0 : x[sys.idx[n]] || 0;

    const elem = {};          // expanded element currents
    for (const c of comps) {
      let i = 0;
      const a = num(nodeV[c.from], 0), b = num(nodeV[c.to], 0);
      if (c.type === 'vsource' || c.type === 'opamp') i = x[c._br] || 0;
      /* A current source pushes a known current from `from` to `to`. Its branch
         current is that value — it was never recorded, so it always read 0. */
      else if (c.type === 'isource') {
        i = srcValue(c, t === null || t === undefined ? 0 : t);
      }
      else if (c.type === 'resistor' || c.type === 'bulb' || c.type === 'pot') {
        i = (a - b) / Math.max(num(c.value, 1000), 1e-6);
      } else if (c.type === 'inductor') {
        if (h > 0 && prev) {
          const L = Math.max(num(c.value, 1e-3), 1e-15);
          const ip = (prev.indI && prev.indI[c.id]) || 0;
          i = ip + (h / L) * (a - b);
        }
      } else if (c.type === 'capacitor') {
        if (h > 0 && prev) {
          const C = Math.max(num(c.value, 1e-6), 1e-18);
          const vp = (prev.capV && prev.capV[c.id]) || 0;
          i = (C / h) * ((a - b) - vp);
        }
      } else if (c.type === 'switch') {
        const closed = c.closed !== undefined ? c.closed : (c.normallyClosed ? !c.pressed : c.pressed);
        i = (a - b) / (closed ? Math.max(num(c.ron, 0.05), 1e-3) : num(c.roff, 1e9));
      } else if (c.type === 'diode' || c.type === 'led' || c.type === 'zener') {
        const vd = a - b;
        const Is = Math.max(num(c.is, c.type === 'led' ? 1e-21 : 1e-14), 1e-26);
        const nVt = num(c.n, c.type === 'led' ? 1.8 : 1.05) * VT;
        i = Is * (safeExp(vd / nVt) - 1);
        if (c.type === 'zener') {
          const vbr = Math.abs(num(c.vbr, num(c.vz, 5.1)));
          const Rz = Math.max(num(c.rz, 5), 0.05);
          const xx = (-vd - vbr) / KNEE;
          i -= (KNEE / Rz) * (xx > 30 ? xx : Math.log(1 + Math.exp(xx)));
        }
      } else if (c.type === 'scr') {
        const anode = pinOf(c, 'a'), cathode = pinOf(c, 'k');
        const vak = (nodeV[anode] || 0) - (nodeV[cathode] || 0);
        const ron = Math.max(num(c.ron, 0.05), 1e-4);
        i = c._scrMode === 'on'
          ? (vak - Math.max(num(c.von, 1.0), 0)) / ron
          : vak / Math.max(num(c.roff, 1e9), 1);
        const vgk = (nodeV[c._gateNode] || 0) - (nodeV[cathode] || 0);
        elem[c.id + ':ig'] = scrGateCurrent(c, vgk);
      } else if (c.type === 'bjt') {
        const cN = pinOf(c, 'c'), bN = pinOf(c, 'b'), eN = pinOf(c, 'e');
        const npn = (c.polarity || 'npn') === 'npn';
        const sg = npn ? 1 : -1;
        const Is = Math.max(num(c.is, 1e-15), 1e-22), beta = Math.max(num(c.beta, num(c.hfe, 100)), 1);
        const vbe = sg * ((nodeV[bN] || 0) - (nodeV[eN] || 0));
        const vbc = sg * ((nodeV[bN] || 0) - (nodeV[cN] || 0));
        const iF = Is * (safeExp(vbe / VT) - 1);
        const iR = Is * (safeExp(vbc / VT) - 1);
        i = sg * (iF - iR * (1 + 1 / Math.max(num(c.betaR, 1), 1)));
        elem[c.id + ':ib'] = sg * (iF / beta + iR / beta);
      }
      elem[c.id] = i;
    }

    // collapse back to the original component ids
    const branch = {}, cur = {};
    for (const cid in map) {
      const m = map[cid];
      const i = m.rs ? (elem[m.rs] || 0) : (elem[m.j] || 0);
      branch[cid] = i; cur[cid] = i;
    }
    const scrOn = {};
    for (const c of comps) {
      if (!c._internal && branch[c.id] === undefined) branch[c.id] = elem[c.id] || 0;
      if (c.type === 'bjt') cur[c.id + ':ib'] = elem[c.id + ':ib'];
      if (c.type === 'scr') {
        scrOn[c.id] = c._scrMode === 'on';
        cur[c.id + ':ig'] = elem[c.id + ':ig'] || 0;
      }
    }

    const capV = {}, indI = {};
    for (const c of comps) {
      if (c.type === 'capacitor') capV[c.id] = (nodeV[c.from] || 0) - (nodeV[c.to] || 0);
      else if (c.type === 'inductor') indI[c.id] = elem[c.id] || 0;
    }
    return {
      x, nodeV, branch, elem, cur, t, capV, indI, scrOn,
      Vs: nodeV,
      V: (n) => nodeV[n] || 0,
      I: (c) => branch[c.id] || 0
    };
  }

  /* ------------------------------ analyses -------------------------------- */
  function op(circuit) {
    const sys = build(circuit);
    const r = newton(sys, null, 0, null, {});
    if (!r) return null;
    const power = {}, gateCurrents = {};
    for (const c of (circuit.components || [])) {
      const i = r.branch[c.id] || 0;
      const from = c.type === 'scr' ? pinOf(c, 'a') : c.from;
      const to = c.type === 'scr' ? pinOf(c, 'k') : c.to;
      const v = (r.V(from) || 0) - (r.V(to) || 0);
      power[c.id] = Math.abs(v * i);
      if (c.type === 'scr') gateCurrents[c.id] = (r.elem && r.elem[c.id + ':ig']) || 0;
    }
    return { nodeV: r.nodeV, currents: r.branch, gateCurrents, scrOn: r.scrOn || {}, power, ok: true };
  }

  function tran(circuit, stop, step, onProgress) {
    const sys = build(circuit);
    const n = Math.min(Math.max(Math.round(stop / step), 2), 200000);
    const h = stop / n;
    const t = [], traces = {};
    const names = sys.nodes.filter((x) => x !== 'gnd' && !/:/.test(x));
    for (const nm of names) traces[nm] = new Float64Array(n + 1);
    const cur = {}, scrOn = {};
    for (const c of sys.comps) {
      cur[c.id] = new Float64Array(n + 1);
      if (c.type === 'scr') {
        cur[c.id + ':ig'] = new Float64Array(n + 1);
        scrOn[c.id] = new Uint8Array(n + 1);
      }
    }

    // initial DC operating point (used for node voltages only)
    let prev = newton(sys, 0, 0, null, {});
    if (!prev) return { ok: false, error: 'DC operating point failed' };
    // energy-storage elements start at their declared initial conditions
    prev.capV = {}; prev.indI = {};
    for (const c of sys.comps) {
      if (c.type === 'capacitor') prev.capV[c.id] = num(c.v0, 0);
      else if (c.type === 'inductor') prev.indI[c.id] = num(c.i0, 0);
    }
    t.push(0);
    for (const nm of names) traces[nm][0] = num(prev.nodeV[nm], 0);
    for (const c of sys.comps) {
      cur[c.id][0] = prev.branch[c.id] || 0;
      if (c.type === 'scr') {
        cur[c.id + ':ig'][0] = (prev.elem && prev.elem[c.id + ':ig']) || 0;
        scrOn[c.id][0] = prev.scrOn && prev.scrOn[c.id] ? 1 : 0;
      }
    }

    let rejected = 0;
    for (let i = 1; i <= n; i++) {
      const tt = i * h;
      let s = newton(sys, tt, h, prev, {});
      if (!s || !s.converged) {
        // Newton failed: subdivide this step until it converges
        let okS = null;
        for (let sub = 2; sub <= 32 && !okS; sub *= 2) {
          let p = prev; const hs = h / sub;
          let good = true;
          for (let k = 1; k <= sub; k++) {
            p = newton(sys, tt - h + k * hs, hs, p, {});
            if (!p || !p.converged) { good = false; break; }
          }
          if (good) okS = p;
        }
        if (okS) s = okS; else { rejected++; s = prev; }
      }
      prev = s;
      t.push(tt);
      for (const nm of names) traces[nm][i] = s.nodeV[nm] || 0;
      for (const c of sys.comps) {
        cur[c.id][i] = s.branch[c.id] || 0;
        if (c.type === 'scr') {
          cur[c.id + ':ig'][i] = (s.elem && s.elem[c.id + ':ig']) || 0;
          scrOn[c.id][i] = s.scrOn && s.scrOn[c.id] ? 1 : 0;
        }
      }
      if (onProgress && i % 500 === 0) onProgress(i / n);
    }
    // Collapse expanded ids back to the ones the user supplied. A device split
    // into "D1:d" (junction) and "D1:rs" (series) reports the junction current,
    // because that is the only one that is physically meaningful.
    const curOrig = {};
    for (const cid in cur) {
      const parts = cid.split(':');
      if (parts.length === 1 || parts[1] === 'ig') { curOrig[cid] = cur[cid]; continue; }
      const base = parts[0], role = parts[1];
      const priority = { d: 3, j: 3, rs: 1, a: 2, b: 2 }[role] || 0;
      if (!curOrig[base] || priority > (curOrig['__prio_' + base] || 0)) {
        curOrig[base] = cur[cid];
        curOrig['__prio_' + base] = priority;
      }
    }
    for (const k in curOrig) if (k.startsWith('__prio_')) delete curOrig[k];
    const out = { ok: true, t: Float64Array.from(t), traces, cur, curOrig, scrOn, nodes: names };
    if (rejected) out.warnings = [`${rejected} time step(s) did not converge`];
    return out;
  }

  function ac(circuit, fstart, fstop, points) {
    const sys = build(circuit);
    const opRes = newton(sys, null, 0, null, {});
    if (!opRes) return { ok: false, error: 'op failed' };
    const dec = Math.max(Math.round(points || 30), 5);
    const f1 = Math.max(fstart, 1e-3), f2 = Math.max(fstop, f1 * 1.000001);
    const perDec = Math.pow(10, (Math.log10(f2) - Math.log10(f1)) / dec);
    const freqs = [];
    if (near(f1, f2)) freqs.push(f1);
    else { for (let f = f1; f <= f2 * 1.000001 && freqs.length < 5000; f *= perDec) freqs.push(f); }
    if (freqs.length === 0) freqs.push(f1);

    // find the driving source (first vsource with wave!=dc or explicit ac)
    const src = sys.comps.find((c) => c.type === 'vsource' && (c.ac || (c.wave && c.wave !== 'dc')));
    const srcComp = src || sys.comps.find((c) => c.type === 'vsource');

    const N = (n) => (n === 'gnd' || n == null ? 0 : sys.idx[n]);
    const nn = sys.nn, size = sys.size;
    const results = { f: freqs, mag: {}, phase: {} };

    for (let fi = 0; fi < freqs.length; fi++) {
      const f = freqs[fi], w = 2 * Math.PI * f;
      const A = Array.from({ length: size }, () => Array.from({ length: size }, () => [0, 0]));
      const B = Array.from({ length: size }, () => [0, 0]);

      for (let i = 0; i <= nn; i++) A[i][i][0] += GMIN;

      for (const c of sys.comps) {
        const ty = c.type;
        const a = N(c.from), b = N(c.to);
        const addAdmNodes = (na, nb, y) => {
          if (na > 0) A[na][na][0] += y[0], A[na][na][1] += y[1];
          if (nb > 0) A[nb][nb][0] += y[0], A[nb][nb][1] += y[1];
          if (na > 0 && nb > 0) {
            A[na][nb][0] -= y[0]; A[na][nb][1] -= y[1];
            A[nb][na][0] -= y[0]; A[nb][na][1] -= y[1];
          }
        };
        const addAdm = (y) => addAdmNodes(a, b, y);
        if (ty === 'resistor' || ty === 'bulb' || ty === 'pot') {
          const g = 1 / Math.max(num(c.value, 1000), 1e-6);
          addAdm([g, 0]);
        } else if (ty === 'capacitor') {
          const C = Math.max(num(c.value, 1e-6), 1e-18);
          addAdm([0, w * C]);
        } else if (ty === 'inductor') {
          const L = Math.max(num(c.value, 1e-3), 1e-15);
          if (Math.abs(w * L) < 1e-12) { addAdm([1e12, 0]); }
          else addAdm([0, -1 / (w * L)]);
        } else if (ty === 'switch') {
          const closed = c.closed !== undefined ? c.closed : (c.normallyClosed ? !c.pressed : c.pressed);
          addAdm([1 / (closed ? Math.max(num(c.ron, 0.05), 1e-3) : num(c.roff, 1e9)), 0]);
        } else if (ty === 'vsource') {
          const k = c._br;
          if (a > 0) { A[a][k][0] += 1; A[k][a][0] += 1; }
          if (b > 0) { A[b][k][0] -= 1; A[k][b][0] -= 1; }
          if (c === srcComp) B[k][0] += num(c.acAmp, num(c.amp, 1));
        } else if (ty === 'isource') {
          const i = num(c.acAmp, num(c.amp, 1e-3));
          if (a > 0) B[a][0] -= i;
          if (b > 0) B[b][0] += i;
        } else if (ty === 'diode' || ty === 'led' || ty === 'zener') {
          // small-signal conductance at op point
          const vd = (opRes.nodeV[c.from] || 0) - (opRes.nodeV[c.to] || 0);
          const Is = Math.max(num(c.is, ty === 'led' ? 1e-21 : 1e-14), 1e-26);
          const nVt = num(c.n, ty === 'led' ? 1.8 : 1.05) * VT;
          let g = Is / nVt * safeExp(vd / nVt);
          if (ty === 'zener') {
            const vbr = Math.abs(num(c.vbr, num(c.vz, 5.1)));
            g += num(c.isr, 1e-6) / (2 * VT) * safeExp((-vd - vbr) / (2 * VT));
          }
          const Rs = Math.max(num(c.rs, 0.5), 1e-3);
          addAdm([g / (1 + g * Rs), 0]);
        } else if (ty === 'scr') {
          const anode = N(pinOf(c, 'a')), cathode = N(pinOf(c, 'k'));
          const mainG = opRes.scrOn && opRes.scrOn[c.id]
            ? 1 / Math.max(num(c.ron, 0.05), 1e-4)
            : 1 / Math.max(num(c.roff, 1e9), 1);
          addAdmNodes(anode, cathode, [mainG, 0]);
          const gateNode = N(c._gateNode);
          const vgk = (opRes.nodeV[c._gateNode] || 0) - (opRes.nodeV[pinOf(c, 'k')] || 0);
          const nVt = Math.max(num(c.gateN, 1.05), 0.2) * VT;
          const gateG = Math.max(num(c.gateIs, 1e-14), 1e-26) / nVt * safeExp(vgk / nVt) + 1e-10;
          addAdmNodes(gateNode, cathode, [gateG, 0]);
        } else if (ty === 'bjt') {
          const cN = pinOf(c, 'c'), bN = pinOf(c, 'b'), eN = pinOf(c, 'e');
          const npn = (c.polarity || 'npn') === 'npn';
          const s = npn ? 1 : -1;
          const Is = Math.max(num(c.is, 1e-14), 1e-20), beta = Math.max(num(c.beta, num(c.hfe, 100)), 1);
          const vbe = s * ((opRes.nodeV[bN] || 0) - (opRes.nodeV[eN] || 0));
          const gm = Is / VT * safeExp(vbe / VT);
          const gpi = gm / beta;
          const gce = num(c.vaf, 0) > 0 ? gm / (num(c.vaf) * beta) : 1e-9;
          const nd = [N(cN), N(bN), N(eN)];
          const J = [[gce, gm, -gm], [0, gpi, -gpi], [-gce, -(gm + gpi), gm + gpi]];
          for (let r = 0; r < 3; r++) for (let k2 = 0; k2 < 3; k2++) {
            if (nd[r] > 0 && nd[k2] > 0) A[nd[r]][nd[k2]][0] += J[r][k2];
          }
        } else if (ty === 'opamp') {
          const p = N(pinOf(c, 'in+')), m = N(pinOf(c, 'in-')), o = N(pinOf(c, 'out')), k = c._br;
          const A2 = num(c.gain, 1e5);
          if (o > 0) { A[o][k][0] += 1; A[k][o][0] += 1; }
          if (p > 0) A[k][p][0] -= A2;
          if (m > 0) A[k][m][0] += A2;
        }
      }
      const sol = solveCompactC(A, B);
      if (!sol) { continue; }
      const vinAmp = num(srcComp && (srcComp.acAmp !== undefined ? srcComp.acAmp : srcComp.amp), 1) || 1;
      const cplx = (n) => (n === 'gnd' || n == null ? [0, 0] : sol[sys.idx[n]]);
      for (const nm of sys.nodes) {
        if (nm === 'gnd' || /:/.test(nm)) continue;
        if (!results.mag[nm]) { results.mag[nm] = []; results.phase[nm] = []; }
        const [re, im] = cplx(nm);
        const mag = Math.sqrt(re * re + im * im);
        results.mag[nm].push(20 * Math.log10(Math.max(mag / vinAmp, 1e-15)));
        results.phase[nm].push(Math.atan2(im, re) * 180 / Math.PI);
      }
    }
    return { ok: true, ...results, inputNode: srcComp ? srcComp.from : null, vinAmp: num(srcComp && srcComp.amp, 1) };
  }

  /* DC sweep with up to 2 nested sweeps; evaluates V(node) / I(comp) exprs */
  function dcSweep(circuit, sweeps, xExpr, yExpr, seriesExpr) {
    const seqs = sweeps.slice(0, 2).map((s) => {
      const out = [];
      const n = Math.min(Math.max(Math.round((s.to - s.from) / (s.step || 0.1)) + 1, 2), 800);
      const st = (s.to - s.from) / (n - 1);
      for (let i = 0; i < n; i++) out.push(s.from + i * st);
      return out;
    });
    if (!seqs[0]) return { ok: false, error: 'no sweep' };
    const inner = seqs[1] || null;

    const autoX = !xExpr || xExpr === 'sweep' || xExpr === 'auto';
    const evalExpr = (expr, res) => {
      if (expr == null) return NaN;
      const e = String(expr).trim();
      let m = e.match(/^-?\s*V\s*\(\s*([A-Za-z0-9_]+)\s*\)$/);
      if (m) return (res.nodeV[m[1]] || 0) * (e.startsWith('-') ? -1 : 1);
      m = e.match(/^-?\s*I\s*\(\s*([A-Za-z0-9_]+)\s*\)$/);
      if (m) return (res.branch[m[1]] || 0) * (e.startsWith('-') ? -1 : 1);
      m = e.match(/^-?[\d.eE+-]+$/);
      if (m) return parseFloat(e);
      return NaN;
    };

    const curves = [];
    // families: one curve per value of sweep #2 (if present); x axis walks sweep #1
    const famSeq = inner || [null];

    /* One clone and one restore per curve, not per point: the old version
       deep-copied the whole circuit and rebuilt the system 120 times, which
       made the transfer curve 250 ms on its own. Also hand each point the
       previous solution as its starting guess, so Newton continues along the
       curve instead of restarting cold and running source stepping. */
    const applySweepTo = (cc, sw, val) => {
      if (!cc) return;
      if (cc.type === 'vsource' || cc.type === 'isource') {
        cc.wave = 'dc'; cc.value = val; cc.amp = val;
      } else if (cc.type === 'resistor' || cc.type === 'pot' || cc.type === 'bulb') {
        cc.value = val;
      } else if (cc.type === 'capacitor' || cc.type === 'inductor') {
        cc.value = val;
      } else if (cc.type === 'zener') {
        cc.vbr = val;
      }
    };

    for (const fv of famSeq) {
      const xs = [], ys = [];
      let lastRes = null;
      for (const xv of seqs[0]) {
        const comp = { components: circuit.components.map((c) => Object.assign({}, c)) };
        const applySweep = (sw, val) => {
          applySweepTo(comp.components.find((k) => k.id === sw.component), sw, val);
        };
        applySweep(sweeps[0], xv);
        if (inner) applySweep(sweeps[1], fv);
        const sys = build(comp);
        const r = newton(sys, null, 0, lastRes ? { x: lastRes.x } : null, {});
        if (!r) { xs.push(NaN); ys.push(NaN); continue; }
        lastRes = r;
        xs.push(autoX ? xv : evalExpr(xExpr, r));
        ys.push(evalExpr(yExpr, r));
      }
      curves.push({
        label: inner ? fmtSweepLabel(sweeps[1], fv) : 'output',
        x: xs, y: ys
      });
      // remember the swept-variable values for axis labelling
      if (!curves.xv) { curves.xv = []; }
      if (fv === famSeq[0]) curves.xv = seqs[0].slice();
    }
    return {
      ok: true, curves,
      xLabel: autoX ? fmtSweepLabel(sweeps[0], 0).replace(/=\s*[-\d.]+/, '').trim() : xExpr,
      yLabel: yExpr
    };
  }
  function fmtSweepLabel(s, v) {
    const unit = s.unit || '';
    const p = num(s.perUnit, 1);
    const val = (v / p);
    const nm = s.name || s.component;
    const sign = val >= 0 ? '' : '';
    return `${nm} = ${sign}${round(val, 3)}${unit}`;
  }
  function round(v, d) {
    const p = Math.pow(10, d);
    return Math.round(v * p) / p;
  }

  CL.solver = { build, op, tran, ac, dcSweep, newton, VT, solveReal, solveComplex, srcValue, num };
})();
