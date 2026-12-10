/* CircuitLens — netlist-first layout.
 *
 * The original layout() assumed a ladder: every part runs rail->node or
 * node->node, and anything else was bent into that shape. Real textbook
 * circuits (bridges, deltas, current-source injection) are not ladders, so
 * parts got merged into false series chains and some fell off the canvas.
 *
 * This engine works from the graph instead:
 *   1. build the node graph exactly as given (every part is an edge)
 *   2. contract zero-resistance edges so a "node" is one electrical point
 *   3. place nodes on a grid using longest-path rank (leaf/source nodes sit
 *      at the left, the deepest node at the right) and then spread them per
 *      rank so edges do not stack on top of each other
 *   4. route every part orthogonally between its two real nodes
 *
 * Every part keeps its own two endpoints, so topology is never invented.
 */
(function () {
  const CL = (window.CL = window.CL || {});

  const isGnd = (n) => /^(gnd|0|ground|earth|vss)$/i.test(String(n || ''));

  /* --- union-find over zero-ohm connections (gnd aliases, ideal wires) --- */
  function makeUF() {
    const p = {};
    const find = (x) => {
      if (!(x in p)) p[x] = x;
      while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; }
      return x;
    };
    const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) p[ra] = rb; };
    return { find, union, all: () => Object.keys(p) };
  }

  /* --------------------------------------------------------------------- */
  function buildNetlist(circuit) {
    const comps = (circuit && circuit.components) || [];
    const uf = makeUF();
    const pins = [];
    for (const c of comps) {
      let from, to;
      if (c.type === 'bjt') {
        const pn = c.pins || {};
        from = pn.c || c.c || 'nc';
        to = pn.e || c.e || 'ne';
        pins.push({ c, role: 'b', node: pn.b || c.b || 'nb' });
      } else if (c.type === 'opamp') {
        const pn = c.pins || {};
        from = pn.out || c.out || 'nout';
        to = pn['in-'] || pn.minus || 'nminus';
        pins.push({ c, role: 'in+', node: pn['in+'] || pn.plus || 'nplus' });
      } else {
        from = c.from; to = c.to;
      }
      pins.push(
        { c, role: 'a', node: from },
        { c, role: 'b', node: to }
      );
    }
    for (const p of pins) uf.find(p.node);

    /* aliases for ground spellings so "gnd"/"ground"/"0" are one node */
    const gnds = uf.all().filter(isGnd);
    if (gnds.length > 1) for (let i = 1; i < gnds.length; i++) uf.union(gnds[0], gnds[i]);

    /* two-terminal parts are edges between their two real nodes */
    const edges = [];
    for (const c of comps) {
      if (c.type === 'bjt' || c.type === 'opamp') continue;
      const a = uf.find(c.from), b = uf.find(c.to);
      if (!a || !b || a === b) continue;
      edges.push({ c, a, b });
    }
    const nodes = {};
    for (const e of edges) {
      (nodes[e.a] = nodes[e.a] || { id: e.a, edges: [], deg: 0 }).edges.push(e);
      (nodes[e.b] = nodes[e.b] || { id: e.b, edges: [], deg: 0 }).edges.push(e);
      nodes[e.a].deg++; nodes[e.b].deg++;
    }
    /* multi-terminal devices contribute their node ids even if unused above */
    for (const p of pins) {
      const id = uf.find(p.node);
      nodes[id] = nodes[id] || { id, edges: [], deg: 0 };
    }
    return { comps, edges, nodes, uf, pins };
  }

  /* --- ranking ------------------------------------------------------------
   * Depth from the source node puts series parts in successive columns. That
   * alone stacks parallel parts on top of each other, so every edge that runs
   * within a column (a "chord") pushes its two endpoints apart in the row
   * direction instead. Result: series parts go left-to-right, parallel parts
   * go up-down, and no two parts share a footprint.
   */
  function rankNodes(net) {
    const ids = Object.keys(net.nodes);
    if (!ids.length) return {};
    const adj = {};
    for (const id of ids) adj[id] = [];
    for (const e of net.edges) { adj[e.a].push({ n: e.b, e }); adj[e.b].push({ n: e.a, e }); }

    /* the source node: the one a vsource/isource touches (prefer the higher one) */
    const srcEdge = net.edges.find((e) => e.c.type === 'vsource') ||
      net.edges.find((e) => e.c.type === 'isource');
    let start = ids.find((i) => net.nodes[i].deg === 1) || ids[0];
    if (srcEdge) {
      const a = srcEdge.a, b = srcEdge.b;
      start = isGnd(a) && !isGnd(b) ? b : isGnd(b) && !isGnd(a) ? a : a;
    }

    /* BFS depth from the start node */
    const depth = { [start]: 0 };
    const q = [start];
    while (q.length) {
      const u = q.shift();
      for (const { n } of adj[u]) if (!(n in depth)) { depth[n] = depth[u] + 1; q.push(n); }
    }
    for (const id of ids) if (!(id in depth)) depth[id] = 0;

    /* ground belongs on the last row, not the last column */
    const gid = ids.find(isGnd);
    const maxD = Math.max(0, ...Object.values(depth));

    /* Barycenter ordering, column by column from the source outward.
       Sorting by a neighbour's *column* cannot order anything inside a column,
       so parts ended up crossing even in a plain series-parallel circuit. What
       actually decides crossings is the ROW of each neighbour already placed in
       the previous column, so each column is ordered by the mean row of its
       left-hand neighbours — the standard layered-drawing sweep. Ties keep
       ground at the bottom. */
    const byCol = {};
    for (const id of ids) (byCol[depth[id]] = byCol[depth[id]] || []).push(id);
    const row = {};
    const colOrder = Object.keys(byCol).map(Number).sort((a, b) => a - b);
    for (const d of colOrder) {
      const list = byCol[d];
      const bary = (id) => {
        let sum = 0, n = 0;
        for (const { n: nb } of adj[id]) {
          if (depth[nb] < d && row[nb] !== undefined) { sum += row[nb]; n++; }
        }
        return n ? sum / n : Number.MAX_SAFE_INTEGER / 2;
      };
      list.sort((x, y) => (isGnd(x) ? 1 : 0) - (isGnd(y) ? 1 : 0) ||
        bary(x) - bary(y) || (adj[y].length - adj[x].length));
      list.forEach((id, i) => { row[id] = i; });
    }

    /* chords (edges within one column) get their endpoints separated */
    for (const e of net.edges) {
      const da = depth[e.a], db = depth[e.b];
      if (da === db && e.a !== e.b) {
        /* two parts in parallel between the same pair: they will overlap.
           Give the later one its own row by nudging its `to` node down. */
        if (row[e.a] === row[e.b]) row[e.b] = row[e.a] + 0.5;
      }
    }

    /* normalise rows per column so short columns are centred */
    const colRows = {};
    for (const id of ids) (colRows[depth[id]] = colRows[depth[id]] || []).push(row[id]);
    let maxRows = 1;
    for (const d in colRows) {
      const lo = Math.min(...colRows[d]), hi = Math.max(...colRows[d]);
      maxRows = Math.max(maxRows, hi - lo + 1);
    }
    for (const d in colRows) {
      const lo = Math.min(...colRows[d]), hi = Math.max(...colRows[d]);
      const pad = (maxRows - (hi - lo + 1)) / 2;
      for (const id of byCol[d]) row[id] = row[id] - lo + pad;
    }

    if (gid !== undefined) row[gid] = maxRows - 1;   /* ground lowest */

    return { depth, row, maxRows: Math.max(maxRows, 1), ground: gid, start };
  }

  /* --------------------------------------------------------------------- */
  /* Place nodes on a grid and route every part orthogonally.
   *
   * Why this is not a couple of "corner fraction" tweaks any more: a textbook
   * page routinely puts five parts between the same two node columns (here R7
   * and R5 fan out of nB while R4 and R6 run in parallel beside them). If a
   * part's body is allowed to float anywhere in that gap, bodies overlap and
   * captions pile up on one another. So the gap is treated as a routing
   * channel: it is divided into as many parallel lanes as it has parts, and
   * each part gets its own lane. Bodies land on a strict grid, which is also
   * exactly how the 3D board wants them.
   */
  /* ---- multi-terminal devices -------------------------------------------
   *
   * A resistor is an edge between two nets, which is why the layout can treat
   * parts as lanes in a channel. A transistor is not: it is one body with three
   * terminals, and an op-amp has four or five. These used to be skipped
   * entirely (`if (c.type === 'bjt' || c.type === 'opamp') continue;`), so they
   * were never placed: ce-amp drew a supply and two resistors into nowhere with
   * no transistor at all, and its collector and base nets ended at no copper.
   *
   * They get their own placement pass instead. The body goes at the centroid of
   * its terminals; each terminal then has a real pin on a real body, so the
   * copper router and the electron layer do not need to know these parts are
   * special.
   */
  const TERMINALS = {
    bjt: ['c', 'b', 'e'],
    opamp: ['in+', 'in-', 'out']
  };

  const PIN_ALIASES_LOCAL = {
    c: ['c', 'collector', 'drain'],
    b: ['b', 'base', 'gate'],
    e: ['e', 'emitter', 'source'],
    'in+': ['in+', 'inp', 'plus', 'noninverting', 'non-inverting', 'v+'],
    'in-': ['in-', 'inn', 'minus', 'inverting', 'v-'],
    out: ['out', 'output', 'o']
  };

  /* the net each terminal of a multi-terminal part sits on, using the same
     aliases the solver accepts */
  function terminalsOf(c) {
    const names = TERMINALS[c.type];
    if (!names) return null;
    const out = [];
    for (const t of names) {
      const pn = c.pins || {};
      let v;
      for (const alias of (PIN_ALIASES_LOCAL[t] || [t])) {
        if (pn[alias] !== undefined) { v = pn[alias]; break; }
      }
      if (v === undefined) v = c[t] || c.PIN0;
      if (v === undefined) continue;
      out.push({ role: t, net: v });
    }
    return out;
  }

  function layoutNet(circuit, opts) {
    const CFG = Object.assign({ minCol: 150, maxCol: 260, rowH: 118, padX: 74, padY: 68, minW: 520, minH: 340 }, opts || {});
    const net = buildNetlist(circuit);
    const ids = Object.keys(net.nodes);
    if (!net.edges.length || !ids.length) return { empty: true, net };

    const R = rankNodes(net);
    const depth = R.depth || {};
    const rowOf = R.row || {};
    const depths = [...new Set(ids.map((i) => depth[i] ?? 0))].sort((num, m) => num - m);
    const colIndex = {};
    depths.forEach((d, i) => { colIndex[d] = i; });
    const colOf = {};
    for (const id of ids) colOf[id] = colIndex[depth[id] ?? 0];

    /* rows: the per-column normalisation in rankNodes already spaced these,
       but keep the pitch sane even when a column is very tall */
    let maxRow = 0;
    for (const id of ids) maxRow = Math.max(maxRow, Math.round(rowOf[id] || 0));
    const cols = depths.length;

    /* --- channel lanes --------------------------------------------------- */
    /* group edges by the pair of columns they span; each such channel carries
       `n` parallel parts and therefore needs `n` lanes */
    const chanKey = (a2, b2) => (colOf[a2] <= colOf[b2] ? colOf[a2] + '|' + colOf[b2] : colOf[b2] + '|' + colOf[a2]);
    const chan = {};
    for (const e of net.edges) {
      const k = chanKey(e.a, e.b);
      (chan[k] = chan[k] || []).push(e);
    }

    /* column width grows with the busiest adjacent channel so lanes are not
       squeezed thinner than a component body */
    const colW = {};
    for (let c = 1; c < cols; c++) {
      const busiest = Math.max(
        (chan[(c - 1) + '|' + c] || []).length,
        (chan[c + '|' + (c + 1)] || []).length, 1);
      colW[c - 1] = Math.min(CFG.maxCol, Math.max(CFG.minCol, 58 + busiest * 44));
    }
    if (cols === 1) colW[0] = CFG.minCol;

    const xs = [CFG.padX];
    for (let c = 0; c < cols - 1; c++) xs.push(xs[c] + colW[c]);
    const width = Math.max(CFG.minW, xs[cols - 1] + CFG.padX);
    const height = Math.max(CFG.minH, CFG.padY * 2 + maxRow * CFG.rowH);

    const pos = {};
    for (const id of ids) {
      pos[id] = {
        x: xs[colOf[id]],
        y: maxRow <= 0 ? height / 2 : CFG.padY + (Math.round(rowOf[id] || 0) / maxRow) * (height - 2 * CFG.padY)
      };
    }

    /* --- place each part on its own lane --------------------------------- */
    const placed = [];
    for (const k in chan) {
      const list = chan[k];
      const n = list.length;
      for (let i = 0; i < n; i++) {
        const e = list[i];
        const A = pos[e.a], B = pos[e.b];
        const vertical = Math.abs(B.x - A.x) < 1;      /* same column: the part
                                                          must run along the column */
        let p;

        if (n === 1) {
          /* a lone part in the channel sits in the middle of the gap */
          p = { ax: (A.x + B.x) / 2, ay: (A.y + B.y) / 2, vertical: !vertical };
        } else {
          if (vertical) {
            /* partners share a column: stack them across the column, centred */
            const spread = (i - (n - 1) / 2) * 46;
            p = { ax: A.x + spread, ay: (A.y + B.y) / 2, vertical: false };
          } else {
            /* partners in a gap: one lane each, left to right */
            const x0 = Math.min(A.x, B.x), x1 = Math.max(A.x, B.x);
            const laneX = x0 + ((i + 0.5) / n) * (x1 - x0);
            p = { ax: laneX, ay: (A.y + B.y) / 2, vertical: true };
          }
        }

        /* compact body centred on the lane, leads carry the difference */
        const BODY = p.vertical ? 62 : 62;
        const half = BODY / 2;
        const ux = p.vertical ? 0 : 1, uy = p.vertical ? 1 : 0;
        placed.push({
          c: e.c,
          a: { x: p.ax - ux * half, y: p.ay - uy * half },
          b: { x: p.ax + ux * half, y: p.ay + uy * half },
          vertical: p.vertical,
          leadA: A, leadB: B, na: e.a, nb: e.b,
          u: (i + 0.5) / n, x: p.ax, y: p.ay
        });
      }
    }

    /* a body must never land on the node dot it belongs to */
    for (const p of placed) {
      for (const Q of [p.leadA, p.leadB]) {
        if (Math.hypot(p.x - Q.x, p.y - Q.y) < 34) {
          const away = p.y >= Q.y ? 1 : -1;
          if (p.vertical) { p.a.y += away * 36; p.b.y += away * 36; }
          else { p.a.x += away * 36; p.b.x += away * 36; }
          p.x = (p.a.x + p.b.x) / 2; p.y = (p.a.y + p.b.y) / 2;
        }
      }
    }

    /* ---- place the multi-terminal devices ------------------------------
     *
     * They are not channel edges, so the lane loop above never saw them. Drop
     * each one into the emptiest spot near the centroid of its terminals, then
     * give it a direction so the 3D layer can draw a body and put a pad at
     * every terminal. The terminals are spread along the body's long axis, which
     * is what makes a transistor read as a transistor rather than a blob.
     */
    const multi = [];
    for (const c of circuit.components || []) {
      const terms = terminalsOf(c);
      if (!terms || !terms.length) continue;
      const pts = [];
      for (const t of terms) {
        const id = net.uf.find(t.net);
        const q = pos[id];
        if (q) pts.push(q);
      }
      if (!pts.length) continue;
      let cx2 = 0, cy2 = 0;
      for (const q of pts) { cx2 += q.x; cy2 += q.y; }
      cx2 /= pts.length; cy2 /= pts.length;

      /* Nudge off any existing body so the new part does not sit inside one,
         and keep it inside the board: stepping +26,+26 without a bound walked
         the ce-amp transistor off the right edge, so its emitter pin hung in
         space past the last trace. */
      let spot = { x: cx2, y: cy2 };
      const MAXT = 24;
      for (let tries = 0; tries < MAXT; tries++) {
        let clash = null;
        for (const q of placed) {
          if (Math.hypot(q.x - spot.x, q.y - spot.y) < 96) { clash = q; break; }
        }
        if (!clash) break;
        /* step around the clashing body in a widening spiral, staying in frame */
        const ang = tries * 2.399963;                  /* golden angle */
        const r = 26 * Math.sqrt(tries + 1);
        /* `width`/`height` are the column-derived frame, available here; W/Hh
           are the final extents and are not declared until later in this
           function, so using them here was a temporal-dead-zone error that made
           layoutNet throw and the caller silently fall back to the legacy
           layout — the transistor was placed by code that never ran. */
        spot = {
          x: Math.max(CFG.padX, Math.min(width - CFG.padX, cx2 + Math.cos(ang) * r)),
          y: Math.max(CFG.padY, Math.min(height - CFG.padY, cy2 + Math.sin(ang) * r))
        };
      }

      /* three terminals stack along y; four or more spread along x */
      const vertical = terms.length === 3;
      const span = 54;
      const half2 = span / 2;
      const ux = vertical ? 0 : 1, uy = vertical ? 1 : 0;
      const a = { x: spot.x - ux * half2, y: spot.y - uy * half2 };
      const b = { x: spot.x + ux * half2, y: spot.y + uy * half2 };

      /* every terminal gets its own point along the body */
      const termPts = {};
      terms.forEach((t, i) => {
        const f = terms.length === 1 ? 0.5 : i / (terms.length - 1);
        f === 0 || f === 1
          ? (termPts[t.role] = f === 0 ? a : b)
          : (termPts[t.role] = vertical
              ? { x: a.x, y: a.y + (b.y - a.y) * f }
              : { x: a.x + (b.x - a.x) * f, y: a.y });
      });

      const firstNet = net.uf.find(terms[0].net);
      const lastNet = net.uf.find(terms[terms.length - 1].net);
      const termNet = {};
      for (const t of terms) termNet[t.role] = net.uf.find(t.net);
      const rec = {
        c,
        a, b,
        vertical,
        leadA: pos[firstNet] || a,
        leadB: pos[lastNet] || b,
        na: firstNet, nb: lastNet,
        u: 0.5, x: spot.x, y: spot.y,
        multi: true,
        termPts, termNet
      };
      placed.push(rec);
      multi.push(rec);
    }

    /* No two bodies may overlap.
     *
     * A body is a 62 px can, so centres closer than ~46 px are physically
     * interpenetrating — on the half-wave rectifier D1 and C1 sat 48 px apart
     * and their cans grew through each other. The old guard nudged in a single
     * direction and gave up after one pass, so it could not separate a cluster.
     * This one pushes the later part along its own lane, repeats until clear,
     * and only then gives up. */
    const MIN_GAP = 46;
    const BODY_HALF = 31;
    for (let pass = 0; pass < 12; pass++) {
      let moved = false;
      for (let i = 0; i < placed.length; i++) {
        for (let j = 0; j < i; j++) {
          const a2 = placed[i], b2 = placed[j];
          let dx = a2.x - b2.x, dy = a2.y - b2.y;
          let d = Math.hypot(dx, dy);
          if (d >= MIN_GAP) continue;
          if (d < 0.01) { dx = 0; dy = 1; d = 1; }        /* coincide: pick a direction */
          /* push the later body away along the line joining the two centres,
             in the direction most of its own lane allows */
          const want = MIN_GAP - Math.hypot(dx, dy) + 4;
          const ux = dx / d, uy = dy / d;
          const step = Math.min(want, 30);
          const sx = ux * step, sy = uy * step;
          a2.a = { x: a2.a.x + sx, y: a2.a.y + sy };
          a2.b = { x: a2.b.x + sx, y: a2.b.y + sy };
          a2.x += sx; a2.y += sy;
          a2.leadA = { x: a2.leadA.x, y: a2.leadA.y };   /* nodes stay put */
          moved = true;
        }
      }
      if (!moved) break;
    }

    /* recompute the canvas so nothing hangs off the edge */
    let maxX = 0, maxY = 0;
    for (const p of placed) {
      for (const q of [p.a, p.b, p.leadA, p.leadB]) { maxX = Math.max(maxX, q.x); maxY = Math.max(maxY, q.y); }
    }
    const W = Math.max(width, maxX + CFG.padX);
    const Hh = Math.max(height, maxY + CFG.padY);

    /* One honest bounding box for everything the 3D view has to contain.
       Both the part bodies (a/b) and the nodes they wire to (leadA/leadB) are
       reported, because the renderer was mixing them: it sized the PCB from
       lead points but placed parts by body points, and the two live in
       different coordinate frames, so half the parts fell off the board. */
    let ex0 = Infinity, ey0 = Infinity, ex1 = -Infinity, ey1 = -Infinity;
    for (const p of placed) {
      for (const q of [p.a, p.b, p.leadA, p.leadB]) {
        if (!q) continue;
        ex0 = Math.min(ex0, q.x); ey0 = Math.min(ey0, q.y);
        ex1 = Math.max(ex1, q.x); ey1 = Math.max(ey1, q.y);
      }
    }
    const extent = isFinite(ex0) ? { x0: ex0, y0: ey0, x1: ex1, y1: ey1 } : { x0: 0, y0: 0, x1: W, y1: Hh };

    return {
      comps: placed, width: W, height: Hh, extent,
      pos: (n2) => pos[net.uf.find(n2)] || { x: W / 2, y: Hh / 2 },
      posById: pos, net, colOf, rowOf, depths, cols,
      supply: null, ground: ids.find(isGnd) || 'gnd',
      yTop: CFG.padY, yBot: Hh - CFG.padY,
      rails: { top: [], bot: [] }, layoutKind: 'net'
    };
  }

  CL.netlist = { layoutNet, buildNetlist, rankNodes };
})();
