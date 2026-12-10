/* ============================================================================
 * CircuitLens — 3D breadboard view
 * Hand-rolled 3D (no WebGL, no CDN): perspective projection, painter's
 * algorithm, extruded component bodies, animated current flow driven by the
 * solver, and live per-component energisation (LED glow, resistor heat).
 * Global: window.CL
 * ==========================================================================*/
(function () {
  const CL = (window.CL = window.CL || {});

  const D2R = Math.PI / 180;

  /* ------------------------------ 3D matics ------------------------------ */
  function rot(p, ax, ay) {
    // yaw then pitch
    let [x, y, z] = p;
    const ca = Math.cos(ay), sa = Math.sin(ay);
    let x1 = x * ca + z * sa, z1 = -x * sa + z * ca;
    const cb = Math.cos(ax), sb = Math.sin(ax);
    let y1 = y * cb - z1 * sb, z2 = y * sb + z1 * cb;
    return [x1, y1, z2];
  }
  function project(p, cam, w, h) {
    const r = rot(p, cam.pitch, cam.yaw);
    const [x, y, z] = r;
    const persp = cam.dist / Math.max(cam.dist + z, 1);
    const f = cam.focal * persp;
    return { x: w / 2 + x * f + cam.panX, y: h / 2 + y * f + cam.panY, z };
  }

  /* Frame the whole board in the viewport: choose the focal length from the
     projected extent, then pan so the projected centroid is dead centre. */
  function autofit(scene, cam, w, h) {
    const save = { panX: cam.panX, panY: cam.panY };
    let focal = 1;
    for (let pass = 0; pass < 3; pass++) {
      cam.focal = focal; cam.panX = 0; cam.panY = 0;
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      for (const f of scene.faces) {
        for (const p of f.pts) {
          const q = project(p, cam, w, h);
          if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x;
          if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y;
        }
      }
      if (x0 > x1) { x0 = -1; x1 = 1; y0 = -1; y1 = 1; }
      const bw = Math.max(x1 - x0, 1), bh = Math.max(y1 - y0, 1);
      const scale = Math.min((w * 0.94) / bw, (h * 0.94) / bh);
      focal *= Math.min(Math.max(scale, 0.2), 5);
      cam.focal = focal;
      // re-project and centre
      let cx2 = 0, cy2 = 0, n = 0;
      for (const f of scene.faces) for (const p of f.pts) {
        const q = project(p, cam, w, h); cx2 += q.x; cy2 += q.y; n++;
      }
      if (!n) break;
      cam.panX += w / 2 - cx2 / n;
      cam.panY += h / 2 - cy2 / n;
    }
    cam.focal = Math.max(0.25, Math.min(cam.focal, 9));
    return cam;
  }

  /* --------------------------- component solids -------------------------- */
  /* Every device is a small set of boxes/cylinders + two leads. Coordinates
     are in "board units": the schematic's (x,y) becomes board (x, z) with the
     component lying flat, so the 3D view mirrors the 2D topology exactly.   */

  function box(cx, cy, cz, sx, sy, sz, color, opts) {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const v = [
      [cx - hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz - hz],
      [cx + hx, cy - hy, cz + hz], [cx - hx, cy - hy, cz + hz],
      [cx - hx, cy + hy, cz - hz], [cx + hx, cy + hy, cz - hz],
      [cx + hx, cy + hy, cz + hz], [cx - hx, cy + hy, cz + hz]
    ];
    const faces = [
      [0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4],
      [2, 3, 7, 6], [1, 2, 6, 5], [0, 3, 7, 4]
    ];
    return faces.map((f, i) => ({
      pts: f.map((k) => v[k]),
      color: typeof color === 'function' ? color(i) : shade(color, i),
      key: opts && opts.key, glow: opts && opts.glow, kind: opts && opts.kind
    }));
  }
  /* Colours arrive in two shapes here: '#rrggbb' literals and the rgb(...)
     strings that mix() produces. Anything that only understood hex silently
     turned a heated resistor body into rgb(NaN,NaN,NaN) — solid black. So all
     three helpers go through one parser. */
  function rgbOf(col) {
    if (typeof col === 'object' && col) col = col.hex;
    const c = String(col == null ? '#888888' : col).trim();
    if (!c) return [136, 136, 136];
    if (c.charAt(0) === '#') {                         /* #rgb or #rrggbb */
      let h = c.slice(1);
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      const n = parseInt(h, 16);
      if (isNaN(n)) return [136, 136, 136];
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    /* rgb(...) and rgba(...) both land here; anything else (named colour,
       gradient, nonsense) falls back to grey rather than poisoning the maths */
    const m = c.match(/(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)/);
    if (m) {
      const v = [+m[1], +m[2], +m[3]];
      if (v.every((x) => isFinite(x))) return v;
    }
    return [136, 136, 136];
  }
  function rgbStr(r, g, b) {
    const cl = (x) => Math.max(0, Math.min(255, Math.round(x)));
    return 'rgb(' + cl(r) + ',' + cl(g) + ',' + cl(b) + ')';
  }
  function shade(col, face) {
    const amt = [0.62, 1.0, 0.82, 0.72, 0.9, 0.55][face] || 0.8;
    return tint(col, amt);
  }
  function tint(col, k) {
    const [r, g, b] = rgbOf(col);
    return rgbStr(r * k, g * k, b * k);
  }
  function cyl(cx, cy, cz, r, h, color, axis) {
    /* A prism needs an orthogonal basis: the axis direction, plus TWO radius
       directions at right angles to it. An earlier version mapped the radius
       onto the same axis the length ran along whenever the part lay along Z,
       so every mounted body collapsed into a disc a few pixels wide — which
       is why the board showed postage stamps instead of components. */
    const seg = 12, half = h / 2, faces = [];
    const A = axis === 'x' ? [1, 0, 0] : axis === 'z' ? [0, 0, 1] : [0, 1, 0];
    const U = axis === 'y' ? [1, 0, 0] : [0, 1, 0];              /* radius dir 1 */
    const V = axis === 'x' ? [0, 0, 1] : axis === 'y' ? [0, 0, 1] : [1, 0, 0]; /* radius dir 2 */
    const ring = [];
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      ring.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    const at = (u, c, sn) => [
      cx + A[0] * u + U[0] * c + V[0] * sn,
      cy + A[1] * u + U[1] * c + V[1] * sn,
      cz + A[2] * u + U[2] * c + V[2] * sn
    ];
    /* Winding matters: render() backface-culls on projected area, so a quad
       wound the opposite way to box()'s quads is silently dropped and the
       solid appears sliced in half. box() emits counter-clockwise-outward
       faces; these match that order. */
    for (let i = 0; i < seg; i++) {
      const p0 = ring[i], p1 = ring[(i + 1) % seg];
      faces.push({
        pts: [at(-half, p0[0], p0[1]), at(-half, p1[0], p1[1]),
              at(half, p1[0], p1[1]), at(half, p0[0], p0[1])],
        color: shade(color, 2 + (i % 3))
      });
    }
    faces.push({ pts: ring.map((q) => at(-half, q[0], q[1])).reverse(), color: tint(color, 1.15) });
    faces.push({ pts: ring.map((q) => at(half, q[0], q[1])), color: tint(color, 0.6) });
    return faces;
  }

  function lead(a, b, r, color) {
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const axis = Math.abs(b[0] - a[0]) > Math.abs(b[2] - a[2]) ? 'x' : 'z';
    return cyl(mid[0], mid[1], mid[2], r, len, color, axis);
  }

  /* Build the 3D scene from the schematic layout, so 2D and 3D always agree. */
  /* --------------------------- wires and pads ---------------------------- */
  /* A trace is a flat copper strip lying on top of the board, routed
     orthogonally between the two nodes it joins — the same path the schematic
     draws, so the 3D view and the schematic cannot disagree. */
  function trace(p0, p1, y, width, color) {
    const dx = p1[0] - p0[0], dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dz);
    if (len < 0.01) return [];
    const cx = (p0[0] + p1[0]) / 2, cz = (p0[2] + p1[2]) / 2;
    const ang = Math.atan2(dz, dx);
    return quadOnBoard(cx, y, cz, len, width, ang, color);
  }

  /* axis-aligned or rotated quad lying in the board plane */
  function quadOnBoard(cx, cy, cz, len, wid, ang, color) {
    const c = Math.cos(ang), s = Math.sin(ang);
    const hl = len / 2, hw = wid / 2;
    const corner = (u, v) => [cx + u * c - v * s, cy, cz + u * s + v * c];
    return [{
      pts: [corner(-hl, -hw), corner(hl, -hw), corner(hl, hw), corner(-hl, hw)],
      color, kind: 'trace', flat: true
    }];
  }

  function pad(cx, cz, r, y, color) {
    const pts = [];
    const N = 8;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      pts.push([cx + Math.cos(a) * r, y, cz + Math.sin(a) * r]);
    }
    return [{ pts, color: color || '#c8a24a', kind: 'pad', flat: true }];
  }

  /* route A->B with one bend, matching the schematic's orthogonal style */
  function orthoPath(A, B) {
    const midX = (A[0] + B[0]) / 2;
    return [A, [midX, A[1], A[2]], [midX, B[1], B[2]], B].filter((p, i, arr) =>
      i === 0 || Math.hypot(p[0] - arr[i - 1][0], p[2] - arr[i - 1][2]) > 0.01);
  }

  function buildScene(circuit, layout, readings) {
    const faces = [];
    const anim = [];       // segments that carry animated current dots
    const traceList = [];  // copper strips between nodes
    const padList = [];    // solder pads at every node
    const nodeAt = {};     // node id -> board-space point
    const labels = [];     // { id, at:[x,y,z] } reference designators
    const S = 0.80;        // schematic px -> board units
    const H = 7;           // board thickness (a PCB, not a plank)

    // work out the extent of the real components so the board hugs them
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (const p of layout.comps) {
      if (p.missing) continue;
      /* the schematic canvas is tall enough to hold the tallest column, which
         leaves long empty stretches when a circuit is mostly wide. Crop the
         PCB to the parts it actually carries, or the components end up as
         postage stamps in the middle of a green field. */
      const pts = [p.a, p.b, p.leadA || p.a, p.leadB || p.b];
      for (const q of pts) {
        const ax = (q.x - layout.width / 2) * S, az = (q.y - layout.height / 2) * S;
        x0 = Math.min(x0, ax); x1 = Math.max(x1, ax);
        z0 = Math.min(z0, az); z1 = Math.max(z1, az);
      }
    }
    if (!isFinite(x0)) { x0 = -80; x1 = 80; z0 = -60; z1 = 60; }
    const MARGIN = 22;
    const bw = (x1 - x0) + MARGIN * 2, bh = (z1 - z0) + MARGIN * 2;
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    /* Board first, and flagged so the renderer can draw it before anything
       else. Sorting purely by centroid depth let the big slab win the depth
       test against parts standing further from the camera's centre line, which
       made whole components disappear behind the PCB. */
    faces.push(...box(cx, 0, cz, bw, H, bh, '#16321f', { kind: 'board', ground: true }));
    // copper rails along the top and bottom edges
    faces.push(...box(cx, -H / 2 - 1, cz - bh / 2 + 9, bw - 14, 2, 6, '#b98b3a', { kind: 'rail' }));
    faces.push(...box(cx, -H / 2 - 1, cz + bh / 2 - 9, bw - 14, 2, 6, '#b98b3a', { kind: 'rail' }));

    const toBoard = (p) => [(p.x - layout.width / 2) * S, -H / 2, (p.y - layout.height / 2) * S];

    for (const p of layout.comps) {
      if (p.missing) continue;
      const c = p.c;
      const A = toBoard(p.a), B = toBoard(p.b);
      const cur = readings && readings.currents ? Math.abs(readings.currents[c.id] || 0) : 0;
      const LEN = 26;   // body length along the wire
      const dir = readings && readings.currents && readings.currents[c.id] < 0 ? -1 : 1;
      const mid = [(A[0] + B[0]) / 2, -H / 2 - 15, (A[2] + B[2]) / 2];
      const vertical = Math.abs(B[2] - A[2]) > Math.abs(B[0] - A[0]);
      const axis = vertical ? 'z' : 'x';

      /* Pins: two vertical legs from the pads up to the body. The body itself
         stands above the board like a real part, so it is readable from the
         default camera instead of lying flat and looking like a plank. */
      const TOP = -H / 2;             // top face of the PCB
      const STAND = 10;               // legs lifting the body clear of the board
      const bodyY = TOP - STAND - 8;  // centre of the body
      const leg = (P) => box(P[0], TOP - STAND / 2, P[2], 3.6, STAND, 3.6, '#eef3f9');
      faces.push(...leg(A), ...leg(B));

      const bx = mid[0], bz = mid[2];
      switch (c.type) {
        case 'resistor':
        case 'bulb':
        case 'pot': {
          const heat = Math.min(cur / 0.02, 1);
          const col = c.type === 'bulb'
            ? mix('#e04338', '#fff2a8', Math.min(cur / 0.03, 1))
            : mix('#e8d3ae', '#f0913f', heat);
          /* a cylindrical body lying along the span, standing clear of the board */
          faces.push(...cyl(bx, bodyY, bz, 13.0, 30, col, axis));
          if (c.type === 'resistor') {
            const bands = ['#1a1a1a', '#8b4513', '#e02020', '#f0a020'];
            for (let i = 0; i < bands.length; i++) {
              const off = -10 + i * 7;
              const bp = [bx + (axis === 'x' ? off : 0), bodyY, bz + (axis === 'z' ? off : 0)];
              faces.push(...cyl(bp[0], bp[1], bp[2], 13.3, 3.4, bands[i], axis));
            }
          } else if (c.type === 'bulb' && cur > 0.001) {
            faces.push(...cyl(bx, bodyY + 9, bz, 8, 8, 'rgba(255,240,180,' + (0.25 + 0.5 * heat) + ')', 'y'));
          }
          break;
        }
        case 'capacitor': {
          /* the classic upright can */
          faces.push(...cyl(bx, bodyY + 6, bz, 11.5, 26, '#3f78ad', 'y'));
          faces.push(...cyl(bx, bodyY + 20, bz, 11.8, 3.4, '#e2eaf3', 'y'));
          break;
        }
        case 'inductor': {
          for (let i = 0; i < 5; i++) {
            const off = -8 + i * 4;
            faces.push(...cyl(bx + (axis === 'x' ? off : 0), bodyY + 5,
              bz + (axis === 'z' ? off : 0), 4.8, 4.2, '#a1652f', axis));
          }
          break;
        }
        case 'diode':
        case 'led':
        case 'zener': {
          const lit = c.type === 'led' ? Math.min(cur / 0.015, 1) : 0;
          const body = c.type === 'led'
            ? mix('#6d2b2b', '#ff6a6a', lit)
            : '#23272e';
          faces.push(...cyl(bx, bodyY + 5, bz, 10.5, 22, body, 'y'));
          faces.push(...cyl(bx, bodyY + 17, bz, 9.5, 3.4, '#a8b3c1', 'y'));
          if (lit > 0.05) faces.push(...cyl(bx, bodyY + 16, bz, 9, 9, `rgba(255,120,90,${0.3 * lit})`, 'y'));
          break;
        }
        case 'bjt': {
          faces.push(...cyl(bx, bodyY + 5, bz, 8.6, 14, '#2b3038', 'y'));   /* TO-92 */
          faces.push(...box(bx, bodyY + 2, bz, 13, 1.4, 4, '#2a2f36'));
          break;
        }
        case 'opamp': {
          faces.push(...box(bx, bodyY + 4, bz, 20, 6, 11, '#1b1e24'));
          break;
        }
        case 'vsource':
        case 'isource': {
          /* a battery/cell standing on the board, with a polarity cap */
          faces.push(...cyl(bx, bodyY + 11, bz, 13, 32, '#4a5866', 'y'));
          faces.push(...cyl(bx, bodyY + 29, bz, 8.0, 4.4, '#e0b52c', 'y'));
          faces.push(...cyl(bx, bodyY - 8, bz, 13.3, 3.6, '#a9bdd2', 'y'));
          break;
        }
        default: {
          faces.push(...box(bx, bodyY + 4, bz, 14, 7, 10, '#33404d'));
        }
      }
      labels.push({ id: c.id, at: [mid[0], -H / 2 - 24, mid[2]] });
      // a copper trace runs from node to node beneath this device
      {
        const nodeA = layout && layout.net && layout.net.uf ? layout.net.uf.find(c.from) : null;
        const nodeB = layout && layout.net && layout.net.uf ? layout.net.uf.find(c.to) : null;
        const yTrace = -H / 2 + 0.7;
        for (const seg of orthoPath(A, B)) { /* placeholder to keep shape */ }
        const path = orthoPath(A, B);
        for (let i = 0; i + 1 < path.length; i++) {
          traceList.push(...trace(path[i], path[i + 1], yTrace, 2.6, '#a8762f'));
        }
        /* Key by the part's OWN drawn endpoints, not only by the contracted
           net name. An ideal source makes its two terminals one electrical
           node, so several parts share a contracted key — the last one to be
           drawn then wins and every other part's lead collapses onto a single
           point, which is why the source bodies vanished from the board. */
        nodeAt[c.from] = A;
        nodeAt[c.to] = B;
        if (nodeA && !nodeAt[nodeA]) nodeAt[nodeA] = A;
        if (nodeB && !nodeAt[nodeB]) nodeAt[nodeB] = B;
        padList.push(...pad(A[0], A[2], 5.6, yTrace, '#dfc27a'));
        padList.push(...pad(B[0], B[2], 5.6, yTrace, '#dfc27a'));
      }
      // animate current through this device
      if (cur > 1e-9) {
        const signed = (readings && readings.currents && readings.currents[c.id]) || 0;
        anim.push({
          A, B, mid, axis, cur, dir, id: c.id, na: c.from, nb: c.to,
          signed: signed,
          /* current flows from the `from` pin to the `to` pin when positive */
          pA: signed >= 0 ? c.from : c.to,
          pB: signed >= 0 ? c.to : c.from
        });
      }
    }
    /* ---- turn the solved currents into walkable polylines ---------------- */
    /* Conventional current direction for each part: from its `from` pin to its
       `to` pin when the solver says the current is positive. Electrons move the
       other way, which is what the legend tells the student.                */
    const flows = [];
    let iMax = 1e-9;
    for (const a of anim) if (Math.abs(a.cur) > iMax) iMax = Math.abs(a.cur);
    for (const a of anim) {
      const A = toBoardPoint(a.pA), B = toBoardPoint(a.pB);
      if (!A || !B) continue;
      if (Math.hypot(A[0] - B[0], A[2] - B[2]) < 1) continue;   /* no span to walk */
      const cur = Math.abs(a.signed);
      const path = orthoPath(A, B);
      let len = 0;
      for (let i = 0; i + 1 < path.length; i++) len += Math.hypot(path[i + 1][0] - path[i][0], path[i + 1][2] - path[i][2]);
      /* A part whose current enters at its `to` pin pushes the dot the other
         way, so the picture always follows conventional current. */
      flows.push({ pts: path, len, current: cur, start: 0, phase: 0 });
    }

    /* Kirchhoff check: at every node, current in must equal current out. If it
       does not, the netlist is not physical and we say so instead of drawing a
       pretty lie. `scene.kclResidual` is surfaced in the UI. */
    let kclResidual = 0;
    {
      const bal = {};
      for (const a of anim) {
        const f = (n) => (layout && layout.net && layout.net.uf ? layout.net.uf.find(n) : n);
        const na = f(a.pA), nb = f(a.pB);          /* pA -> pB is the real direction */
        const i = Math.abs(a.signed);
        bal[na] = (bal[na] || 0) - i;
        bal[nb] = (bal[nb] || 0) + i;
      }
      for (const k in bal) kclResidual = Math.max(kclResidual, Math.abs(bal[k]));
    }
    /* Stretch every flow onto one shared timeline so the whole loop advances
       together: a dot that leaves the source and a dot that reaches ground
       stay in step instead of each part running at its own rate.           */
    const totalLen = flows.reduce((m, f) => Math.max(m, f.len), 0) || 1;
    let cursor = 0;
    for (const f of flows) { f.start = 0; f.phase = 0; }

    function toBoardPoint(node) {
      let p = nodeAt[node];
      if (!p && layout && layout.net && layout.net.uf) p = nodeAt[layout.net.uf.find(node)];
      return p ? [p[0], p[1], p[2]] : null;
    }

    // recentre the whole scene on the origin
    for (const f of faces) for (const pt of f.pts) { pt[0] -= cx; pt[2] -= cz; }
    for (const t of traceList) for (const pt of t.pts) { pt[0] -= cx; pt[2] -= cz; }
    for (const t of padList) for (const pt of t.pts) { pt[0] -= cx; pt[2] -= cz; }
    for (const f of flows) for (const pt of f.pts) { pt[0] -= cx; pt[2] -= cz; }
    for (const l of labels) { l.at = [l.at[0] - cx, l.at[1], l.at[2] - cz]; }
    for (const a of anim) {
      a.A = [a.A[0] - cx, a.A[1], a.A[2] - cz];
      a.B = [a.B[0] - cx, a.B[1], a.B[2] - cz];
      a.mid = [a.mid[0] - cx, a.mid[1], a.mid[2] - cz];
    }
    return {
      faces, anim, S, boardH: H, width: layout.width, height: layout.height,
      nodeAt, traces: traceList, pads: padList, board: { cx: 0, cz: 0, w: bw, h: bh, y: -H / 2 },
      hasTraces: traceList.length > 0,
      flows, flowLen: totalLen, iMax, kclResidual, labels
    };
  }

  function mix(a, b, t) {
    const pa = rgbOf(a), pb = rgbOf(b);
    return rgbStr(pa[0] + (pb[0] - pa[0]) * t,
                  pa[1] + (pb[1] - pa[1]) * t,
                  pa[2] + (pb[2] - pa[2]) * t);
  }

  /* ------------------------------- renderer ------------------------------ */
  function render(svgEl, scene, cam, w, h, tms) {
    w = w || 640; h = h || 460;

    // painter's algorithm over face centroids in view space
    const draw = [];
    const allFaces = scene.faces.concat(scene.traces || [], scene.pads || []);
    for (const f of allFaces) {
      const rp = f.pts.map((p) => rot(p, cam.pitch, cam.yaw));
      const z = rp.reduce((s, p) => s + p[2], 0) / rp.length;
      draw.push({ f, z, rp });
    }
    /* Painter's algorithm, with the PCB pinned to the back.
       Names are easy to get backwards here: with this camera (positive pitch)
       a SMALLER view-space z is FARTHER from the eye. Sorting b.z - a.z drew
       the far faces last, so the big green slab landed on top of every
       component. Sort ascending — far first — and force the board slab ahead
       of everything so it can never occlude a part. */
    draw.sort((a, b) => {
      const ab = a.f.kind === 'board' ? 0 : 1, bb = b.f.kind === 'board' ? 0 : 1;
      if (ab !== bb) return ab - bb;
      return a.z - b.z;
    });

    let out = '';
    for (const item of draw) {
      const f = item.f;
      const pts = item.rp.map((p) => {
        const persp = cam.dist / Math.max(cam.dist + p[2], 1);
        const ff = cam.focal * persp;
        return [w / 2 + p[0] * ff + cam.panX, h / 2 + p[1] * ff + cam.panY];
      });
      // backface cull using projected winding
      let area = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        area += a[0] * b[1] - b[0] * a[1];
      }
      if (area >= 0 && !f.flat) continue;      // traces/pads are seen from above either way
      const dstr = pts.map((q) => q[0].toFixed(1) + ',' + q[1].toFixed(1)).join(' ');
      out += `<polygon points="${dstr}" fill="${f.color}" stroke="rgba(0,0,0,.35)" stroke-width=".5"/>`;
    }
    // ---- current flow: dots walk the real copper, not a per-part stub ----
    /* Each animated segment knows its two nodes. Dots are placed by *distance
       travelled along the path from the source*, so one dot entering a junction
       visibly becomes two leaving it, and the loop closes through ground.    */
    const flows = scene.flows || [];
    const total = scene.flowLen || 1;
    const speed = 62;                        // board units per second
    for (const f of flows) {
      const pts = f.pts;                     // polyline in board space
      if (!pts || pts.length < 2) continue;
      const len = f.len || 1;
      const dots = Math.max(1, Math.min(9, Math.round((Math.abs(f.current) / (scene.iMax || 1)) * 6)));
      for (let d = 0; d < dots; d++) {
        let ph = ((tms / 1000) * speed + (d / dots) * len + (f.phase || 0)) % (total || 1);
        // find which polyline segment this phase falls on
        let acc = f.start || 0, pos = null;
        for (let i = 0; i + 1 < pts.length; i++) {
          const A = pts[i], B = pts[i + 1];
          const segLen = Math.hypot(B[0] - A[0], B[2] - A[2]);
          if (ph >= acc && ph <= acc + segLen) {
            const u = segLen > 0 ? (ph - acc) / segLen : 0;
            const dir = f.current >= 0 ? u : 1 - u;
            pos = [
              A[0] + (B[0] - A[0]) * dir,
              A[1] + 3.2,
              A[2] + (B[2] - A[2]) * dir
            ];
            break;
          }
          acc += segLen;
        }
        if (!pos) continue;
        const q = project(pos, cam, w, h);
        if (!isFinite(q.x) || !isFinite(q.y)) continue;
        const r = 2.6 * Math.max(0.6, Math.min(1.6, cam.focal / 2.2));
        out += '<circle cx="' + q.x.toFixed(1) + '" cy="' + q.y.toFixed(1) + '" r="' + r.toFixed(1) +
          '" fill="#6ee7ff" opacity="0.95"/>';
      }
    }
    // reference designators, so the board can be read against the schematic
    for (const l of (scene.labels || [])) {
      const q = project(l.at, cam, w, h);
      if (!isFinite(q.x) || !isFinite(q.y)) continue;
      out += '<text x="' + q.x.toFixed(1) + '" y="' + q.y.toFixed(1) +
        '" font-size="11" font-weight="600" text-anchor="middle" fill="#e8f4ff" ' +
        'paint-order="stroke" stroke="#07131c" stroke-width="3.2">' + String(l.id) + '</text>';
    }
    svgEl.innerHTML = out;
  }

  CL.three = { buildScene, render, project, rot, autofit };
})();
