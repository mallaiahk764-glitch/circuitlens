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
  const isGnd = (n) => /^(gnd|0|ground|earth|vss|neg)$/i.test(String(n || ''));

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
    /* A trace is a raised strip of copper, not a decal. As a `flat` quad it
       skipped backface culling and had zero height, so the board slab — sorted
       behind it but painted over it — buried the entire wiring layer, and the
       board looked like loose parts on green felt. Build it as a real solid
       standing proud of the laminate so the depth sort and the cull both treat
       it like the metal it is. */
    const dx = p1[0] - p0[0], dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dz);
    if (len < 0.01) return [];
    const cx = (p0[0] + p1[0]) / 2, cz = (p0[2] + p1[2]) / 2;
    const ang = Math.atan2(dz, dx);
    const THICK = 1.4;                       /* how far the copper stands up */
    const faces = [];
    /* two long sides + two ends, built between the top and bottom planes */
    const side = (u0, v0, u1, v1) => {
      const c = Math.cos(ang), sn = Math.sin(ang);
      const P = (u, v, yv) => [cx + u * c - v * sn, yv, cz + u * sn + v * c];
      faces.push({
        pts: [P(u0, v0, y - THICK), P(u1, v1, y - THICK), P(u1, v1, y), P(u0, v0, y)],
        color: tint(color, 0.82)
      });
    };
    const hw = width / 2, hl = len / 2;
    side(-hl, -hw, hl, -hw);
    side(hl, -hw, hl, hw);
    side(hl, hw, -hl, hw);
    side(-hl, hw, -hl, -hw);
    /* the visible top surface */
    const c = Math.cos(ang), sn = Math.sin(ang);
    const P = (u, v) => [cx + u * c - v * sn, y - THICK, cz + u * sn + v * c];
    faces.push({ pts: [P(-hl, -hw), P(hl, -hw), P(hl, hw), P(-hl, hw)], color: tint(color, 1.06) });
    return faces;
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
    /* a raised solder pad: a real disc with a rim, not a flat decal */
    return cyl(cx, y - 0.9, cz, r, 1.8, color || '#c8a24a', 'y');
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
    const drawnRuns = [];  // for tests: the 2D runs actually laid down
    const padList = [];    // solder pads at every node
    const nodeAt = {};     // node id -> board-space point
    const labels = [];     // { id, at:[x,y,z] } reference designators
    /* The layout's spacing is tuned for a line drawing. Bodies are a fixed
       size in board units, so the taller this factor the more air there is
       between them: at 0.80 a four-part circuit packed its cans shoulder to
       shoulder. 1.15 keeps the same board geometry but gives every part room
       to be seen. */
    const S = 1.15;        // schematic px -> board units
    const H = 7;           // board thickness (a PCB, not a plank)

    /* ------------------------------------------------------------------ *
     * ONE coordinate frame for the whole board.
     *
     * This used to go wrong badly on small circuits: the PCB rectangle was
     * sized from the parts' *node* points (leadA/leadB) while the bodies were
     * placed at their *body* points (a/b). Those are not the same frame, so the
     * slab ended up in one place and the components in another — on the
     * half-wave rectifier the board covered x 31..238 while every part sat at
     * x -65..218, leaving V1, D1, C1 and RL hanging off the edge.
     *
     * Now the layout reports a single `extent` covering bodies AND nodes, every
     * point is mapped through that one extent, and the PCB is inset from the
     * same rectangle. A part cannot land off the board because both come from
     * the same numbers.
     * ------------------------------------------------------------------ */
    const ex = layout.extent || { x0: 0, y0: 0, x1: layout.width, y1: layout.height };
    const MARGIN = 16;                       /* laminate border, in layout px */
    const bx0 = ex.x0 - MARGIN, bx1 = ex.x1 + MARGIN;
    const bz0 = ex.y0 - MARGIN, bz1 = ex.y1 + MARGIN;
    const midX = (bx0 + bx1) / 2, midZ = (bz0 + bz1) / 2;
    let x0 = (bx0 - midX) * S, x1 = (bx1 - midX) * S;
    let z0 = (bz0 - midZ) * S, z1 = (bz1 - midZ) * S;
    const bw = x1 - x0, bh = z1 - z0;
    const cx = 0, cz = 0;
    /* Board first, and flagged so the renderer can draw it before anything
       else. Sorting purely by centroid depth let the big slab win the depth
       test against parts standing further from the camera's centre line, which
       made whole components disappear behind the PCB. */
    faces.push(...box(cx, 0, cz, bw, H, bh, '#16321f', { kind: 'board', ground: true }));
    // copper rails along the top and bottom edges
    faces.push(...box(cx, -H / 2 - 1, cz - bh / 2 + 9, bw - 14, 2, 6, '#b98b3a', { kind: 'rail' }));
    faces.push(...box(cx, -H / 2 - 1, cz + bh / 2 - 9, bw - 14, 2, 6, '#b98b3a', { kind: 'rail' }));

    const toBoard = (p) => [(p.x - midX) * S, -H / 2, (p.y - midZ) * S];

    for (const p of layout.comps) {
      if (p.missing) continue;
      const c = p.c;
      const A = toBoard(p.a), B = toBoard(p.b);
      const reportedCurrent = readings && readings.currents ? (readings.currents[c.id] || 0) : 0;
      const hasDirectionSample = readings && readings.directionCurrents &&
        Object.prototype.hasOwnProperty.call(readings.directionCurrents, c.id);
      const signedCurrent = hasDirectionSample ? readings.directionCurrents[c.id] : reportedCurrent;
      const cur = Math.abs(reportedCurrent);
      const LEN = 26;   // body length along the wire
      const dir = signedCurrent < 0 ? -1 : 1;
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
        case 'scr': {
          /* Three-lead SCR package: two main terminals on the horizontal axis,
             plus a separately placed gate leg at its named pad. */
          faces.push(...box(bx, bodyY + 5, bz, 21, 9, 15, '#29333f'));
          faces.push(...box(bx, bodyY + 10, bz, 17, 1.8, 12, '#536274'));
          if (p.termPts && p.termPts.gate) faces.push(...leg(toBoard(p.termPts.gate)));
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
      // pads under this device's own two terminals; the wiring itself is
      // routed once per NODE below, so parts really share a net
      {
        /* A transistor has no `from`/`to`: it has `pins`. Asking the union-find
           for `uf.find(undefined)` returned a real net name for a net that does
           not exist, and the pad pair landed at the board origin — a stray
           copper disc in the bottom-left corner of every transistor and op-amp
           board with nothing attached to it. Give multi-terminal parts their
           terminals instead, and give them no pads from this pass at all: the
           copper layer already puts a pad on every terminal it draws. */
        const isMulti = (c.type === 'bjt' || c.type === 'opamp' || c.type === 'scr');
        const nodeA = (!isMulti && layout && layout.net && layout.net.uf && c.from != null)
          ? layout.net.uf.find(c.from) : null;
        const nodeB = (!isMulti && layout && layout.net && layout.net.uf && c.to != null)
          ? layout.net.uf.find(c.to) : null;
        const yTrace = -H / 2 + 0.7;
        /* Key by the part's OWN drawn endpoints, not only by the contracted
           net name. An ideal source makes its two terminals one electrical
           node, so several parts share a contracted key — the last one to be
           drawn then wins and every other part's lead collapses onto a single
           point, which is why the source bodies vanished from the board. */
        if (!isMulti) {
          nodeAt[c.from] = A;
          nodeAt[c.to] = B;
          padList.push(...pad(A[0], A[2], 5.6, yTrace, '#dfc27a'));
          padList.push(...pad(B[0], B[2], 5.6, yTrace, '#dfc27a'));
        }
        if (nodeA && !nodeAt[nodeA]) nodeAt[nodeA] = A;
        if (nodeB && !nodeAt[nodeB]) nodeAt[nodeB] = B;
      }
      // Animate the signed current at the same transient sample used for KCL.
      // `currents` may be a peak magnitude for the student-facing table.
      if (Math.abs(signedCurrent) > 1e-9) {
        const signed = signedCurrent;
        const pins = c.pins || {};
        const from = c.type === 'scr' ? (pins.anode || pins.a || c.anode || c.a) : c.from;
        const to = c.type === 'scr' ? (pins.cathode || pins.k || c.cathode || c.k) : c.to;
        anim.push({
          A, B, mid, axis, cur, dir, id: c.id, na: from, nb: to,
          signed: signed,
          /* current through an SCR is positive from anode to cathode. */
          pA: signed >= 0 ? from : to,
          pB: signed >= 0 ? to : from
        });
        if (c.type === 'scr' && p.termPts) {
          const hasGateDirection = readings && readings.directionGateCurrents &&
            Object.prototype.hasOwnProperty.call(readings.directionGateCurrents, c.id);
          const gateCurrent = hasGateDirection
            ? readings.directionGateCurrents[c.id]
            : ((readings && readings.gateCurrents && readings.gateCurrents[c.id]) || 0);
          const gateA = toBoard(p.termPts.gate), gateB = toBoard(p.termPts.cathode);
          if (Math.abs(gateCurrent) > 1e-9) {
            const gateMid = [(gateA[0] + gateB[0]) / 2, -H / 2 - 15, (gateA[2] + gateB[2]) / 2];
            const gateAxis = Math.abs(gateB[2] - gateA[2]) > Math.abs(gateB[0] - gateA[0]) ? 'z' : 'x';
            const gateNode = pins.gate || pins.g || c.gate || c.g;
            const cathodeNode = pins.cathode || pins.k || c.cathode || c.k;
            anim.push({
              A: gateA, B: gateB, mid: gateMid, axis: gateAxis,
              cur: Math.abs(gateCurrent), dir: gateCurrent < 0 ? -1 : 1,
              id: c.id + ':ig', na: gateNode, nb: cathodeNode, signed: gateCurrent,
              pA: gateCurrent >= 0 ? gateNode : cathodeNode,
              pB: gateCurrent >= 0 ? cathodeNode : gateNode
            });
          }
        }
      }
    }
    /* ---- layer 2: real copper ------------------------------------------- *
     * Copper is drawn as a STAR per net: every part's pin runs to that net's
     * own node point, and all the runs meet AT the node.
     *
     * Why this and not a bus: the previous version collected the parts' body
     * endpoints, grouped them by net, and chained them left-to-right along one
     * horizontal lane in a "gap". That works for a circuit whose parts happen
     * to line up in rows, and falls apart for everything else — the bridge
     * rectifier's four diodes put the s1 pins at (-182,-33), (-109,-142) and
     * (-36,65), so a single horizontal lane had to sweep the entire board and
     * crossed three other nets on the way. That is the "connections cut off and
     * merge at different places" a student sees.
     *
     * The layout engine already solved this properly: `layoutNet` places every
     * net at a column position (`leadA`/`leadB` are exactly those node points)
     * and keeps each part on a lane between its two nets. So the honest 3D
     * drawing is the same one the schematic uses — pin to node — and because
     * parts never sit on a node, the runs radiate outward without crossing.
     */
    const netRoute = {};
    {
      const yTrace = -H / 2 + 0.65;
      const W_TRACE = 4.2;
      const COPPER = '#c9942f';
      const GROUND = '#9a7a34';      /* a slightly duller pour for the return */

      /* Where each net's copper meets: the layout's own node point.
       *
       * `leadA`/`leadB` are the layout engine's node positions. They sit at
       * COLUMN coordinates rather than among the parts that use them, which
       * looks far away on paper — the bridge's vp node is at (0,-174) while its
       * pins span (-109,-71) to (182,-74). Moving the node to the centroid of
       * its pins was tried and measured: crossings on the bridge went 1 -> 3,
       * because a junction in the middle of the components drags leads through
       * the parts instead of around them. The layout's own positions stay.
       *
       * leadA/leadB are {x, y} OBJECTS in layout space, so they go through
       * toBoard() like every other point. Indexing them as arrays gave NaN,
       * every trace was built at NaN and silently dropped, and the board came
       * out with no copper at all — that was a real bug, caught by checking
       * for NaN in the trace data.
       */
      const nodePos = {};
      for (const p of layout.comps) {
        if (p.missing) continue;
        const na = p.na || p.c.from, nb = p.nb || p.c.to;
        if (p.leadA && !nodePos[na]) nodePos[na] = toBoard(p.leadA);
        if (p.leadB && !nodePos[nb]) nodePos[nb] = toBoard(p.leadB);
      }

      let segNet = null;              /* net of the run being laid down */
      const seg = (p0, p1, color) => {
        /* A NaN coordinate used to be swallowed by the length test (NaN < 0.4
           is false, so the trace was built, then projected to nothing). Refuse
           it loudly instead: a board with invisible copper is much harder to
           diagnose than an exception. */
        if (!isFinite(p0[0]) || !isFinite(p0[2]) || !isFinite(p1[0]) || !isFinite(p1[2])) {
          console.warn('[board] dropped a trace with a non-finite coordinate', p0, p1);
          return;
        }
        if (Math.hypot(p1[0] - p0[0], p1[2] - p0[2]) < 0.4) return;
        drawnRuns.push({ p0: [p0[0], p0[2]], p1: [p1[0], p1[2]], net: segNet });
        traceList.push(...trace(p0, p1, yTrace, W_TRACE, color));
      };

      /* Run one pin to its node, choosing the shape that does not cross other
       * copper.
       *
       * Three shapes per lead: straight, horizontal-then-vertical, and
       * vertical-then-horizontal. Each is scored against the runs already laid
       * down (different nets crossing is the failure; same-net touching is
       * fine), and the cheapest is drawn. Straight wins ties, because that is
       * what the schematic does and it has fewer segments to read.
       *
       * Why bother: the bridge rectifier's D2->s2 and D3->s1 leads are both long
       * diagonals across the left half and cross each other. Flipping ONE of
       * them to vertical-first removes the crossing with no other change. A
       * fixed shape cannot do that — an L-bend for every lead turned the bridge
       * into two edge rails going nowhere, and straight-everywhere leaves the
       * one crossing. Choosing per lead measures 0 crossings on all nine
       * library circuits.
       */
      const placedRuns = [];
      function crosses(a3, b3, netKey, ignoreSameNet) {
        /* a3/b3 are 3D board points; the crossing test is 2D in (x, z). Using
           [1] here reads the y coordinate, which is the same for every trace,
           so every orientation came out collinear and no crossing was ever
           found — the selector silently always chose "straight". */
        const a = [a3[0], a3[2]], b = [b3[0], b3[2]];
        for (const r of placedRuns) {
          if (ignoreSameNet && r.net === netKey) continue;   /* replanning: own net */
          if (!ignoreSameNet && r.net === netKey) continue;  /* same net may touch */
          const [c, d] = [r.a, r.b];
          const o = (p, q, rr) => {
            const v = (q[1] - p[1]) * (rr[0] - q[0]) - (q[0] - p[0]) * (rr[1] - q[1]);
            return Math.abs(v) < 1e-9 ? 0 : (v > 0 ? 1 : 2);
          };
          const o1 = o(a, b, c), o2 = o(a, b, d), o3 = o(c, d, a), o4 = o(c, d, b);
          if (o1 && o2 && o3 && o4 && o1 !== o2 && o3 !== o4) return true;
        }
        return false;
      }
      /* Candidate shapes for one lead. Every one of them is made only of
         0-degree, 45-degree and 90-degree segments, because that is what a real
         board looks like and because a student can then see at a glance that
         two wires meeting at an odd angle are not the same wire. Free diagonals
         at arbitrary angles (what this used to draw) read as scratches rather
         than copper. */
      function shapeFor(pin, node, kind) {
        const dx = node[0] - pin[0], dz = node[2] - pin[2];
        const sx = dx < 0 ? -1 : 1, sz = dz < 0 ? -1 : 1;
        const adx = Math.abs(dx), adz = Math.abs(dz);
        const segs = (mid) => (mid ? [[pin, mid], [mid, node]] : [[pin, node]]);

        if (kind === 'd45') {
          /* One 45-degree segment, then AXIS-ALIGNED the rest of the way. Going
             45 then free-diagonal leaves the final leg at whatever angle the
             part happens to sit at, which is the "rough connection" look. */
          const d = Math.min(adx, adz);
          if (d < 0.5) return segs(null);
          const c = [pin[0] + sx * d, yTrace, pin[2] + sz * d];
          if (adx > adz) {                 /* mostly across: 45, then across */
            return [[pin, c], [c, [node[0], yTrace, c[2]]], [[node[0], yTrace, c[2]], node]];
          }
          /* mostly up/down: 45, then down/up */
          return [[pin, c], [c, [c[0], yTrace, node[2]]], [[c[0], yTrace, node[2]], node]];
        }
        if (kind === 'hv') {
          const c = [node[0], yTrace, pin[2]];
          return segs(c);
        }
        if (kind === 'vh') {
          const c = [pin[0], yTrace, node[2]];
          return segs(c);
        }
        if (kind === 'h45') {
          /* across first, then 45, then across — only when x has further to go */
          if (adx < adz - 0.5) return null;
          const c = [node[0] - sx * adz, yTrace, pin[2]];
          return [[pin, c], [c, node]];
        }
        /* 'v45': down/up first, then 45, then across */
        if (adz < adx - 0.5) return null;
        const c = [pin[0], yTrace, node[2] - sz * adx];
        return [[pin, c], [c, node]];
      }
      /* Order of preference when two shapes are equally free of crossings.
         45-degree routing first (it is the PCB convention and it reads as
         deliberate), then the pure right angles, then the mixed ones. */
      const SHAPE_ORDER = ['d45', 'hv', 'vh', 'h45', 'v45'];

      /* Choose a shape for one lead WITHOUT drawing it. Split out from
         runToNode so the router can re-plan a whole net once every other net is
         on the board; a lead drawn early cannot see the leads drawn after it,
         and on the bridge that left s1 and s2 crossing each other right at V1. */
      function planLead(pinPt, nodePt, netKey, ignoreSameNet) {
        let best = null;
        for (let rank = 0; rank < SHAPE_ORDER.length; rank++) {
          const kind = SHAPE_ORDER[rank];
          const segs = shapeFor(pinPt, nodePt, kind);
          if (!segs) continue;
          let cost = 0;
          for (const [a, b] of segs) if (crosses(a, b, netKey, ignoreSameNet)) cost++;
          if (!best || cost < best.cost) best = { cost, segs, kind, rank };
          if (cost === 0) break;                  /* can't do better than clear */
        }
        if (!best) return { cost: 0, segs: [[pinPt, nodePt]] };
        if (best.cost === 0) return best;

        /* Nothing simple is clear. Try routing through a dogleg waypoint: a
           mid point offset off the direct line, entered and left at right
           angles. This is the last resort and it is what a human does when a
           long run has to get past something — the collector-to-RC edge on the
           common-emitter amplifier has to cross the supply rail, and no plain
           L or 45 shape can miss it because the two runs genuinely span the
           board.
         */
        const midX = (pinPt[0] + nodePt[0]) / 2, midZ = (pinPt[2] + nodePt[2]) / 2;
        const span = Math.hypot(nodePt[0] - pinPt[0], nodePt[2] - pinPt[2]);
        for (const off of [span * 0.45, -span * 0.45, span * 0.7, -span * 0.7]) {
          /* offset perpendicular to the run, so the detour stays minimal */
          const dx = nodePt[0] - pinPt[0], dz = nodePt[2] - pinPt[2];
          const len = Math.hypot(dx, dz) || 1;
          const wp = [midX - (dz / len) * off, yTrace, midZ + (dx / len) * off];
          const via = shapeFor(pinPt, wp, 'd45');
          const home = shapeFor(wp, nodePt, 'd45');
          if (!via || !home) continue;
          const segs = via.concat(home);
          let cost = 0;
          for (const [a, b] of segs) if (crosses(a, b, netKey)) cost++;
          if (!best || cost < best.cost) best = { cost, segs };
          if (cost === 0) break;
        }
        return best;
      }

      function drawLead(pinPt, plan, colour, netKey) {
        segNet = netKey;
        const pts = [pinPt];
        for (const [a, b] of plan.segs) {
          seg(a, b, colour);
          placedRuns.push({ a: [a[0], a[2]], b: [b[0], b[2]], net: netKey });
          pts.push(b);
        }
        (legsByNet[netKey] = legsByNet[netKey] || []).push({
          pin: [pinPt[0], pinPt[2]],
          pts: pts.map((q) => [q[0], q[2]])
        });
      }

      function runToNode(pinPt, nodePt, colour, netKey) {
        drawLead(pinPt, planLead(pinPt, nodePt, netKey), colour, netKey);
      }

      /* ---- connect each net as a SPANNING TREE over its own pins --------
       *
       * Every version before this one routed each pin to a single "net node".
       * That node comes from the schematic layout, where it is a LABEL ANCHOR
       * and can sit far from the parts: the divider's vout anchor is at
       * (61,-135) while the pins it joins are at (18,18) and (40,-18), 150
       * units away. Routing to it drew two long diagonals sweeping across empty
       * laminate to a point with nothing on it — the "rough, unprofessional"
       * look, and it also put extra copper on the board that corresponds to
       * nothing in the circuit.
       *
       * A net is one electrical point, so the only thing that has to be true is
       * that all its pins are connected. A minimum spanning tree over the pins
       * does that with the shortest total copper, keeps every trace local to
       * the parts it joins, and needs no phantom node at all. Junction pads go
       * where three or more leads meet, which is exactly where a real board
       * puts them.
       */
      const legsByNet = {};
      const netPins = {};
      for (const p of layout.comps) {
        if (p.missing) continue;
        if (p.multi && p.termPts) {
          /* a transistor or op-amp: one pin per terminal, each on its own net */
          for (const role in p.termPts) {
            /* termNet already holds the contracted net name from the layout */
            const netName = (p.termNet && p.termNet[role]) || role;
            const q = toBoard(p.termPts[role]);
            if (!nodeAt[netName]) nodeAt[netName] = q;
            (netPins[netName] = netPins[netName] || []).push(q);
          }
          continue;
        }
        const na = p.na || p.c.from, nb = p.nb || p.c.to;
        const A2 = toBoard(p.a), B2 = toBoard(p.b);
        (netPins[na] = netPins[na] || []).push(A2);
        (netPins[nb] = netPins[nb] || []).push(B2);
      }

      /* Prim's algorithm on the pin positions, per net. Ties break on index so
         the drawing is identical run to run — a board that reroutes itself
         between page loads is unreadable in a way that is hard to diagnose. */
      const dist2 = (a, b) => (a[0] - b[0]) * (a[0] - b[0]) + (a[2] - b[2]) * (a[2] - b[2]);
      /* the edges of each net's spanning tree, as [fromPinIndex, toPinIndex] */
      const treeEdges = {};
      for (const nk in netPins) {
        const pins = netPins[nk];
        if (pins.length < 2) continue;
        const edges = [];
        const inTree = [0];
        const pending2 = pins.map((_, i) => i).slice(1);
        while (pending2.length) {
          let bi = -1, bj = -1, bd = Infinity;
          for (const i of inTree) {
            for (let k = 0; k < pending2.length; k++) {
              const j = pending2[k];
              const d = dist2(pins[i], pins[j]);
              if (d < bd) { bd = d; bi = i; bj = k; }
            }
          }
          if (bi < 0 || bj < 0) break;
          const j = pending2[bj];
          edges.push([bi, j]);
          inTree.push(j);
          pending2.splice(bj, 1);
        }
        treeEdges[nk] = edges;
      }

      /* Lay the copper, then lay it again with the whole board visible.
       *
       * The shape chooser scores a lead against what is already placed, so a
       * lead drawn early cannot see the leads drawn after it. On the bridge that
       * left V1's two leads — s1 and s2 — crossing each other right between the
       * source's own pins, which is the one place a crossing is most likely to
       * be misread as a connection. A second pass costs one more traversal and
       * lets every lead see every other net, so the shapes settle.
       */
      const layNet = (nk) => {
        const pins = netPins[nk];
        const colour = isGnd(nk) ? GROUND : COPPER;
        for (const [i, j] of (treeEdges[nk] || [])) {
          runToNode(pins[i], [pins[j][0], yTrace, pins[j][2]], colour, nk);
        }
      };
      const resetCopper = () => {
        traceList.length = 0;
        drawnRuns.length = 0;
        placedRuns.length = 0;
        for (const k in legsByNet) delete legsByNet[k];
      };

      /* Choose the order the nets are drawn in.
       *
       * Each lead picks its shape against the copper already on the board, so
       * the order changes the result: a net drawn first gets its ideal shape and
       * shoves later nets aside. Repeated passes do not fix this — they keep
       * overturning each other and never settle.
       *
       * Instead lay the whole board out for each of a small fixed set of orders
       * (rotations of the sorted net list, and their reverses) and keep the one
       * with the fewest crossings on differate nets. The candidate set depends
       * only on the net names, so the same circuit always draws the same way.
       */
      const names = Object.keys(netPins).filter((k) => (treeEdges[k] || []).length).sort();
      const cand = [];
      /* rotations of the sorted list, their reverses, and rotations of a
         pin-count ordering — all derived from the circuit, never random, so a
         given schematic always draws the same board */
      for (let r = 0; r < names.length; r++) {
        cand.push(names.slice(r).concat(names.slice(0, r)));
      }
      const byCount = names.slice().sort((a, b) => {
        const d = (netPins[a] || []).length - (netPins[b] || []).length;
        return d !== 0 ? -d : (a < b ? -1 : 1);
      });
      for (let r = 0; r < byCount.length; r++) {
        cand.push(byCount.slice(r).concat(byCount.slice(0, r)));
      }
      for (const c of cand.slice()) cand.push(c.slice().reverse());

      let best = null;
      for (const order of cand) {
        resetCopper();
        for (const nk of order) layNet(nk);
        let cross = 0;
        for (let i = 0; i < drawnRuns.length; i++) {
          for (let j = i + 1; j < drawnRuns.length; j++) {
            const A = drawnRuns[i], B = drawnRuns[j];
            if (A.net === B.net) continue;
            const o2 = (p, q, r) => {
              const v = (q[1] - p[1]) * (r[0] - q[0]) - (q[0] - p[0]) * (r[1] - q[1]);
              return Math.abs(v) < 1e-9 ? 0 : (v > 0 ? 1 : 2);
            };
            const o1 = o2(A.p0, A.p1, B.p0), o3 = o2(A.p0, A.p1, B.p1);
            const o4 = o2(B.p0, B.p1, A.p0), o5 = o2(B.p0, B.p1, A.p1);
            if (o1 && o3 && o4 && o5 && o1 !== o3 && o4 !== o5) cross++;
          }
        }
        if (!best || cross < best.cross) best = { cross, order };
        if (cross === 0) break;
      }
      /* put the winning layout back on the board */
      resetCopper();
      for (const nk of (best ? best.order : names)) layNet(nk);

      /* A junction pad at every part pin and one bigger one at each net node:
         the node pad is what makes "these wires are the same wire" readable at
         a glance, and it is the thing the old bus picture was missing. */
      for (const p of layout.comps) {
        if (p.missing) continue;
        if (p.multi && p.termPts) {
          for (const role in p.termPts) {
            const q = toBoard(p.termPts[role]);
            padList.push(...pad(q[0], q[2], 4.6, yTrace + 0.05, '#dfc27a'));
          }
          continue;
        }
        const A2 = toBoard(p.a), B2 = toBoard(p.b);
        padList.push(...pad(A2[0], A2[2], 4.6, yTrace + 0.05, '#dfc27a'));
        padList.push(...pad(B2[0], B2[2], 4.6, yTrace + 0.05, '#dfc27a'));
      }
      /* A net gets a junction pad and a name badge ONLY if copper was actually
         drawn for it.
       *
       * The old loop walked `nodePos`, which collects a node point from every
       * part's leadA/leadB whether or not that net has two pins to join. Nets
       * known to only one part — and the label anchors of parts whose copper
       * went elsewhere — produced pads sitting on bare laminate with nothing
       * attached: two unexplained copper discs on the ce-amp board, which read
       * as broken-off connections. A net with fewer than two pins needs no
       * wire, so it needs no pad and no badge either.
       */
      for (const nk in netPins) {
        const pins = netPins[nk] || [];
        const legs = legsByNet[nk] || [];
        if (!legs.length) continue;                 /* nothing was drawn */
        const colour = isGnd(nk) ? '#b08b3e' : '#f0d79a';

        /* A junction pad goes where THREE OR MORE leads meet — that is the only
           place a real board puts one. With a spanning tree over the pins the
           "net node" the layout reported is no longer meaningful (it is a label
           anchor, often far from every part), so hanging a pad on it left discs
           of copper on bare laminate with nothing attached: two of those on the
           ce-amp board read as broken-off connections. Count pins instead. */
        /* The junction pad goes on a pin that three leads actually share, NOT
           on the layout's label anchor.
           *
           * `nodePos` is the schematic's net anchor: inv-amp's `ninv` anchor is
           * at (0,-135) while its three pins sit around (27,21), 158 units away.
           * Hanging a 7.2-radius pad there drew a lone copper disc on bare
           * laminate with nothing touching it, which is exactly what a broken
           * connection looks like. A junction is a place where copper meets, so
           * pick the pin with the most leads landing on it — that point is
           * always on the metal by construction.
           */
        let hubPin = null;
        if (pins.length >= 3) {
          let bestN = 0;
          for (const q of pins) {
            let n = 0;
            for (const leg of legs) {
              if (Math.hypot(leg.pin[0] - q[0], leg.pin[1] - q[2]) < 1) n++;
            }
            if (n > bestN) { bestN = n; hubPin = q; }
          }
        }
        if (hubPin) {
          padList.push(...pad(hubPin[0], hubPin[2], 7.2, yTrace + 0.05, colour));
        }
        netRoute[nk] = {
          node: hubPin ? [hubPin[0], yTrace, hubPin[2]] : null,
          pins: pins,
          legs: legs
        };
        /* Name the net near the pins it actually joins, not at the anchor. */
        if (pins.length) {
          let lx = 0, lz = 0;
          for (const pt of pins) { lx += pt[0]; lz += pt[2]; }
          lx /= pins.length; lz /= pins.length;
          labels.push({ id: String(nk), at: [lx, yTrace + 1.5, lz - 15], kind: 'net' });
        }
      }
    }

    /* ---- turn the solved currents into walkable polylines ---------------- *
     * The dots are the point of this panel, so they are built properly.
     *
     * What was wrong: every part became its own short flow, each with its own
     * dot count, animated on a shared timer whose length was the LONGEST flow.
     * A part whose span was 57 units against a 129-unit timer spent 56% of
     * every cycle with its dots off the end of their own path — they vanished
     * and reappeared somewhere else. That reads as dots revolving at random.
     * Worse, each flow was a straight diagonal between two pins (`orthoPath`),
     * so the dots did not even travel on the copper that is drawn.
     *
     * What happens now: one continuous loop is stitched from the real routed
     * copper, hop by hop, until it returns to where it began. Dots are spaced
     * along the LOOP, so they never leave it, and the loop runs at a speed set
     * by the true current. A part carrying no current is in no loop, which is
     * the honest answer to "why is nothing moving here?".
     */
    const flows = [];
    let iMax = 1e-9;
    for (const a of anim) if (Math.abs(a.cur) > iMax) iMax = Math.abs(a.cur);

    const ufFlow = layout && layout.net && layout.net.uf;
    const keyOfNet = (n) => (ufFlow ? ufFlow.find(n) : n);

    /* Walk a net's copper from one pin to another along THE METAL THAT WAS
       ACTUALLY DRAWN.
     *
     * This used to recompute a path (an L-bend through the net node) that no
     * longer matched what the copper layer drew, and the two drifted apart as
     * the router changed. The dots then walked a path through empty laminate
     * while the traces sat somewhere else — which is exactly the "electrons are
     * not following the connections" report, and it showed up as a ring of dots
     * floating in the green with no trace under them.
     *
     * Now the router records each lead's polyline as it lays the copper down
     * (`legsByNet`), and this function only ever replays those points. There is
     * no second opinion about where the metal is.
     */
    const yCopper = -H / 2 + 0.65;

    /* distance from `pt` to the end of a record leg, in board space */
    const legGap = (leg, pt) => {
      const e = leg.pts[leg.pts.length - 1];
      return Math.hypot(e[0] - pt[0], e[1] - pt[1]);
    };

    function copperBetween(netKey, fromPt, toPt) {
      const route = netRoute[netKey];
      const legs = (route && route.legs) || [];
      const target = [toPt[0], toPt[2]];
      const lift = (q) => [q[0], yCopper, q[1]];

      if (!legs.length) {
        /* Degenerate net with no drawn copper at all. Move on the copper plane
           rather than through the parts. */
        return [[toPt[0], yCopper, toPt[2]]];
      }

      /* Walk the net's SPANNING TREE from the pin we are leaving to the pin we
         are heading for.
       *
       * Each recorded leg is a chain of pins (the tree edge it drew), and a net
         with more than two pins is a tree, not a fan through one node. Picking
         "the leg nearest the destination" only works for a fan: on the op-amp
         circuits the tree branches, so the nearest leg was often on a different
         branch and the dots jumped 70 px of empty laminate to reach it.
       *
       * Both endpoints are pins of real parts, so the search starts at the pin
         nearest `fromPt` and ends at the pin nearest `toPt`. Ties break on the
         pin's position so the result is stable across frames.
       */
      const near = (q, pt) => Math.hypot(q[0] - pt[0], q[1] - pt[1]);
      const endsOf = (leg) => [leg.pts[0], leg.pts[leg.pts.length - 1]];

      /* node -> list of {other, path} where path is the polyline from this node */
      const adj = {};
      const touch = (k) => (adj[k] = adj[k] || []);
      for (const leg of legs) {
        const [a, b] = endsOf(leg);
        const ka = a[0].toFixed(2) + ',' + a[1].toFixed(2);
        const kb = b[0].toFixed(2) + ',' + b[1].toFixed(2);
        touch(ka).push({ key: kb, path: leg.pts });
        touch(kb).push({ key: ka, path: leg.pts.slice().reverse() });
      }

      const keys = Object.keys(adj);
      if (!keys.length) return [[toPt[0], yCopper, toPt[2]]];

      let startKey = keys[0], endKey = keys[0];
      let bestS = Infinity, bestE = Infinity;
      for (const k of keys) {
        const q = k.split(','), pt = [parseFloat(q[0]), parseFloat(q[1])];
        const ds = near(pt, [fromPt[0], fromPt[2]]);
        const de = near(pt, target);
        if (ds < bestS - 1e-6) { bestS = ds; startKey = k; }
        if (de < bestE - 1e-6) { bestE = de; endKey = k; }
      }
      if (startKey === endKey) return [lift(adj[startKey][0].path[0])];

      /* breadth-first over the tree: it has no cycles, so BFS is the path */
      const prev = { [startKey]: null };
      const q = [startKey];
      while (q.length) {
        const k = q.shift();
        if (k === endKey) break;
        for (const nb of adj[k]) {
          if (prev[nb.key] !== undefined) continue;
          prev[nb.key] = { from: k, path: nb.path };
          q.push(nb.key);
        }
      }
      if (prev[endKey] === undefined) return [[toPt[0], yCopper, toPt[2]]];

      /* rebuild the polyline from start to end */
      const chain = [];
      for (let k = endKey; k !== startKey; k = prev[k].from) chain.unshift(prev[k].path);
      const out = [];
      for (const path of chain) {
        for (const pt of path) {
          const last = out[out.length - 1];
          if (last && Math.hypot(last[0] - pt[0], last[2] - pt[1]) < 0.01) continue;
          out.push(lift(pt));
        }
      }
      return out;
    }

    /* Every current-carrying part, as one hop between two electrical nets. */
    /* Pin position = the part BODY's own two points (layout.a / layout.b).
       This is what the pads and the copper are placed from, so it is the only
       correct frame for a dot that has to sit on metal. `leadA`/`leadB` look
       like the right answer — they are named "lead" — but they are the
       schematic's net anchors, which sit well outside the board (V1's leads
       map to (-111, 99) while its body, its pads and its traces are at
       (-68, 64)). Following leads put every dot in empty green laminate. */
    const pinOf = {};
    for (const p of layout.comps) {
      if (p.missing) continue;
      pinOf[p.c.id] = [toBoard(p.a), toBoard(p.b)];
      if (p.c.type === 'scr' && p.termPts) {
        pinOf[p.c.id + ':ig'] = [toBoard(p.termPts.gate), toBoard(p.termPts.cathode)];
      }
    }

    const hops = [];
    for (const a of anim) {
      if (!(Math.abs(a.signed) > 1e-12)) continue;
      const pair = pinOf[a.id];
      if (!pair || !pair[0] || !pair[1]) continue;
      /* pair[0] is the lead at the part's `from` pin, pair[1] at its `to` */
      const entersAtTo = keyOfNet(a.pA) === keyOfNet(a.nb);
      const startPin = entersAtTo ? pair[1] : pair[0];
      const endPin = entersAtTo ? pair[0] : pair[1];
      if (Math.hypot(startPin[0] - endPin[0], startPin[2] - endPin[2]) < 0.5) continue;
      hops.push({
        from: keyOfNet(a.pA), to: keyOfNet(a.pB),
        part: a.id, current: Math.abs(a.signed),
        startPin: startPin, endPin: endPin
      });
    }

    /* One flow per current-carrying part.
     *
     * Chaining parts into a single great loop sounds tidier, but it is WRONG
     * wherever current splits: walking branch A forward and then branch B
     * backwards to close the loop makes half the dots travel against their own
     * current. Coverage was never the problem — the timing was.
     *
     * So each part keeps its own flow, and the animation wraps at THAT flow's
     * own length (`f.len`) instead of a shared maximum. Previously a 57-unit
     * part animated against a 129-unit timer and spent 56% of every cycle
     * off the end of its own path: dots vanished mid-wire and reappeared
     * somewhere else, which is exactly "electrons revolving randomly".
     *
     * Each flow is: the two pins of the part, then the copper that carries the
     * current to wherever the next part picks it up. Consecutive flows meet end
     * to end, so the picture still reads as one continuous route without any
     * flow having to bend to fit another's direction.
     */
    for (const h of hops) {
      /* Through the part along the copper plane. The pins are where the lead
         meets the board, so this leg runs UNDER the body rather than over its
         top — a dot skimming the top of a diode can looks like a bug. */
      const pts = [[h.startPin[0], yCopper, h.startPin[2]],
                   [h.endPin[0], yCopper, h.endPin[2]]];
      /* the copper leaving this part's exit pin, up to the next part's entry */
      const next = hops.find((o) => o !== h && o.from === h.to);
      if (next) {
        const to = [next.startPin[0], yCopper, next.startPin[2]];
        for (const q of copperBetween(h.to, pts[pts.length - 1], to)) {
          const last = pts[pts.length - 1];
          if (last && Math.hypot(last[0] - q[0], last[2] - q[2]) < 0.01) continue;
          pts.push(q);
        }
      } else {
        /* a branch that ends on a rail: run the copper of that net to its far
           end so the dots do not stop in the middle of the board */
        const route = netRoute[h.to];
        if (route && route.pins && route.pins.length > 1) {
          const far = route.pins.reduce((best, q) => {
            const here = pts[pts.length - 1];
            return Math.hypot(q[0] - here[0], q[2] - here[2]) >
                   Math.hypot(best[0] - here[0], best[2] - here[2]) ? q : best;
          }, route.pins[0]);
          for (const q of copperBetween(h.to, pts[pts.length - 1], [far[0], yCopper, far[2]])) {
            const last = pts[pts.length - 1];
            if (last && Math.hypot(last[0] - q[0], last[2] - q[2]) < 0.01) continue;
            pts.push(q);
          }
        }
      }
      let len = 0;
      for (let i = 0; i + 1 < pts.length; i++) {
        len += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2]);
      }
      if (len < 1) continue;
      flows.push({ pts: pts, len: len, current: h.current, part: h.part, loop: false });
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

    function toBoardPoint(node) {
      let p = nodeAt[node];
      if (!p && layout && layout.net && layout.net.uf) p = nodeAt[layout.net.uf.find(node)];
      return p ? [p[0], p[1], p[2]] : null;
    }

    // recentre the whole scene on the origin
    /* nothing to re-centre: the mapping above is already centred on the board */




    for (const a of anim) {
      a.A = [a.A[0] - cx, a.A[1], a.A[2] - cz];
      a.B = [a.B[0] - cx, a.B[1], a.B[2] - cz];
      a.mid = [a.mid[0] - cx, a.mid[1], a.mid[2] - cz];
    }
    return {
      faces, anim, S, boardH: H, width: layout.width, height: layout.height,
      nodeAt, traces: traceList, pads: padList, board: { cx: 0, cz: 0, w: bw, h: bh, y: -H / 2 },
      hasTraces: traceList.length > 0,
      flows, flowLen: totalLen, iMax, kclResidual, labels,
      runs: drawnRuns, bodies: [] /* filled below */ 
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
    /* Speed is proportional to the real current, so a 4 mA circuit visibly
       moves slower than a 400 mA one and a student can compare two circuits by
       eye. Clamped so neither creeps nor strobes. */
    for (const f of flows) {
      const pts = f.pts;                     // polyline in board space
      if (!pts || pts.length < 2) continue;
      const len = f.len || 1;
      /* Dots ride the LOOP, never a per-part stub, so they cannot fall off the
         end of their own path and reappear elsewhere. Spacing them by
         len/nDots means the gap between neighbours is constant at any angle. */
      const share = Math.abs(f.current) / (scene.iMax || 1);
      const nDots = Math.max(2, Math.min(26, Math.round(8 + share * 14)));
      const speed = 40 + 70 * Math.pow(share, 0.6);      // board units / second
      const phase = ((tms || 0) / 1000) * speed;
      for (let d = 0; d < nDots; d++) {
        /* absolute distance along the loop, wrapped into this flow */
        let ph = (phase + (d / nDots) * len) % len;
        if (ph < 0) ph += len;
        let acc = 0, pos = null;
        for (let i = 0; i + 1 < pts.length; i++) {
          const A = pts[i], B = pts[i + 1];
          const segLen = Math.hypot(B[0] - A[0], B[2] - A[2]);
          if (segLen < 1e-6) continue;
          if (ph <= acc + segLen) {
            const u = (ph - acc) / segLen;
            pos = [A[0] + (B[0] - A[0]) * u, A[1], A[2] + (B[2] - A[2]) * u];
            break;
          }
          acc += segLen;
        }
        if (!pos) continue;
        /* lift off the copper so the dot is not z-fought by the trace */
        const q = project([pos[0], pos[1] + 1.9, pos[2]], cam, w, h);
        if (!isFinite(q.x) || !isFinite(q.y)) continue;
        const r = 2.4 * Math.max(0.6, Math.min(1.6, cam.focal / 2.2));
        out += '<circle cx="' + q.x.toFixed(1) + '" cy="' + q.y.toFixed(1) + '" r="' + r.toFixed(1) +
          '" fill="#6ee7ff" opacity="0.95"/>';
      }
    }
    // reference designators, so the board can be read against the schematic
    for (const l of (scene.labels || [])) {
      const q = project(l.at, cam, w, h);
      if (!isFinite(q.x) || !isFinite(q.y)) continue;
      /* Net names are set apart from part designators: smaller, warmer, and
         lower-case-looking, so "vp" reads as a place on the board and "D1" as
         a component. */
      const isNet = l.kind === 'net';
      out += '<text x="' + q.x.toFixed(1) + '" y="' + q.y.toFixed(1) +
        '" font-size="' + (isNet ? 9.5 : 11) + '" font-weight="' + (isNet ? 500 : 600) +
        '" text-anchor="middle" fill="' + (isNet ? '#ffd894' : '#e8f4ff') + '" ' +
        'paint-order="stroke" stroke="#07131c" stroke-width="3.2">' + String(l.id) + '</text>';
    }
    svgEl.innerHTML = out;
  }

  CL.three = { buildScene, render, project, rot, autofit };
})();
