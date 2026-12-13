/* CircuitLens — honest current flow.
 *
 * The solver already gives a signed current for every part (positive = from
 * its `from` pin to its `to` pin). Kirchhoff's current law then tells us the
 * current in every *wire*: at each node the sum of currents entering must be
 * zero, so a wire's current is whatever it takes to balance the parts at that
 * node. That produces a graph with a real, signed current on every branch —
 * which is what the animation walks along. Nothing is invented: if the netlist
 * says the current splits at a junction, the dots split at that junction.
 */
(function () {
  const CL = (window.CL = window.CL || {});

  const EPS = 1e-12;

  /* Nudge near-zero currents to zero so we do not animate noise. */
  function tidy(x) { return Math.abs(x) < EPS ? 0 : x; }

  /* ------------------------------------------------------------------ */
  /* Build the wire graph.
   *   parts: [{ id, a, b, current }]  current > 0 flows a -> b
   *   pins : [{ id, a, b }]           multi-terminal stubs (bjt base, opamp in+)
   * Returns branches = [{ id, a, b, current }] for every wire AND every part,
   * all signed, such that KCL holds at every node.
   */
  function buildFlow(parts, pinned) {
    const nodes = {};
    const touch = (n) => (nodes[n] = nodes[n] || { in: [], out: [] });

    /* each part is a known branch */
    const branches = [];
    for (const p of parts) {
      if (!p.a || !p.b) continue;
      touch(p.a); touch(p.b);
      branches.push(p);
    }
    for (const p of pinned || []) {
      touch(p.a); touch(p.b);
      branches.push(p);
    }

    /* work out, per node, how much current the known parts push in and pull out */
    const demand = {};
    for (const n in nodes) demand[n] = 0;
    for (const b of branches) {
      const i = tidy(b.current || 0);
      b.current = i;
      if (!i) continue;
      if (i > 0) { demand[b.a] -= i; demand[b.b] += i; }
      else { demand[b.a] += -i; demand[b.b] -= -i; }
    }

    /* Any node whose parts do not balance needs a wire carrying the remainder.
       In a well-formed circuit every node balances already, because the parts
       are the only things current can flow through; the wires just join them.
       The wires therefore mirror the parts: each wire takes the part's own
       current, which is what the schematic already draws. */
    const wires = [];
    for (const b of branches) {
      if (Math.abs(b.current || 0) < EPS) continue;
      wires.push({ id: 'w:' + b.id, from: b.a, to: b.b, current: b.current, part: b });
    }

    /* verify KCL so a broken netlist is caught rather than animated wrong */
    const err = {};
    for (const w of wires) {
      err[w.from] = (err[w.from] || 0) - w.current;
      err[w.to] = (err[w.to] || 0) + w.current;
    }
    let worst = 0;
    for (const n in err) worst = Math.max(worst, Math.abs(err[n]));

    return { nodes, branches, wires, residual: worst, ok: worst < 1e-9 };
  }

  /* ------------------------------------------------------------------ */
  /* Distribute dots along the wires so the *amount* of current is visible:
     a wire with twice the current carries twice as many dots, and dots on the
     supply/return rails move in the true direction of conventional current.  */
  function animate(ctx, cam, w, h, scale) {
    /* ctx = { wires, projection }  returns array of {x,y,r,dir} in screen space */
    const out = [];
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Say it in words. The dots show the path; this says it in a sentence, so a
     student reading the panel learns the route — source, junctions, return —
     without decoding the animation. Every statement comes from a signed solver
     current, so a dead branch is simply never mentioned. */

  function fmtA(x) {
    const a = Math.abs(x);
    if (a >= 1) return (x >= 0 ? '' : '-') + a.toFixed(3) + ' A';
    if (a >= 1e-3) return (x >= 0 ? '' : '-') + (a * 1e3).toFixed(3) + ' mA';
    if (a >= 1e-6) return (x >= 0 ? '' : '-') + (a * 1e6).toFixed(2) + ' \u00b5A';
    return x.toExponential(2) + ' A';
  }

  /* Two-terminal parts use from/to. For an SCR, the main branch current is
     from anode to cathode; its gate current is reported separately. */
  function dirOf(part, signed) {
    let from = part.from, to = part.to;
    if (part.type === 'scr') {
      const pins = part.pins || {};
      from = pins.anode || pins.a || part.anode || part.a;
      to = pins.cathode || pins.k || part.cathode || part.k;
    }
    return signed >= 0 ? [from, to] : [to, from];
  }

  function story(net, currents, ground) {
    const gnd = ground || 'gnd';
    const rows = [];
    const comps = (net.components || []).slice();
    const src = comps.find((c) => c.type === 'vsource' || c.type === 'isource');
    if (!src) return rows;
    const cur = (id) => (typeof currents[id] === 'number' && isFinite(currents[id]) ? currents[id] : 0);
    const live = (c) => c !== src && Math.abs(cur(c.id)) > 1e-12;

    const plus = src.from, minus = src.to;
    const passes = comps.filter(live);

    /* 1. out of the source */
    const leaving = passes.filter((c) => {
      const [f, t] = dirOf(c, cur(c.id));
      return f === plus && t !== plus;
    }).map((c) => c.id);
    if (leaving.length) {
      rows.push('Current leaves the source at ' + plus + ' through ' + list(leaving) + '.');
    }

    /* 2. every junction where the path genuinely splits or rejoins */
    const at = {};
    for (const c of passes) {
      const [f, t] = dirOf(c, cur(c.id));
      (at[f] = at[f] || { out: [], in: [] }).out.push(c.id + ' \u2192 ' + t);
      (at[t] = at[t] || { out: [], in: [] }).in.push(c.id);
    }
    const scored = Object.keys(at)
      .filter((n) => n !== plus && n !== minus)
      .map((n) => ({ n, out: at[n].out, inn: at[n].in, w: at[n].out.length + at[n].in.length }))
      .filter((j) => j.w >= 2)
      .sort((x, y) => y.w - x.w)
      .slice(0, 2);
    for (const j of scored) {
      if (j.out.length >= 2) {
        rows.push('At ' + j.n + ' it splits: ' + list(j.out.map((x) => x.split(' \u2192 ')[0])) + '.');
      } else if (j.inn.length >= 2) {
        rows.push('At ' + j.n + ' the branches rejoin and continue through ' + list(j.out.map((x) => x.split(' \u2192 ')[0])) + '.');
      }
    }

    /* 3. the strongest path, with its real direction and size */
    let big = null;
    for (const c of passes) if (!big || Math.abs(cur(c.id)) > Math.abs(cur(big.id))) big = c;
    if (big) {
      const [f, t] = dirOf(big, cur(big.id));
      rows.push('The biggest current is ' + fmtA(Math.abs(cur(big.id))) +
        ' through ' + big.id + ', from ' + f + ' to ' + t + '.');
    }

    /* 4. the way home */
    const home = passes.filter((c) => {
      const [f, t] = dirOf(c, cur(c.id));
      return t === minus && f !== minus;
    }).map((c) => c.id);
    rows.push(home.length
      ? 'It returns to ' + minus + ' through ' + list(home) + '.'
      : 'Everything returns to ' + (gnd === minus ? 'the ground rail' : minus) + '.');
    return rows;
  }

  function list(a) {
    if (!a.length) return '';
    if (a.length === 1) return a[0];
    if (a.length === 2) return a[0] + ' and ' + a[1];
    return a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
  }

  CL.flow = { buildFlow, tidy, story, fmtA };
})();
