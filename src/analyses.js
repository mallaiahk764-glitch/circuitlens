/* ============================================================================
 * CircuitLens — characteristic analyses
 * Every curve here is computed by running the real solver, not by drawing a
 * textbook sketch. Global: window.CL
 * ==========================================================================*/
(function () {
  const CL = (window.CL = window.CL || {});
  const S = () => CL.solver;

  const clone = (o) => JSON.parse(JSON.stringify(o));
  const numOr = (v, dflt) => { const x = typeof v === 'number' ? v : parseFloat(v); return isFinite(x) ? x : dflt; };

  /* Find the device that dominates the circuit's behaviour. */
  function findDevice(circuit, type) {
    return (circuit.components || []).find((c) => c.type === type);
  }
  function findSource(circuit) {
    const comps = circuit.components || [];
    return comps.find((c) => c.type === 'vsource') || comps.find((c) => c.type === 'isource');
  }

  /* ---------------------------------------------------------------- diode */
  /* Forward I-V of the actual diode in the circuit, plus a load line of the
     surrounding resistor and the quiescent operating point.                */
  function diodeIV(circuit) {
    const d = findDevice(circuit, 'diode') || findDevice(circuit, 'led') || findDevice(circuit, 'zener');
    if (!d) return null;
    const isLed = d.type === 'led', isZ = d.type === 'zener';

    /* Plot the TERMINAL characteristic — what a student would measure across
       the device, including its series resistance — so the working point of
       the real circuit actually lies on the curve.                        */
    const Rs = Math.max(numOr(d.rs, isLed ? 8 : 0.5), 0);
    const nI = numOr(d.n, isLed ? 1.8 : 1.05);
    const nVt = nI * 0.025852;

    // Ceiling: about 1.6x the current this diode actually carries, so its
    // working point sits inside the frame instead of off the top.
    const qpNow = operatingPointOf(d, circuit);
    const peakI = qpNow && qpNow.i > 1e-9 ? qpNow.i : 0.02;
    const IMAX = Math.max(0.005, Math.min(3, peakI * 1.6));
    const vmin = isZ ? -(Math.abs(numOr(d.vbr, numOr(d.vz, 5.1))) + 1.5) : -0.4;
    const vmax = isZ ? 0.9 : (isLed ? 2.8 : Math.min(3.0, 1.0 + Rs * IMAX * 1.4));
    const n = 340;

    const currentAt = (vj) => {
      let cur = (d.is !== undefined ? d.is : (isLed ? 1e-21 : 1e-14)) *
        (Math.exp(Math.min(vj / nVt, 60)) - 1);
      if (isZ) {
        const vbr = Math.abs(numOr(d.vbr, numOr(d.vz, 5.1)));
        const Rz = Math.max(numOr(d.rz, 5), 0.05);
        const xx = (-vj - vbr) / 0.08;
        cur -= (0.08 / Rz) * (xx > 30 ? xx : Math.log(1 + Math.exp(xx)));
      }
      return cur;
    };

    const xs = [], ys = [];
    for (let i = 0; i < n; i++) {
      const vj = vmin + (vmax - vmin) * i / (n - 1);
      const cur = currentAt(vj);
      // stop as soon as the curve leaves the top of the frame, so the sweep
      // never runs into the exponential's linear extension and produces
      // meaningless mega-volt x values
      if (!isZ && cur > IMAX * 1.05) { xs.push(vj + IMAX * Rs); ys.push(IMAX * 1000); break; }
      if (isZ && -cur > IMAX * 1.05) { xs.push(vj - IMAX * Rs); ys.push(-IMAX * 1000); break; }
      xs.push(vj + cur * Rs);
      ys.push(Math.max(Math.min(cur, IMAX), -IMAX) * 1000);
    }
    const series = [{ x: xs, y: ys, label: 'I–V', color: '#4cc9f0' }];

    // Operating point of the real diode, taken from a transient rather than
    // the DC solve (a rectifier sits at 0 V in DC because the cap blocks it).
    let annotate = [];
    const qp = qpNow;
    if (qp && Math.abs(qp.v) > 0.05 && qp.i > 1e-6) {
      const clipped = qp.i > IMAX;
      annotate.push({
        x: Math.min(Math.max(qp.v, vmin), vmax),
        y: Math.min(qp.i, IMAX) * 1000,
        label: (qp.i * 1000) >= 100
          ? `working point: ${(qp.i * 1000).toFixed(0)} mA at ${qp.v.toFixed(2)} V`
          : `working point: ${(qp.i * 1000).toFixed(1)} mA at ${qp.v.toFixed(2)} V`,
        color: '#ffd166'
      });
    }
    return {
      series, annotate,
      xLabel: 'Voltage across the device (V)',
      yLabel: 'Current I (mA)',
      title: isZ ? 'Zener characteristic (forward + breakdown)'
        : isLed ? 'LED forward characteristic' : 'Diode forward characteristic',
      note: isZ
        ? 'Forward knee near 0.7 V, then a sharp reverse breakdown knee at Vz where the curve turns almost vertical — that vertical wall is what regulates.'
        : 'Conduction starts around 0.6–0.7 V (2 V for an LED) and then rises almost vertically: a small voltage change produces a huge current change.'
    };
  }

  /* ------------------------------------------------------- BJT output family */
  /* Ic vs Vce for several base currents, plus the DC load line and Q point.  */
  function bjtCurves(circuit) {
    const q = findDevice(circuit, 'bjt');
    if (!q) return null;
    const npn = (q.polarity || 'npn') === 'npn';
    const s = npn ? 1 : -1;
    const Is = q.is !== undefined ? Math.min(Math.max(q.is, 1e-21), 1e-13) : 1e-15;
    const beta = q.beta !== undefined ? q.beta : (q.hfe !== undefined ? q.hfe : 100);
    const VT = 0.025852;
    const op = S().op(circuit);

    // base currents: from the operating point and a geometric spread around it
    let ib0 = 2e-5;
    if (op && op.currents) {
      const pins = q.pins || { c: q.c, b: q.b, e: q.e };
      // base current = current supplied into the base node
      const ib = Math.abs(q._ib || 0);
      if (ib > 1e-9 && ib < 1e-1) ib0 = ib;
      else if (op.currents && op.currents[q.id + ':ib']) ib0 = Math.abs(op.currents[q.id + ':ib']);
    }

    const series = [];
    const factors = [0.2, 0.5, 1, 2, 4];
    const vceMax = op ? Math.max(Math.abs(op.nodeV[q.pins ? q.pins.c : q.c] || 0) * 1.6, 2) : 12;
    let annotate = [];

    for (const f of factors) {
      const ib = ib0 * f;
      const vbe = VT * Math.log(Math.max(ib * beta / Is, 1));   // from Ib = Is/beta * exp(vbe/VT)
      const xs = [], ys = [];
      const N = 90;
      for (let i = 0; i < N; i++) {
        const vce = -0.05 + (vceMax + 0.05) * i / (N - 1);
        let ic = Is * (Math.exp(Math.min(vbe / VT, 40)) - 1) * (1 + s * vce / Math.max(q.vaf || 60, 1));
        if (ic < 0) ic = 0;
        xs.push(s * vce);
        ys.push(ic * 1000);
      }
      series.push({
        x: xs, y: ys,
        label: `Ib = ${fmtI(ib)}`,
        color: undefined
      });
    }

    // DC load line through the Q point
    if (op) {
      const pins = q.pins || { c: q.c, e: q.e };
      const vcc = maxSupply(circuit);
      const vce_q = s * ((op.nodeV[pins.c] || 0) - (op.nodeV[pins.e] || 0));
      const ic_q = Math.abs(op.currents[q.id] || 0);
      if (vcc > 0 && ic_q > 1e-7) {
        const rl = vcc / ic_q;
        series.push({
          x: [0, vcc], y: [(vcc / rl) * 1000, 0], dash: '6 5',
          color: '#8ba3ba', label: 'DC load line', width: 1.4
        });
        annotate.push({
          x: vce_q, y: ic_q * 1000,
          label: `Q: ${vce_q.toFixed(2)}V, ${(ic_q * 1000).toFixed(1)}mA`,
          color: '#ffd166'
        });
      }
    }

    return {
      series, annotate,
      xLabel: `${npn ? 'V' : '-'}CE (V)`,
      yLabel: 'Collector current IC (mA)',
      title: 'Output characteristic IC–VCE (each curve = one base current)',
      note: npn
        ? 'Each curve is flat once VCE clears the saturation knee — the transistor is then a current source set by base current alone. The load line\'s slope is fixed by RC; where it crosses a curve is your Q point.'
        : 'Same picture flipped for a PNP: the flat plateau means IC is set by IB, and the steep part near the left is saturation.'
    };
  }

  /* The diode's peak forward operating point, found by running the real
     waveform through the solver (DC would report 0 V for a blocked diode). */
  function operatingPointOf(d, circuit) {
    try {
      const op = S().op(circuit);
      const vdDC = (op.nodeV[d.from] || 0) - (op.nodeV[d.to] || 0);
      const idDC = Math.abs(op.currents[d.id] || 0);
      const src = (circuit.components || []).find((c) => c.type === 'vsource' && c.wave && c.wave !== 'dc');
      if (!src) return { v: vdDC, i: idDC };
      const f = src.freq || 50;
      const T = 1 / f, step = T / 300;
      const tr = S().tran(circuit, T, step);
      if (!tr || !tr.ok) return { v: vdDC, i: idDC };
      const cur = (tr.curOrig && tr.curOrig[d.id]) || tr.cur[d.id];
      if (!cur) return { v: vdDC, i: idDC };
      let best = 0, idx = 0;
      for (let i = 0; i < cur.length; i++) if (cur[i] > best) { best = cur[i]; idx = i; }
      const va = tr.traces[d.from], vb = tr.traces[d.to];
      const vAt = (va && vb) ? va[idx] - vb[idx] : vdDC;
      return { v: vAt, i: best };
    } catch (e) { return null; }
  }

  function maxSupply(circuit) {
    let v = 0;
    for (const c of circuit.components || []) {
      if (c.type === 'vsource') {
        const val = Math.abs(c.value !== undefined ? c.value : (c.amp || 0));
        if (val > v) v = val;
      }
    }
    return v;
  }
  function fmtAxis(v) {
    const a = Math.abs(v);
    if (a >= 10) return v.toFixed(0);
    if (a >= 1) return v.toFixed(1);
    return v.toFixed(2);
  }
  function fmtI(a) {
    if (a >= 1e-3) return (a * 1e3).toFixed(a * 1e3 >= 10 ? 0 : 1) + ' mA';
    if (a >= 1e-6) return (a * 1e6).toFixed(a * 1e6 >= 10 ? 0 : 1) + ' \u00B5A';
    return (a * 1e9).toFixed(0) + ' nA';
  }

  /* --------------------------------------------------------- transfer curve */
  /* Vout vs Vin — the single most useful plot for an amplifier or a network. */
  function transfer(circuit) {
    const src = findSource(circuit);
    if (!src) return null;
    const isV = src.type === 'vsource';
    const base = Math.abs(isV ? (src.value !== undefined ? src.value : src.amp) : (src.value !== undefined ? src.value : src.amp)) || 5;

    const outNode = pickOutputNode(circuit, circuit._outHint);
    if (!outNode) return null;

    const sw = {
      name: src.id, component: src.id,
      from: 0, to: base * 2, step: base * 2 / 120,
      unit: isV ? 'V' : 'A'
    };
    const expr = `V(${outNode})`;
    const r = S().dcSweep(circuit, [sw], null, expr);
    if (!r || !r.ok) return null;

    const annotate = [];
    // mark the point on the curve at the source's stated value
    const curve = r.curves[0];
    if (curve && curve.x.length) {
      let bi = 0, bd = Infinity;
      for (let i = 0; i < curve.x.length; i++) {
        const dd = Math.abs(curve.x[i] - base);
        if (dd < bd) { bd = dd; bi = i; }
      }
      if (isFinite(curve.y[bi]) && bd < (curve.x[curve.x.length - 1] - curve.x[0]) * 0.1) {
        annotate.push({
          x: curve.x[bi], y: curve.y[bi],
          label: `at ${fmtAxis(base)}${isV ? 'V' : 'A'} input → ${fmtAxis(curve.y[bi])}V`,
          color: '#ffd166'
        });
      }
    }

    /* Be honest about what the curve means. With only resistors the plot is a
       plain ratio of the network: a straight line whose slope is attenuation.
       Claiming "the slope gives the gain" on a flat or falling line told
       students something false about their own circuit. */
    const kinds = (circuit.components || []).map((c) => c.type);
    const active = kinds.some((t) => t === 'bjt' || t === 'opamp');
    const ys = curve && curve.y ? curve.y.filter((v) => isFinite(v)) : [];
    const flat = ys.length > 2 && (Math.max(...ys) - Math.min(...ys)) < Math.abs(base) * 1e-3;

    let note;
    if (active) {
      note = 'Reading the slope gives the gain; where the curve flattens, the stage has hit a rail or saturation and can no longer respond linearly.';
    } else if (flat) {
      note = 'This line is flat: the node being plotted does not vary with the swept source at all, so there is no transfer to measure.';
    } else {
      note = 'Only resistors are in the loop, so this is a plain ratio of the network \u2014 the slope is attenuation, not gain. A transistor or op-amp is needed before the curve can bend.';
    }

    return {
      series: r.curves.map((c) => ({ x: c.x, y: c.y, label: c.label })),
      annotate,
      xLabel: `${isV ? 'Input voltage' : 'Input current'} (${isV ? 'V' : 'A'})`,
      yLabel: `Output at ${outNode} (V)`,
      title: 'Transfer characteristic',
      note: note
    };
  }

  function pickOutputNode(circuit, outNodeHint) {
    if (outNodeHint) return outNodeHint;
    // prefer a node driven by an amplifier output, else the node with the
    // highest small-signal swing, else any non-supply node
    const comps = circuit.components || [];
    const op = comps.find((c) => c.type === 'opamp');
    if (op && op.pins) return op.pins.out || op.pins.output;
    // most-connected non-ground non-supply node
    const deg = {};
    for (const c of comps) {
      for (const n of [c.from, c.to]) {
        if (!n || /^(gnd|0)$/i.test(n)) continue;
        deg[n] = (deg[n] || 0) + 1;
      }
    }
    const src = findSource(circuit);
    const skip = new Set();
    if (src) { skip.add(src.from); skip.add(src.to); }
    let best = null, bd = -1;
    for (const n in deg) {
      if (skip.has(n)) continue;
      if (deg[n] > bd) { bd = deg[n]; best = n; }
    }
    if (best) return best;
    for (const n in deg) if (!skip.has(n)) return n;
    return null;
  }

  /* ------------------------------------------------------------ frequency */
  function bode(circuit) {
    const comps = circuit.components || [];
    if (!comps.some((c) => c.type === 'capacitor' || c.type === 'inductor')) return null;
    const outNode = pickOutputNode(circuit);
    if (!outNode) return null;
    const src = comps.find((c) => c.type === 'vsource');
    if (!src) return null;
    const c2 = clone(circuit);
    for (const c of c2.components) {
      if (c.id === src.id) { c.wave = 'sine'; c.freq = 1000; c.ac = 1; c.amp = c.amp || 1; }
    }
    const r = S().ac(c2, 1, 1e6, 60);
    if (!r || !r.ok || !r.mag[outNode]) return null;
    // A rectifier blocks DC, so its "response" is -300 dB and means nothing.
    // Only show a frequency response when there is a real AC path.
    const peakMag = Math.max(...r.mag[outNode]);
    if (!isFinite(peakMag) || peakMag < -60) return null;

    // -3 dB point
    let annotate = [];
    const mag = r.mag[outNode];
    const peak = Math.max(...mag);
    const target = peak - 3.01;
    for (let i = 1; i < mag.length; i++) {
      if ((mag[i - 1] - target) * (mag[i] - target) <= 0 && r.f[i] > r.f[0] * 1.2) {
        annotate.push({
          x: r.f[i], y: mag[i],
          label: `-3 dB at ${CL.schematic.fmtEng(r.f[i], 'Hz')}`, color: '#ffd166'
        });
        break;
      }
    }
    return {
      series: [
        { x: r.f, y: mag, label: '|H|', color: '#4cc9f0' }
      ],
      annotate,
      logX: true,
      xLabel: 'Frequency (Hz, log)',
      yLabel: 'Gain (dB)',
      title: 'Frequency response |H(f)|',
      note: 'Reactive parts store energy, so gain depends on frequency. The -3 dB point marks where output power has halved.'
    };
  }

  function bodePhase(circuit) {
    const comps = circuit.components || [];
    if (!comps.some((c) => c.type === 'capacitor' || c.type === 'inductor')) return null;
    const outNode = pickOutputNode(circuit);
    const src = comps.find((c) => c.type === 'vsource');
    if (!outNode || !src) return null;
    const c2 = clone(circuit);
    for (const c of c2.components) {
      if (c.id === src.id) { c.wave = 'sine'; c.freq = 1000; c.ac = 1; c.amp = c.amp || 1; }
    }
    const r = S().ac(c2, 1, 1e6, 60);
    if (!r || !r.ok || !r.phase[outNode]) return null;
    const pk = Math.max(...r.mag[outNode]);
    if (!isFinite(pk) || pk < -60) return null;
    return {
      series: [{ x: r.f, y: r.phase[outNode], label: 'phase', color: '#f72585' }],
      logX: true,
      xLabel: 'Frequency (Hz, log)',
      yLabel: 'Phase (degrees)',
      title: 'Phase response',
      note: 'Phase tells you the time delay between input and output, and whether the circuit is behaving inductively or capacitively at that frequency.'
    };
  }

  /* ------------------------------------------------------------- transient */
  function transient(circuit) {
    const comps = circuit.components || [];
    const hasC = comps.some((c) => c.type === 'capacitor' || c.type === 'inductor');
    const src = comps.find((c) => c.type === 'vsource' && c.wave && c.wave !== 'dc')
      || comps.find((c) => c.type === 'vsource');
    if (!src) return null;
    const c2 = clone(circuit);
    let f = src.freq || 1000;
    const s2 = c2.components.find((c) => c.id === src.id);
    if (!s2.wave || s2.wave === 'dc') {
      s2.wave = 'pulse'; s2.freq = f = 1000; s2.amp = s2.value || 5; s2.duty = 0.5;
    }
    const T = 2 / f;
    const step = T / 400;
    const r = S().tran(c2, T, step);
    if (!r || !r.ok) return null;
    const outNode = pickOutputNode(circuit);

    const series = [];
    const cols = ['#4cc9f0', '#ffd166', '#06d6a0'];

    /* Always show what the source is doing. A driven circuit used to plot only
       the output node, so a square wave across an all-resistive network drew a
       dead flat line and the chart looked broken. The stimulus is the whole
       point of a transient plot. */
    if (r.traces && r.traces[src.from]) {
      series.push({ x: Array.from(r.t), y: Array.from(r.traces[src.from]),
        label: `V(${src.from}) \u2014 drive`, color: cols[0] });
    } else if (src.from && src.to) {
      /* a source between two named nodes: plot its own terminal difference */
      const a = src.from === 'gnd' ? null : r.traces[src.from];
      const b = src.to === 'gnd' ? null : r.traces[src.to];
      if (a || b) {
        const y = Array.from(r.t).map((_, i) => (a ? a[i] : 0) - (b ? b[i] : 0));
        series.push({ x: Array.from(r.t), y, label: `V(${src.id}) \u2014 drive`, color: cols[0] });
      }
    }

    const names = [outNode].filter((nm) => nm && nm !== src.from);
    names.forEach((nm, i) => {
      if (!r.traces[nm]) return;
      series.push({
        x: Array.from(r.t),
        y: Array.from(r.traces[nm]),
        label: `V(${nm})`,
        color: cols[(i + 1) % cols.length]
      });
    });
    if (!series.length) return null;
    return {
      series,
      xLabel: 'Time (s)',
      yLabel: 'Voltage (V)',
      title: 'Transient response',
      note: hasC
        ? 'The rounded corners are the capacitor charging and discharging: the time constant \u03C4 = RC sets how fast, and the ripple left over is what a filter has to smooth.'
        : 'Every node here follows the drive instantly \u2014 with no capacitor or inductor, a resistive network has nothing to store energy, so the outputs are the input scaled and shifted.'
    };
  }

  /* Pick the analyses that make sense for this circuit. */
  /* Chart results are pure functions of the netlist, so remember them. The
     diode characteristic alone runs a 300-step transient twice (once for the
     working point, once for the chart), so re-rendering the same circuit — a
     camera move, a window resize, an explanation arriving — repeated that work
     every time. Keyed by the canonical netlist, capped, and cleared wholesale
     when it fills so a long session cannot grow without bound. */
  const CHART_CACHE = new Map();
  const CHART_CACHE_MAX = 80;

  function cacheKey(id, circuit) {
    return id + '|' + (CL.store && CL.store.canonical
      ? CL.store.canonical(circuit)
      : JSON.stringify((circuit.components || []).map((c) => c.id + c.type)));
  }

  function cached(id, fn) {
    return function (circuit) {
      const k = cacheKey(id, circuit);
      if (CHART_CACHE.has(k)) return CHART_CACHE.get(k);
      const r = fn(circuit);
      if (CHART_CACHE.size >= CHART_CACHE_MAX) CHART_CACHE.clear();
      CHART_CACHE.set(k, r);
      return r;
    };
  }

  function clearChartCache() { CHART_CACHE.clear(); }

  function plan(circuit) {
    const comps = circuit.components || [];
    const has = (t) => comps.some((c) => c.type === t);
    const out = [];
    // device characteristics
    if ((has('diode') || has('led')) && !has('zener')) out.push({ id: 'diodeIV', fn: cached('diodeIV', diodeIV) });
    if (has('zener')) out.push({ id: 'diodeIV', fn: cached('diodeIV', diodeIV) });
    if (has('bjt')) out.push({ id: 'bjtCurves', fn: cached('bjtCurves', bjtCurves) });
    // circuit-level
    out.push({ id: 'transfer', fn: cached('transfer', transfer) });
    if (has('capacitor') || has('inductor')) {
      out.push({ id: 'bode', fn: cached('bode', bode) });
      out.push({ id: 'bodePhase', fn: cached('bodePhase', bodePhase) });
    }
    out.push({ id: 'transient', fn: cached('transient', transient) });
    return out;
  }

  CL.analyses = { plan, diodeIV, bjtCurves, transfer, bode, bodePhase, transient, pickOutputNode,
    clearChartCache, CHART_CACHE };
})();
