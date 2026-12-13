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
      } else if (c.type === 'scr') {
        const pn = c.pins || {};
        pins.push(
          { c, role: 'anode', node: pn.anode || pn.a || c.anode || c.a },
          { c, role: 'cathode', node: pn.cathode || pn.k || c.cathode || c.k },
          { c, role: 'gate', node: pn.gate || pn.g || c.gate || c.g }
        );
        continue;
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
      if (c.type === 'bjt' || c.type === 'opamp' || c.type === 'scr') continue;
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

    /* Depth from the source, by BFS — but the ground return must not shortcut
     * the chain.
     *
     * A plain BFS is correct for a mesh. On a SERIES circuit it collapses the
     * picture: the divider is V1: vin-gnd, R1: vin-vout, R2: vout-gnd, so BFS
     * puts vin at 0 and both gnd and vout at 1. The board then drew one part
     * alone in the first column and two in the second, leaving a long empty
     * stretch of laminate between them and turning a three-part circuit into a
     * wide ribbon.
     *
     * Ground is the RETURN. It belongs at the far end of the chain, so it is
     * kept out of the BFS frontier and given its own last depth; every other
     * node keeps the shortest path that does not run through ground.
     */
    const gndId = ids.find(isGnd);
    const depth = { [start]: 0 };
    const q = [start];
    while (q.length) {
      const u = q.shift();
      for (const { n } of adj[u]) {
        if (n === gndId) continue;             /* the return does not advance */
        if (!(n in depth)) { depth[n] = depth[u] + 1; q.push(n); }
      }
    }
    /* ground sits one past the deepest real node, so the chain runs INTO it */
    let deepest = 0;
    for (const id of ids) if (id !== gndId) deepest = Math.max(deepest, depth[id] || 0);
    if (gndId !== undefined) depth[gndId] = deepest + 1;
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
    opamp: ['in+', 'in-', 'out'],
    scr: ['anode', 'cathode', 'gate']
  };

  const PIN_ALIASES_LOCAL = {
    c: ['c', 'collector', 'drain'],
    b: ['b', 'base', 'gate'],
    e: ['e', 'emitter', 'source'],
    anode: ['anode', 'a'],
    cathode: ['cathode', 'k'],
    gate: ['gate', 'g'],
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

    /* ---- NODE GRID ------------------------------------------------------
     *
     * Place NODES on a grid, then draw each part as a symbol sitting ON the
     * line between its two nodes. The old code did the opposite: it grouped
     * parts into "channels" between columns and gave each part a lane inside
     * that channel, so a part was routinely perpendicular to its own
     * connection. On the divider that drew R1 (vin at (74,272) to vout at
     * (224,68)) as a VERTICAL body at (187,170) with two right-angle arms
     * reaching across empty space, and R2 (vout to gnd, a pure vertical drop)
     * as a HORIZONTAL body. Every wire looked broken because the shapes did
     * not lie on the wires, and the 3D board inherited the same nonsense
     * because it is generated from these same positions.
     *
     * The rules, in order:
     *   1. gnd is the bottom row; a node's row is its hop distance from the
     *      rail, so a part between adjacent rows is drawn vertically.
     *   2. Nodes on the same row are placed left to right in depth-first order
     *      from gnd, which keeps neighbours in the drawing near each other.
     *   3. A part whose two nodes share a row is horizontal — that is correct
     *      and it is how R1 should look (a series element along the top).
     *   4. No two nodes may share a point.
     */
    const adj = {};
    for (const id of ids) adj[id] = [];
    for (const e of net.edges) { adj[e.a].push(e.b); adj[e.b].push(e.a); }

    /* distance from the rail */
    const rail = net.uf.find('gnd') && ids.indexOf(net.uf.find('gnd')) >= 0
      ? net.uf.find('gnd') : ids[0];
    const dist = {}; const bfsOrder = [];
    (function bfs() {
      dist[rail] = 0; bfsOrder.push(rail);
      const q = [rail];
      while (q.length) {
        const u = q.shift();
        for (const v of adj[u]) {
          if (dist[v] !== undefined) continue;
          dist[v] = dist[u] + 1; bfsOrder.push(v); q.push(v);
        }
      }
    })();
    for (const id of ids) if (dist[id] === undefined) { dist[id] = 0; bfsOrder.push(id); }

    /* column order: depth-first from the rail so connected nodes sit together */
    const colIdx = {}; let nextCol = 0;
    const seen = {};
    const visit = (u) => {
      if (seen[u]) return;
      seen[u] = 1; colIdx[u] = nextCol++;
      const kids = adj[u].slice().sort((m, n) => (dist[m] - dist[n]) || (m < n ? -1 : 1));
      for (const v of kids) visit(v);
    };
    visit(rail);
    for (const id of ids) visit(id);

    /* ---- place the nodes ------------------------------------------------
     *
     * A node's row is its hop distance from the rail... except for the rail
     * itself, which gets its own BOTTOM ROW.
     *
     * Hop distance alone put gnd on the same row as the live nodes, so a part
     * that returns to gnd (R2 on the divider: vout at (528,116) down to
     * gnd at (176,232)) spanned the whole drawing diagonally and its right-angle
     * fold landed on top of the supply wire. Every real schematic puts the
     * return on its own rail along the bottom, and that is what makes the
     * drawing readable: the rail runs under everything and each part drops
     * straight down onto it.
     *
     * So: the furthest row is the rail, everything else sits in a band above it
     * by hop count, and each node's column comes from a depth-first walk so
     * neighbours stay near each other.
     */
    const railId = rail;
    const liveIds = ids.filter((i) => i !== railId);
    const maxD = Math.max(1, ...liveIds.map((i) => dist[i]));
    const CW = CFG.colStep || 176, RH = CFG.rowStep || 116;
    const pos = {};
    for (const id of liveIds) {
      pos[id] = { x: (colIdx[id] + 1) * CW, y: (maxD - dist[id] + 1) * RH };
    }
    /* the rail spans the full width beneath everything */
    const xsLive = liveIds.map((i) => pos[i].x);
    const railX = xsLive.length
      ? (Math.min(...xsLive) + Math.max(...xsLive)) / 2
      : CW;
    pos[railId] = { x: railX, y: (maxD + 2) * RH };

    /* ---- centre the drawing in its own canvas ---------------------------
     *
     * Columns and rows are counted from 1, so the content sat in the right-hand
     * part of a canvas that always started at 0,0 and the whole schematic was
     * pushed into a corner with a large empty margin on the left. Re-centre
     * every node on the canvas the drawing actually occupies.
     */
    {
      const xs2 = [], ys2 = [];
      for (const id of ids) { xs2.push(pos[id].x); ys2.push(pos[id].y); }
      const x0 = Math.min(...xs2), x1 = Math.max(...xs2);
      const y0 = Math.min(...ys2), y1 = Math.max(...ys2);
      /* Centre on the drawing's OWN extent, not on the minimum canvas. Using
         CFG.minH put a tall schematic's top row above y=0 - inv-amp's vout node
         landed at y=-62 - so that node's name was drawn off-canvas and the
         drawing looked like it had a missing label and a wire going nowhere. */
      const cx2 = (x0 + x1) / 2, cy2 = (y0 + y1) / 2;
      /* Fit the canvas to the CONTENT with a sensible floor.
       *
       * minW/minH are 520x340, sized for a full schematic sheet. On a three-part
       * circuit that floor was doing real damage: the nodes were centred in a
       * canvas far bigger than they needed, so `vin` and `vout` sat at y=68 and
       * `gnd` at y=300 while every part body sat between y=158 and 210. The
       * board built from those numbers had a long empty band and the schematic
       * looked stretched. A smaller floor keeps a lone part from filling the
       * page while letting a small circuit stay compact. */
      CFG._w = Math.max(300, (x1 - x0) + CFG.padX * 2);
      CFG._h = Math.max(240, (y1 - y0) + CFG.padY * 2 + 40);
      for (const id of ids) {
        pos[id] = {
          x: pos[id].x - cx2 + CFG._w / 2,
          y: pos[id].y - cy2 + (CFG._h - 60) / 2
        };
      }
    }


    /* ---- place each part on the line between its two nodes --------------
     *
     * Every part is drawn as a symbol sitting ON the straight line between its
     * two nodes, so the wire is node -> glyph terminal -> glyph terminal ->
     * node with no arms and no branches. The layout guarantees that line is
     * either vertical (nodes in different rows) or horizontal (nodes in one
     * row), which is what makes the drawing read as a schematic.
     */
    /* ---- parallel parts get their own column ----------------------------
     *
     * Two parts between the same pair of nets (C1 and RL across a rectifier's
     * output, DZ and RL in a zener regulator) cannot both sit on the straight
     * line between those two nodes. Give each one its own COLUMN by splitting
     * the far net: the first keeps the node, the rest get a copy of it one
     * column further right, and the shared net's row runs across to join them.
     */
    const pairCount = {};
    for (const e of net.edges) {
      const k = [e.a, e.b].sort().join('~');
      pairCount[k] = (pairCount[k] || 0) + 1;
    }
    const pairSeen = {};
    /* the extra columns sit to the right of everything already placed */
    let spareX = Math.max(...ids.map((i) => pos[i].x));
    for (const e of net.edges) {
      const k = [e.a, e.b].sort().join('~');
      const n = pairCount[k] || 1;
      if (n < 2) continue;
      const i2 = (pairSeen[k] = (pairSeen[k] || 0));
      pairSeen[k] = i2 + 1;
      if (i2 === 0) continue;                 /* first part keeps the node */
      spareX += CW * 0.9;
      e._farX = spareX;                       /* draw this part at its own x */
    }

    const placed = [];
    for (const e of net.edges) {
      const A = pos[e.a], B = pos[e.b];
      if (!A || !B) continue;
      const vertical = Math.abs(B.x - A.x) < Math.abs(B.y - A.y);
      const half = 26;
      let mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
      if (e._farX !== undefined) {
        /* parallel part: its own column, sharing both nets' rows */
        mx = e._farX;
      }
      placed.push({
        c: e.c,
        a: { x: mx - (vertical ? 0 : half), y: my - (vertical ? half : 0) },
        b: { x: mx + (vertical ? 0 : half), y: my + (vertical ? half : 0) },
        vertical, leadA: A, leadB: B, na: e.a, nb: e.b,
        u: 0.5, x: mx, y: my
      });
    }

    const xs = []; for (const id of ids) xs.push(pos[id].x);
    const ys = []; for (const id of ids) ys.push(pos[id].y);
    /* The canvas is the content's size, floored at something a lone part will
       not fill. Taking Max(CFG.minW, ...) here reintroduced the 520x340 floor
       that the centring pass had just fitted the drawing to, so the work above
       had no effect on the final canvas. */
    const width = Math.max(300, CFG._w || 0, Math.max(...xs) + CFG.padX, spareX + CFG.padX);
    /* leave room under the rail for the ground symbol, which is drawn below it */
    const height = Math.max(240, CFG._h || 0, Math.max(...ys) + CFG.padY + 46);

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
      /* The spiral is for nudging a body off a PART. It used to run against
         every placed part with a 96px radius and no idea which part it had hit,
         so a transistor whose centroid happened to sit near a resistor was
         pushed 96px away — the ce-amp's Q1 ended up to the right of its own
         collector net, with the wire running past the symbol and stopping in
         mid-air. Only nudge off a genuine overlap (bodies are ~56px), and keep
         the nudge small. */
      const BODY_R = 56;
      for (let tries = 0; tries < MAXT; tries++) {
        let clash = null;
        for (const q of placed) {
          if (Math.hypot(q.x - spot.x, q.y - spot.y) < BODY_R) { clash = q; break; }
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

      /* Three-pin transistors stack along y. An SCR keeps its main anode /
         cathode terminals on a horizontal axis and places the gate off to the
         cathode side, matching the conventional diode-plus-gate symbol. */
      const vertical = c.type === 'scr' ? false : terms.length === 3;
      const span = 54;
      const half2 = span / 2;
      const ux = vertical ? 0 : 1, uy = vertical ? 1 : 0;
      let a = { x: spot.x - ux * half2, y: spot.y - uy * half2 };
      let b = { x: spot.x + ux * half2, y: spot.y + uy * half2 };

      /* every terminal gets a body pad at its named role */
      const termPts = {};
      if (c.type === 'scr') {
        a = { x: spot.x - 28, y: spot.y };
        b = { x: spot.x + 28, y: spot.y };
        termPts.anode = a;
        termPts.cathode = b;
        termPts.gate = { x: spot.x + 22, y: spot.y + 20 };
      } else {
        terms.forEach((t, i) => {
          const f = terms.length === 1 ? 0.5 : i / (terms.length - 1);
          f === 0 || f === 1
            ? (termPts[t.role] = f === 0 ? a : b)
            : (termPts[t.role] = vertical
                ? { x: a.x, y: a.y + (b.y - a.y) * f }
                : { x: a.x + (b.x - a.x) * f, y: a.y });
        });
      }

      const roleA = c.type === 'scr' ? terms.find((t) => t.role === 'anode') : terms[0];
      const roleB = c.type === 'scr' ? terms.find((t) => t.role === 'cathode') : terms[terms.length - 1];
      const firstNet = net.uf.find(roleA.net);
      const lastNet = net.uf.find(roleB.net);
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
          /* Multi-terminal pin anchors belong to the body, unlike the net
             nodes. Moving a transistor without translating termPts left its
             copper pads behind at the old location, while the symbol moved. */
          if (a2.termPts) {
            for (const role of Object.keys(a2.termPts)) {
              a2.termPts[role] = { x: a2.termPts[role].x + sx, y: a2.termPts[role].y + sy };
            }
          }
          a2.leadA = { x: a2.leadA.x, y: a2.leadA.y };   /* net nodes stay put */
          a2.leadB = { x: a2.leadB.x, y: a2.leadB.y };
          moved = true;
        }
      }
      if (!moved) break;
    }

    /* recompute the canvas so nothing hangs off the edge */
    let maxX = 0, maxY = 0;
    for (const p of placed) {
      for (const q of [p.a, p.b, p.leadA, p.leadB, ...Object.values(p.termPts || {})]) { maxX = Math.max(maxX, q.x); maxY = Math.max(maxY, q.y); }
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
      for (const q of [p.a, p.b, p.leadA, p.leadB, ...Object.values(p.termPts || {})]) {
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
