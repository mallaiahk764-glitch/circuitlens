/* ============================================================================
 * CircuitLens — schematic renderer (SVG)
 * Turns an AI-authored circuit (components + netlist nodes) into a readable,
 * conventional engineering schematic, wire-routed on an orthogonal grid with
 * proper device glyphs and junction dots. Global: window.CL
 * ==========================================================================*/
(function () {
  const CL = (window.CL = window.CL || {});
  const NS = 'http://www.w3.org/2000/svg';

  const PITCH = 30;          // grid unit in user space
  const SYM = 34;            // glyph size

  /* ------------------------------ glyphs --------------------------------- */
  // Each glyph is drawn centred at (0,0) on a horizontal wire, terminals at
  // (-SYM/2,0) and (+SYM/2,0). Vertical placement rotates the whole group.
  const G = {
    resistor(c) {
      const w = 13, h = SYM / 2;
      return `<rect x="${-w}" y="${-h}" width="${2 * w}" height="${2 * h}" rx="2"
        fill="var(--glyph-fill)" stroke="var(--wire)" stroke-width="1.6"/>`;
    },
    capacitor() {
      return `<line x1="-4" y1="-13" x2="-4" y2="13" stroke="var(--wire)" stroke-width="2.4"/>
              <line x1="4" y1="-13" x2="4" y2="13" stroke="var(--wire)" stroke-width="2.4"/>`;
    },
    inductor(c) {
      let d = '';
      for (let i = 0; i < 4; i++) {
        const x = -10 + i * 6.5;
        d += `<path d="M ${x} 0 a 3.2 3.2 0 0 1 6.5 0" fill="none" stroke="var(--wire)" stroke-width="1.7"/>`;
      }
      return d;
    },
    diode(c) {
      const rev = c.type === 'zener';
      const tri = `<path d="M -6 -9 L 6 0 L -6 9 Z" fill="var(--glyph-fill)" stroke="var(--wire)" stroke-width="1.6"/>`;
      const bar = rev
        ? `<path d="M 6 -10 L 6 10 M 6 -10 L 1 -12 M 6 10 L 11 12" fill="none" stroke="var(--wire)" stroke-width="2.2"/>`
        : `<line x1="6" y1="-9" x2="6" y2="9" stroke="var(--wire)" stroke-width="2.2"/>`;
      return tri + bar;
    },
    scr() {
      return `<line x1="-28" y1="0" x2="-8" y2="0" stroke="var(--wire)" stroke-width="1.7"/>
        <path d="M -8 -10 L 7 0 L -8 10 Z" fill="var(--glyph-fill)" stroke="var(--wire)" stroke-width="1.7"/>
        <line x1="7" y1="-11" x2="7" y2="11" stroke="var(--wire)" stroke-width="2.3"/>
        <line x1="7" y1="0" x2="28" y2="0" stroke="var(--wire)" stroke-width="1.7"/>
        <path d="M 22 20 L 8 6" fill="none" stroke="var(--wire)" stroke-width="1.7"/>`;
    },
    led(c) {
      const base = G.diode({ type: 'diode' });
      const arrows = `<g stroke="var(--wire)" stroke-width="1.3" fill="none">
        <path d="M -1 -12 L 5 -19 M 5 -19 l -3 0.6 M 5 -19 l -0.6 3"/>
        <path d="M 5 -10 L 11 -17 M 11 -17 l -3 0.6 M 11 -17 l -0.6 3"/>
      </g>`;
      return base + arrows;
    },
    bjt(c) {
      // drawn in "portrait": collector at the top, emitter at the bottom,
      // base entering from the left — the way textbooks print it
      const npn = (c.polarity || 'npn') === 'npn';
      const body = `<circle cx="4" cy="0" r="15" fill="var(--glyph-fill)" stroke="var(--wire)" stroke-width="1.5"/>`;
      const bar = `<line x1="-1" y1="-10" x2="-1" y2="10" stroke="var(--wire)" stroke-width="2.6"/>`;
      const ce = `<line x1="-1" y1="-5" x2="8" y2="-14" stroke="var(--wire)" stroke-width="1.6"/>
                  <line x1="-1" y1="5" x2="8" y2="14" stroke="var(--wire)" stroke-width="1.6"/>`;
      const arrow = npn
        ? `<path d="M 4 -9 L 8 -14 L 1.5 -12.5 Z" fill="var(--wire)"/>`
        : `<path d="M -1 2 L -1 8 L 4 5 Z" fill="var(--wire)"/>`;
      return body + bar + ce + arrow +
        `<line x1="-1" y1="0" x2="-16" y2="0" stroke="var(--wire)" stroke-width="1.6"/>`;
    },
    opamp(c) {
      const inv = c.inverting !== false;
      return `<path d="M -13 -17 L -13 17 L 15 0 Z" fill="var(--glyph-fill)" stroke="var(--wire)" stroke-width="1.6"/>
        <text x="-9" y="${inv ? -7 : 7}" font-size="9" fill="var(--wire)" text-anchor="middle">${inv ? '&#8722;' : '+'}</text>
        <text x="-9" y="${inv ? 9 : -5}" font-size="9" fill="var(--wire)" text-anchor="middle">${inv ? '+' : '&#8722;'}</text>`;
    },
    vsource(c) {
      const ac = (c.wave && c.wave !== 'dc');
      return `<circle cx="0" cy="0" r="13" fill="var(--glyph-fill)" stroke="var(--wire)" stroke-width="1.6"/>
        ${ac
          ? `<path d="M -6 0 q 3 -6 6 0 q 3 6 6 0" fill="none" stroke="var(--wire)" stroke-width="1.5"/>`
          : `<line x1="-5" y1="-5" x2="-5" y2="5" stroke="var(--wire)" stroke-width="2"/>
             <line x1="5" y1="-5" x2="5" y2="5" stroke="var(--wire)" stroke-width="2"/>
             <line x1="-8" y1="-9" x2="-2" y2="-9" stroke="var(--wire)" stroke-width="1.3"/>
             <line x1="-8" y1="9" x2="-2" y2="9" stroke="var(--wire)" stroke-width="1.3"/>`}
        <text x="0" y="${ac ? 4 : -12}" font-size="8" fill="var(--wire)" text-anchor="middle">${ac ? '' : '+'}</text>`;
    },
    isource(c) {
      /* The arrow points the way conventional current is pushed: from `from`
         to `to`. It used to be a fixed glyph pointing one way no matter how the
         part was placed, so a source drawn right-to-left came out mirrored —
         the app pointed its 10 A arrow at NODE_B while the book draws it
         pointing the other way. */
      return `<circle cx="0" cy="0" r="13" fill="var(--glyph-fill)" stroke="var(--wire)" stroke-width="1.6"/>
        <line x1="0" y1="8" x2="0" y2="-8" stroke="var(--wire)" stroke-width="1.6"/>
        <path d="M 0 8 l -3.6 -5.2 l 7.2 0 Z" fill="var(--wire)"/>`;
    },
    switch(c) {
      return `<circle cx="-7" cy="0" r="2.2" fill="var(--wire)"/>
        <circle cx="7" cy="0" r="2.2" fill="var(--wire)"/>
        <line x1="-7" y1="0" x2="5" y2="-9" stroke="var(--wire)" stroke-width="1.7"/>`;
    },
    bulb(c) {
      return `<circle cx="0" cy="0" r="12" fill="var(--glyph-fill)" stroke="var(--wire)" stroke-width="1.6"/>
        <line x1="-6" y1="-6" x2="6" y2="6" stroke="var(--wire)" stroke-width="1.3"/>
        <line x1="-6" y1="6" x2="6" y2="-6" stroke="var(--wire)" stroke-width="1.3"/>`;
    },
    gnd() {
      return `<line x1="0" y1="0" x2="0" y2="6" stroke="var(--wire)" stroke-width="1.6"/>
        <line x1="-9" y1="6" x2="9" y2="6" stroke="var(--wire)" stroke-width="2"/>
        <line x1="-5" y1="10" x2="5" y2="10" stroke="var(--wire)" stroke-width="1.8"/>
        <line x1="-2" y1="14" x2="2" y2="14" stroke="var(--wire)" stroke-width="1.6"/>`;
    }
  };

  /* --------------------------- layout engine ----------------------------- */
  /* Textbooks draw circuits as two horizontal buses (supply on top, ground on
     the bottom) with parts hanging vertically between them, plus a few
     horizontal parts sitting in the middle row. We reproduce that: parts that
     span supply<->ground or supply<->inner become vertical columns; parts
     between two mid nodes stay horizontal.                                 */

  const O = { colW: 128, rowH: 118, padX: 74, padY: 54, minW: 430, minH: 306 };

  function layout(circuit, opts) {
    const comps = circuit.components || [];
    const CFG = Object.assign({}, O, opts || {});
    if (!comps.length) return { comps: [], width: 420, height: 300, cell: {}, pos: () => ({ x: 0, y: 0 }) };

    const isGnd = (n) => /^(gnd|0|GND|ground)$/i.test(n || '');
    const nodes = [];
    const touch = (n) => { if (n && !nodes.includes(n)) nodes.push(n); };
    const pinsOf = (c) => (c.pins ? Object.values(c.pins) : [c.from, c.to]).filter(Boolean);
    for (const c of comps) pinsOf(c).forEach(touch);

    const degree = {};
    for (const c of comps) for (const n of pinsOf(c)) degree[n] = (degree[n] || 0) + 1;

    // ---- the two buses -------------------------------------------------
    const src = comps.find((c) => c.type === 'vsource') || comps.find((c) => c.type === 'isource');
    let ground = nodes.find(isGnd) || null;
    let supply = null;
    if (src) {
      const a = src.from, b = src.to;
      if (isGnd(b)) supply = a;
      else if (isGnd(a)) supply = b;
      else { supply = (degree[a] || 0) >= (degree[b] || 0) ? a : b; if (!ground) ground = supply === a ? b : a; }
    }
    if (!ground) ground = 'gnd';
    if (!supply) {
      supply = nodes.filter((n) => n !== ground)
        .sort((x, y) => (degree[y] || 0) - (degree[x] || 0))[0] || 'vcc';
    }

    const isRail = (n) => n === supply || n === ground;

    // ---- classify each part --------------------------------------------
    // vertical   : connects a rail to a non-rail, or the two rails
    // horizontal : connects two non-rail nodes
    const verticals = [], horizontals = [];
    for (const c of comps) {
      let from, to;
      if (c.type === 'bjt') {                       // collector over emitter
        const pn = c.pins || {};
        from = pn.c || c.c || 'nc'; to = pn.e || c.e || 'ne';
      } else if (c.type === 'opamp') {              // in- to out
        const pn = c.pins || {};
        from = pn['in-'] || 'nminus'; to = pn.out || 'nout';
      } else {
        const p = pinsOf(c);
        from = p[0]; to = p[1];
      }
      const touchesRail = isRail(from) || isRail(to);
      const bothRails = isRail(from) && isRail(to);
      if (bothRails) verticals.push({ c, from: supply, to: ground });
      else if (touchesRail) {
        // orient so that `from` is the rail end
        if (isRail(to)) verticals.push({ c, from: to, to: from });
        else verticals.push({ c, from, to });
      } else horizontals.push({ c, from, to });
    }

    // ---- column assignment for vertical parts ---------------------------
    // each distinct non-rail node used by a vertical part gets its own column
    const colOf = {};
    let colCount = 0;
    for (const v of verticals) {
      const inner = v.from === supply ? v.to : v.from;
      if (!(inner in colOf)) colOf[inner] = colCount++;
    }
    /* An amplifier's output is an endpoint, not a rung of a ladder: the amp
       sits at the far right and the signal walks in from the left. Give the
       output node its own trailing column. */
    {
      const ampOut = [];
      for (const c of comps) {
        if (c.type !== 'opamp') continue;
        const pn = c.pins || {};
        const o = pn.out || pn.output || c.out;
        const inp = pn['in-'] || pn['in+'];
        if (inp && !(inp in colOf)) colOf[inp] = colCount++;
        if (o) ampOut.push(o);
      }
      for (const o of ampOut) colOf[o] = colCount++;      // output gets the last column
    }
    // remaining horizontal parts still need their nodes seated
    for (const h of horizontals) {
      if (h.c.type === 'opamp') continue;
      if (!(h.from in colOf)) colOf[h.from] = colCount++;
      if (!(h.to in colOf)) colOf[h.to] = colCount++;
    }
    if (colCount === 0) colCount = 1;
    // keep some breathing room: drop the last column if it is the only one used
    const cols = Math.max(colCount, 1);

    const width = Math.max(CFG.minW, CFG.padX * 2 + (cols - 1) * CFG.colW);
    const rows = horizontals.length ? 3 : 2;         // supply / middle / ground
    // stacked columns need one strip per part, or captions collide with the
    // part below them
    const maxStack = Math.max(1, ...Object.values(
      verticals.reduce((acc, v) => {
        const inner = (v.from === supply || v.from === ground) ? v.to : v.from;
        acc[inner] = (acc[inner] || 0) + 1; return acc;
      }, {})));
    const body = (rows - 1) * CFG.rowH + Math.max(0, maxStack - 2) * 34;
    const height = Math.max(CFG.minH, CFG.padY * 2 + body);

    const xOf = (n) => {
      if (n === supply || n === ground) return width / 2;
      const i = colOf[n] === undefined ? 0 : colOf[n];
      const span = Math.max(cols, 1);
      if (span === 1) return width / 2;
      return CFG.padX + i * (width - 2 * CFG.padX) / (span - 1);
    };
    const yTop = CFG.padY, yBot = CFG.padY + (rows - 1) * CFG.rowH, yMid = (yTop + yBot) / 2;

    const pos = (n) => {
      if (n === supply) return { x: xOf(supply), y: yTop };
      if (n === ground) return { x: xOf(ground), y: yBot };
      return { x: xOf(n), y: horizontals.length ? yMid : (yTop + yBot) / 2 };
    };

    // ---- place ----------------------------------------------------------
    const placed = [];
    const used = {};
    // vertical parts: one or more per column, stacked if they share a column
    const byColumn = {};
    for (const v of verticals) {
      const inner = (v.from === supply || v.from === ground) ? v.to : v.from;
      const col = (inner in colOf) ? colOf[inner] : 0;
      // remember which end is the rail so the drawing knows which way current flows
      v.railEnd = (v.from === supply || v.from === ground) ? v.from : v.to;
      v.innerEnd = (v.from === supply || v.from === ground) ? v.to : v.from;
      (byColumn[col] = byColumn[col] || []).push(v);
    }
    for (const col in byColumn) {
      const list = byColumn[col];
      const n = list.length;
      const x = CFG.padX + (+col) * (cols > 1 ? (width - 2 * CFG.padX) / (cols - 1) : 0);
      const xc = cols > 1 ? x : width / 2;
      list.forEach((v, i) => {
        // stack multiple series parts down the same column
        const seg = (yBot - yTop) / (n + 1);
        const y = yTop + seg * (i + 1);
        const railAtTop = v.from === supply || v.from === ground ? v.from : null;
        const topNode = railAtTop || v.from;
        const botNode = railAtTop ? v.to : v.to;
        placed.push({
          c: v.c,
          a: { x: xc, y: yTop },        // leave from the top rail
          b: { x: xc, y: yBot },        // arrive at the bottom rail
          x: xc, y, vertical: true,
          inner: (v.from === supply || v.from === ground) ? v.to : v.from,
          /* the two nets this rung joins, so the board and the label pass can
             address it by net like any other part */
          na: v.from, nb: v.to
        });
      });
    }
    // horizontal parts sit in the middle row, on their own strip so they never
    // overlap the amplifier triangle drawn on the strip below
    const hasAmp = comps.some((c) => c.type === 'opamp');
    horizontals.forEach((h, i) => {
      const x1 = xOf(h.from), x2 = xOf(h.to);
      const y = hasAmp ? yMid - 26 + (i % 2) * 30 : yMid + (i % 2) * 34;
      placed.push({
        c: h.c,
        a: { x: x1, y }, b: { x: x2, y },
        x: (x1 + x2) / 2, y, vertical: false,
        na: h.from, nb: h.to
      });
    });

    // ---- junction dots at the rails where parts meet --------------------
    const joints = [];
    for (const p of placed) {
      if (p.vertical) joints.push({ x: p.x, y: yTop, rail: 'top' }, { x: p.x, y: yBot, rail: 'bot' });
    }
    const rails = { top: [], bot: [] };
    for (const j of joints) if (!rails[j.rail].includes(Math.round(j.x))) rails[j.rail].push(Math.round(j.x));

    return {
      cell: colOf, pos, comps: placed, width, height,
      supply, ground, yTop, yBot, yMid, rails, colOf, cols,
      bottomNode: ground,
      layoutKind: 'ladder',
      /* The 3D board is built from THIS layout, so it needs the same fields the
         netlist layout supplies: an extent to map layout space onto the PCB,
         and a position per net so a net can be named where it is. Both are
         derived from the parts that were just placed. */
      extent: (() => {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const q of placed) {
          for (const pt of [q.a, q.b]) {
            if (!pt) continue;
            x0 = Math.min(x0, pt.x); x1 = Math.max(x1, pt.x);
            y0 = Math.min(y0, pt.y); y1 = Math.max(y1, pt.y);
          }
        }
        if (!isFinite(x0)) return { x0: 0, y0: 0, x1: width, y1: height };
        /* The rails at yTop/yBot are where the wires actually run, and on a
           ladder they sit outside the part bodies. Leaving them out made the
           board a thin ribbon: extent was 282x118 while the layout reserved
           430x306, so the PCB came out 361 wide and 173 tall with the two rails
           pressed against its edges and nothing on the board between them.
           Including both rails and keeping the drawn width gives the board the
           proportions of the drawing it came from. */
        y0 = Math.min(y0, yTop);
        y1 = Math.max(y1, yBot);
        x0 = Math.min(x0, 0);
        x1 = Math.max(x1, width);
        return { x0, y0, x1, y1 };
      })(),
      /* Where each net's name belongs.
       *
       * Averaging the parts' endpoint coordinates does not work on a ladder: a
       * rung is drawn rail to rail, so R1 reports a=(356,54) b=(356,172) even
       * though it is the part ABOVE the vout junction. Averaging those put vout
       * at R2's bottom and put gnd in mid-air between the rails.
       *
       * On a ladder the nets are named by where they sit relative to the rails:
       * the supply net runs along the top rail, the return along the bottom, and
       * a rung's inner node is the junction at that rung's own height, on the
       * side its parts hang from.
       */
      posById: (() => {
        const out = {};
        const midX = (() => {
          const xs = placed.map((q) => q.x);
          return xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : width / 2;
        })();
        /* An inner net is the junction where the parts that share it meet, so
           its height is the mean of those parts' rows. A net carried by a
           single rung sits at that rung's own height. */
        const ys = {};
        for (const q of placed) {
          for (const n of [q.na, q.nb]) {
            if (n == null || n === supply || n === ground) continue;
            (ys[n] = ys[n] || []).push(q.y);
          }
        }
        /* x matters as much as y: the wire carrying an inner net runs down the
           side its parts hang from, so the name belongs on THAT column. Placing
           every inner net at the canvas mid-x left `vout` floating in the middle
           of empty laminate while its junction sat on the right-hand rung. */
        const xsOf = {};
        for (const q of placed) {
          for (const n of [q.na, q.nb]) {
            if (n == null || n === supply || n === ground) continue;
            (xsOf[n] = xsOf[n] || []).push(q.x);
          }
        }
        for (const n in ys) {
          const v = ys[n], u = xsOf[n] || [];
          const x = u.length ? u.reduce((a, b) => a + b, 0) / u.length : midX;
          /* a name on a full-height rung would print across the rail itself, so
             step just clear of it to the left */
          const onRail = placed.some((q) => Math.abs(q.x - x) < 2 && q.vertical);
          out[n] = { x: onRail ? x - 46 : x, y: v.reduce((a, b) => a + b, 0) / v.length };
        }
        /* the rails themselves */
        if (supply) out[supply] = out[supply] || { x: midX, y: yTop };
        if (ground) out[ground] = out[ground] || { x: midX, y: yBot };
        return out;
      })()
    };
  }

  function pinPair(c) {
    const p = c.pins || {};
    if (c.type === 'bjt') return [p.c || 'nc', p.e || 'ne'];
    if (c.type === 'opamp') return [p['in-'] || 'nminus', p.out || 'nout'];
    const keys = Object.keys(p);
    return keys.length >= 2 ? [p[keys[0]], p[keys[1]]] : [c.from, c.to];
  }


  /* ------------------------- bridge rectifier --------------------------- */
  /* A four-diode bridge is a diamond, not a ladder: the AC source sits on the
     horizontal diagonal and the load loops around the outside. Detect that
     topology and draw it the way the textbook does.                        */
  function bridgeParts(circuit) {
    const comps = circuit.components || [];
    const ds = comps.filter((c) => c.type === 'diode' || c.type === 'led');
    const src = comps.find((c) => c.type === 'vsource');
    if (ds.length !== 4 || !src) return null;
    const ac = [src.from, src.to];
    // positive node: two diodes whose cathodes join it
    const toCount = {}, fromCount = {};
    for (const d of ds) {
      toCount[d.to] = (toCount[d.to] || 0) + 1;
      fromCount[d.from] = (fromCount[d.from] || 0) + 1;
    }
    const p = Object.keys(toCount).find((n) => toCount[n] === 2 && !ac.includes(n));
    const m = Object.keys(fromCount).find((n) => fromCount[n] === 2 && !ac.includes(n));
    if (!p || !m || p === m) return null;
    // every diode must run between the AC pair and the DC pair
    for (const d of ds) {
      const nodes = [d.from, d.to];
      const usesAc = nodes.some((n) => ac.includes(n));
      const usesDc = nodes.some((n) => n === p || n === m);
      if (!usesAc || !usesDc) return null;
    }
    return { src, diodes: ds, a1: ac[0], a2: ac[1], p, m };
  }

  function renderBridge(circuit, B, O) {
    const W = 620, H = 470;
    const a1 = { x: 150, y: 236 }, a2 = { x: 452, y: 236 };
    const p = { x: 301, y: 112 }, m = { x: 301, y: 360 };
    const nodeXY = { [B.a1]: a1, [B.a2]: a2, [B.p]: p, [B.m]: m };

    const d = (a, b) => `M ${a.x} ${a.y} L ${b.x} ${b.y}`;
    let wires = '', glyphs = '', labels = '';

    // the diamond edges
    for (const di of B.diodes) {
      const A = nodeXY[di.from], C = nodeXY[di.to];
      if (!A || !C) continue;
      const ang = Math.atan2(C.y - A.y, C.x - A.x) * 180 / Math.PI;
      const mx = (A.x + C.x) / 2, my = (A.y + C.y) / 2;
      const len = Math.hypot(C.x - A.x, C.y - A.y) / 2 - 16;
      const ux = (C.x - A.x) / (2 * len + 32), uy = (C.y - A.y) / (2 * len + 32);
      wires += `<path d="${d({ x: A.x + ux * 15, y: A.y + uy * 15 }, { x: mx - ux * 14, y: my - uy * 14 })}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
      wires += `<path d="${d({ x: mx + ux * 14, y: my + uy * 14 }, { x: C.x - ux * 15, y: C.y - uy * 15 })}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
      glyphs += `<g transform="translate(${mx} ${my}) rotate(${ang.toFixed(1)})"
        data-id="${esc(di.id)}" data-type="${esc(di.type)}">${G[di.type === 'led' ? 'led' : 'diode'](di)}</g>`;
      const off = Math.hypot(mx - 301, my - 236) > 60 ? 14 : -14;
      labels += `<text x="${mx + off}" y="${my + (off > 0 ? 26 : -14)}" font-size="10.5"
        text-anchor="middle" paint-order="stroke" stroke="#0b1119" stroke-width="3.2"
        fill="var(--label-dim)" font-weight="600">${esc(di.id)}</text>`;
    }

    // AC source on the horizontal diagonal, inside the diamond
    const sx = 301, sy = 236;
    wires += `<path d="M ${a1.x} ${a1.y} L ${sx - 15} ${sy}" stroke="var(--wire)" stroke-width="1.9"/>`;
    wires += `<path d="M ${sx + 15} ${sy} L ${a2.x} ${a2.y}" stroke="var(--wire)" stroke-width="1.9"/>`;
    glyphs += `<g transform="translate(${sx} ${sy})" data-id="${esc(B.src.id)}" data-type="vsource">${G.vsource(B.src)}</g>`;

    // load loop: from the positive vertex out to the right, down through the
    // filter parts, and back to the negative vertex
    const lx = 560;
    const loadComps = (circuit.components || []).filter((c) => {
      if (c === B.src || B.diodes.includes(c)) return false;
      if (c.type === 'vsource' && !c.value) return false;      // the 0 V reference
      const n = [c.from, c.to];
      return n.includes(B.p) && (n.includes(B.m) || n.some((x) => /^(gnd|0|ground)$/i.test(x || '')));
    });
    const gndComps = (circuit.components || []).filter((c) =>
      c.type === 'vsource' && !c.value && [c.from, c.to].some((x) => /^(gnd|0|ground)$/i.test(x || '')));

    const top = p.y + 54;
    const step = 68;
    const bottom = m.y - 42;
    let ty = top;
    let prev = { x: p.x, y: p.y };
    // horizontal run out to the load column
    wires += `<path d="M ${p.x} ${p.y} L ${lx} ${p.y}" stroke="var(--wire)" stroke-width="1.9"/>`;
    for (const c of loadComps) {
      const kind = c.type === 'zener' ? 'diode' : (G[c.type] ? c.type : 'resistor');
      wires += `<path d="M ${lx} ${ty - 24} L ${lx} ${ty - 13}" stroke="var(--wire)" stroke-width="1.9"/>`;
      glyphs += `<g transform="translate(${lx} ${ty})" data-id="${esc(c.id)}" data-type="${esc(c.type)}">${G[kind](c)}</g>`;
      const val = valueLabel(c);
      if (val) labels += `<text x="${lx + 24}" y="${ty - 1}" font-size="11" paint-order="stroke"
        stroke="#0b1119" stroke-width="3.4" fill="var(--label)">${esc(val)}</text>`;
      labels += `<text x="${lx + 24}" y="${ty + 11}" font-size="10.5" paint-order="stroke"
        stroke="#0b1119" stroke-width="3.4" fill="var(--label-dim)" font-weight="600">${esc(c.id)}</text>`;
      ty += step;
    }
    // connect the column: top run, inter-part gaps, and the run down to the bottom vertex
    let cy = p.y;
    for (const c of loadComps) {
      const at = top + loadComps.indexOf(c) * step;
      if (at - 26 > cy) wires += `<path d="M ${lx} ${cy} L ${lx} ${at - 24}" stroke="var(--wire)" stroke-width="1.9"/>`;
      cy = at + 24;
    }
    wires += `<path d="M ${lx} ${cy} L ${lx} ${m.y}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
    wires += `<path d="M ${lx} ${m.y} L ${m.x} ${m.y}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;

    // the 0 V reference ties the negative vertex to ground
    if (gndComps.length) {
      const gx = m.x, gy = m.y + 30;
      wires += `<path d="M ${m.x} ${m.y} L ${gx} ${gy - 6}" stroke="var(--wire)" stroke-width="1.9"/>`;
      glyphs += `<g transform="translate(${gx} ${gy + 8})">${G.gnd()}</g>`;
      labels += `<text x="${gx + 16}" y="${gy + 18}" font-size="10" fill="var(--label-dim)">gnd</text>`;
    }

    // vertex dots
    for (const v of [a1, a2, p, m]) wires += `<circle cx="${v.x}" cy="${v.y}" r="2.8" fill="var(--wire)"/>`;
    // source caption
    labels += `<text x="${sx}" y="${sy + 34}" font-size="11" text-anchor="middle" paint-order="stroke"
      stroke="#0b1119" stroke-width="3.4" fill="var(--label)">${esc(valueLabel(B.src) || '')}</text>`;
    labels += `<text x="${sx}" y="${sy + 47}" font-size="10.5" text-anchor="middle" paint-order="stroke"
      stroke="#0b1119" stroke-width="3.4" fill="var(--label-dim)" font-weight="600">${esc(B.src.id)}</text>`;

    /* Name the diamond's nodes. This renderer has its own fixed geometry and
       never reaches the net-mode labelling block, so the bridge used to be drawn
       with no s1 / s2 / vp / vm at all even though those are exactly the names
       the netlist and the board use. */
    if (O.showNodeLabels !== false) {
      for (const nk of Object.keys(nodeXY)) {
        const q = nodeXY[nk];
        if (!q) continue;
        labels += `<text x="${q.x}" y="${q.y - 10}" font-size="10" text-anchor="middle"
          paint-order="stroke" stroke="#0b1119" stroke-width="3.2"
          fill="var(--label-dim)">${esc(String(nk))}</text>`;
        labels += `<circle cx="${q.x}" cy="${q.y}" r="3.2" fill="var(--wire)"/>`;
      }
    }

    const svg = `<svg xmlns="${NS}" viewBox="0 0 ${W} ${H}" width="100%"
      class="cl-schematic" preserveAspectRatio="xMidYMid meet"
      style="--wire:#d7e2ef;--glyph-fill:#0d1622;--label:#cfe0f2;--label-dim:#7d93ad">
      <rect width="${W}" height="${H}" fill="transparent"/>
      ${wires}${glyphs}${labels}
    </svg>`;
    return { svg, layout: { comps: [], width: W, height: H, bridge: true } };
  }

  /* --------------------------- op-amp stage ----------------------------- */
  /* An amplifier is a left-to-right story: input source, series input part,
     summing node, amp, output. The ladder renderer cannot show that, so give
     any circuit whose op-amp closes a feedback loop its own drawing.        */
  function ampStage(circuit) {
    const comps = circuit.components || [];
    const op = comps.find((c) => c.type === 'opamp');
    if (!op) return null;
    const pn = op.pins || {};
    const inv = pn['in-'] || op['in-'];
    const noninv = pn['in+'] || op['in+'];
    const out = pn.out || op.out;
    if (!inv || !out) return null;
    const src = comps.find((c) => c.type === 'vsource');
    if (!src) return null;
    const fb = comps.find((c) => c.type === 'resistor' &&
      ((c.from === inv && c.to === out) || (c.to === inv && c.from === out)));
    const rin = comps.find((c) => c.type === 'resistor' && c !== fb &&
      (((c.from === inv || c.to === inv))));
    if (!fb && !rin) return null;                       // not an amplifier stage
    return { op, inv, noninv, out, src, fb, rin, pn };
  }

  /* A single NPN with collector/base bias resistors is a very common
     * classroom stage. It is a three-terminal topology, not three independent
     * two-terminal edges: the collector and emitter pins must actually meet
     * their named nets, and the base must not be routed through the collector
     * resistor. Detect only the complete, simple common-emitter pattern; more
     * complicated BJT circuits keep the general netlist renderer. */
  function bjtStage(circuit) {
    const comps = (circuit && circuit.components) || [];
    const qs = comps.filter((c) => c.type === 'bjt');
    const srcs = comps.filter((c) => c.type === 'vsource');
    if (qs.length !== 1 || srcs.length !== 1 || comps.length !== 4) return null;
    const q = qs[0], src = srcs[0], pn = q.pins || {};
    const pick = (keys) => { for (const k of keys) if (pn[k] != null) return pn[k]; return null; };
    const collector = pick(['c', 'collector', 'drain']);
    const base = pick(['b', 'base', 'gate']);
    const emitter = pick(['e', 'emitter', 'source']);
    const isGnd = (n) => /^(gnd|0|ground|earth|vss)$/i.test(String(n || ''));
    if (collector == null || base == null || emitter == null ||
        (q.polarity && String(q.polarity).toLowerCase() !== 'npn') || !isGnd(emitter)) return null;
    const ground = isGnd(src.from) ? src.from : isGnd(src.to) ? src.to : null;
    if (ground == null) return null;
    const supply = src.from === ground ? src.to : src.from;
    if (supply == null || collector === base || collector === supply || base === supply) return null;
    const joins = (r, n) => r.type === 'resistor' &&
      ((r.from === supply && r.to === n) || (r.to === supply && r.from === n));
    const rc = comps.filter((c) => joins(c, collector));
    const rb = comps.filter((c) => joins(c, base));
    if (rc.length !== 1 || rb.length !== 1 || rc[0] === rb[0]) return null;
    if (comps.some((c) => c !== q && c !== src && c !== rc[0] && c !== rb[0])) return null;
    return { q, src, rc: rc[0], rb: rb[0], collector, base, emitter, supply, ground };
  }

  function renderBjtStage(T, O) {
    const W = 620, H = 430;
    const xSrc = 112, xBase = 297, xRB = 318, xQ = 420, xRC = 420;
    const yTop = 76, ySrc = 220, yBase = 258, yRC = 141, yQ = 258, yGnd = 350;
    const baseLeft = xRB - 21, baseRight = xRB + 21;
    const cPin = { x: xQ + 8, y: yQ - 14 };
    const bPin = { x: xQ - 16, y: yQ };
    const ePin = { x: xQ + 8, y: yQ + 14 };
    const path = (pts) => {
      const d = pts.map((p, i) => (i ? 'L ' : 'M ') + p.x + ' ' + p.y).join(' ');
      return `<path d="${d}" stroke="var(--wire)" stroke-width="1.9" fill="none" stroke-linejoin="round"/>`;
    };
    const dot = (x, y) => `<circle cx="${x}" cy="${y}" r="3" fill="var(--wire)"/>`;
    const halo = 'paint-order="stroke" stroke="#0b1119" stroke-width="3.4" stroke-linejoin="round"';
    let wires = '', glyphs = '', labels = '';

    // Shared supply and return rails. RB and RC each connect to the same vcc;
    // Q1's collector and emitter land on their actual transistor pins.
    wires += path([{ x: xSrc, y: yTop }, { x: xRC, y: yTop }]);
    wires += path([{ x: xSrc, y: yTop }, { x: xSrc, y: ySrc - 21 }]);
    wires += path([{ x: xSrc, y: ySrc + 21 }, { x: xSrc, y: yGnd }]);
    wires += path([{ x: xSrc, y: yGnd }, { x: xQ, y: yGnd }]);
    wires += path([{ x: xBase, y: yTop }, { x: xBase, y: yBase }]);
    wires += path([{ x: baseRight, y: yBase }, bPin]);
    wires += path([{ x: xRC, y: yTop }, { x: xRC, y: yRC - 21 }]);
    wires += path([{ x: xRC, y: yRC + 21 }, { x: xRC, y: cPin.y }, cPin]);
    wires += path([ePin, { x: ePin.x, y: yGnd }, { x: xQ, y: yGnd }]);

    // The supply source, bias resistors, and NPN transistor.
    glyphs += `<g transform="translate(${xSrc} ${ySrc}) rotate(90)" data-id="${esc(T.src.id)}" data-type="vsource">${G.vsource(T.src)}</g>`;
    glyphs += `<g transform="translate(${xRB} ${yBase})" data-id="${esc(T.rb.id)}" data-type="resistor">${G.resistor(T.rb)}</g>`;
    glyphs += `<g transform="translate(${xRC} ${yRC}) rotate(90)" data-id="${esc(T.rc.id)}" data-type="resistor">${G.resistor(T.rc)}</g>`;
    glyphs += `<g transform="translate(${xQ} ${yQ})" data-id="${esc(T.q.id)}" data-type="bjt">${G.bjt(T.q)}</g>`;

    // Explicit junction dots make the shared supply and emitter return legible.
    wires += dot(xSrc, yTop) + dot(xBase, yTop) + dot(xRC, yTop) + dot(xQ, yGnd);
    wires += path([{ x: xQ, y: yGnd }, { x: xQ, y: yGnd + 10 }]);
    glyphs += `<g transform="translate(${xQ} ${yGnd + 10})">${G.gnd()}</g>`;

    if (O.showValues !== false) {
      const put = (x, y, text, anchor = 'middle', fill = 'var(--label)') => {
        if (!text) return;
        labels += `<text x="${x}" y="${y}" font-size="11" text-anchor="${anchor}" ${halo} fill="${fill}">${esc(text)}</text>`;
      };
      put(xSrc + 23, ySrc - 4, valueLabel(T.src), 'start');
      put(xSrc + 23, ySrc + 9, T.src.id, 'start', 'var(--label-dim)');
      put(xRB, yBase - 24, valueLabel(T.rb));
      put(xRB, yBase - 11, T.rb.id, 'middle', 'var(--label-dim)');
      put(xRC + 24, yRC - 3, valueLabel(T.rc), 'start');
      put(xRC + 24, yRC + 10, T.rc.id, 'start', 'var(--label-dim)');
      put(xQ + 35, yQ - 6, valueLabel(T.q), 'start');
      put(xQ + 35, yQ + 8, T.q.id, 'start', 'var(--label-dim)');
    }
    if (O.showNodeLabels !== false) {
      const putNode = (x, y, text, anchor = 'middle') => {
        labels += `<text x="${x}" y="${y}" font-size="10" text-anchor="${anchor}" ${halo} fill="var(--label-dim)">${esc(String(text))}</text>`;
      };
      putNode(xSrc, yTop - 10, T.supply);
      putNode((baseRight + bPin.x) / 2, yBase - 10, T.base);
      putNode(xQ + 21, yRC + 72, T.collector, 'start');
      putNode(xQ + 14, yGnd + 25, T.ground, 'start');
    }

    const svg = `<svg xmlns="${NS}" viewBox="0 0 ${W} ${H}" width="100%"
      class="cl-schematic" preserveAspectRatio="xMidYMid meet"
      style="--wire:#d7e2ef;--glyph-fill:#0d1622;--label:#cfe0f2;--label-dim:#7d93ad">
      <rect width="${W}" height="${H}" fill="transparent"/>
      ${wires}${glyphs}${labels}
    </svg>`;
    return { svg, layout: { comps: [], width: W, height: H, bjt: true } };
  }

  function renderAmp(circuit, A, O) {
    const W = 640, H = 430;
    const gnd = /^(gnd|0|ground)$/i.test(A.src.to) ? A.src.to : A.src.from;
    const vin = gnd === A.src.to ? A.src.from : A.src.to;

    const srcP = { x: 108, y: 210 };
    const sumP = { x: 330, y: 168 };            // the inverting summing node
    const opP = { x: 452, y: 196 };             // centre of the triangle
    const outP = { x: 560, y: 196 };
    const gndP = { x: 108, y: 352 };

    let wires = '', glyphs = '', labels = '';

    // source, bottom rail and the riser to the summing node
    glyphs += `<g transform="translate(${srcP.x} ${srcP.y})" data-id="${esc(A.src.id)}" data-type="vsource">${G.vsource(A.src)}</g>`;
    wires += `<path d="M ${srcP.x} ${srcP.y - 13} L ${srcP.x} ${sumP.y}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
    wires += `<path d="M ${srcP.x} ${sumP.y} L ${sumP.x} ${sumP.y}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
    wires += `<path d="M ${srcP.x} ${srcP.y + 13} L ${srcP.x} ${gndP.y}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;

    // Rin between the riser and the summing node (drawn on the run itself)
    if (A.rin) {
      const cx = (srcP.x + sumP.x) / 2;
      glyphs += `<g transform="translate(${cx} ${sumP.y}) rotate(90)" data-id="${esc(A.rin.id)}" data-type="resistor">${G.resistor(A.rin)}</g>`;
      const val = valueLabel(A.rin);
      if (val) labels += `<text x="${cx}" y="${sumP.y - 26}" font-size="11" text-anchor="middle" paint-order="stroke" stroke="#0b1119" stroke-width="3.4" fill="var(--label)">${esc(val)}</text>`;
      labels += `<text x="${cx}" y="${sumP.y - 14}" font-size="10.5" text-anchor="middle" paint-order="stroke" stroke="#0b1119" stroke-width="3.4" fill="var(--label-dim)" font-weight="600">${esc(A.rin.id)}</text>`;
    }

    // the amp triangle: inverting input on the left face, output at the tip
    glyphs += `<g transform="translate(${opP.x} ${opP.y})" data-id="${esc(A.op.id)}" data-type="opamp">${G.opamp(A.op)}</g>`;
    wires += `<path d="M ${sumP.x} ${sumP.y} L ${opP.x - 15} ${sumP.y} L ${opP.x - 13} ${opP.y - 7}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
    wires += `<path d="M ${opP.x + 15} ${opP.y} L ${outP.x} ${opP.y}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
    wires += `<circle cx="${outP.x}" cy="${opP.y}" r="3" fill="var(--wire)"/>`;

    // feedback resistor over the top, from the output back to the summing node
    if (A.fb) {
      const fy = 96;
      wires += `<path d="M ${sumP.x} ${sumP.y} L ${sumP.x} ${fy + 14}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
      wires += `<path d="M ${sumP.x} ${fy} L ${outP.x} ${fy} L ${outP.x} ${opP.y}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
      glyphs += `<g transform="translate(${(sumP.x + outP.x) / 2} ${fy}) rotate(90)" data-id="${esc(A.fb.id)}" data-type="resistor">${G.resistor(A.fb)}</g>`;
      const val = valueLabel(A.fb);
      if (val) labels += `<text x="${(sumP.x + outP.x) / 2}" y="${fy - 26}" font-size="11" text-anchor="middle" paint-order="stroke" stroke="#0b1119" stroke-width="3.4" fill="var(--label)">${esc(val)}</text>`;
      labels += `<text x="${(sumP.x + outP.x) / 2}" y="${fy - 14}" font-size="10.5" text-anchor="middle" paint-order="stroke" stroke="#0b1119" stroke-width="3.4" fill="var(--label-dim)" font-weight="600">${esc(A.fb.id)}</text>`;
      // node dot where the feedback meets the input
      wires += `<circle cx="${sumP.x}" cy="${sumP.y}" r="3" fill="var(--wire)"/>`;
    }

    // the non-inverting input goes to ground
    if (A.noninv) {
      const nx = opP.x - 34;
      wires += `<path d="M ${opP.x - 13} ${opP.y + 7} L ${nx} ${opP.y + 16} L ${nx} ${gndP.y} L ${srcP.x} ${gndP.y}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
    }
    // one ground symbol under the source
    glyphs += `<g transform="translate(${srcP.x} ${gndP.y + 8})">${G.gnd()}</g>`;
    labels += `<text x="${srcP.x + 16}" y="${gndP.y + 18}" font-size="10" fill="var(--label-dim)">${esc(gnd)}</text>`;

    // node names
    labels += `<text x="${sumP.x - 8}" y="${sumP.y + 22}" font-size="10" text-anchor="end" fill="var(--label-dim)">${esc(A.inv)}</text>`;
    labels += `<text x="${outP.x}" y="${outP.y - 12}" font-size="10" text-anchor="middle" fill="var(--label-dim)">${esc(A.out)}</text>`;
    labels += `<text x="${opP.x - 6}" y="${opP.y - 30}" font-size="10.5" text-anchor="middle" paint-order="stroke" stroke="#0b1119" stroke-width="3.2" fill="var(--label-dim)" font-weight="600">${esc(A.op.id)}</text>`;
    /* Name the input and summing nodes. This renderer draws its own fixed
       geometry and never reaches the net-mode labelling block, so inv-amp came
       out with no `vin` on it while the netlist and the board both called that
       net vin. */
    if (O.showNodeLabels !== false) {
      const tag = (q, txt, right) => `<text x="${q.x + (right ? 16 : 0)}" y="${q.y - 12}"
        font-size="10" text-anchor="${right ? 'start' : 'middle'}" paint-order="stroke"
        stroke="#0b1119" stroke-width="3.2" fill="var(--label-dim)">${esc(String(txt))}</text>`;
      labels += tag({ x: srcP.x, y: srcP.y + 26 }, vin, false);
    }

    // source caption
    labels += `<text x="${srcP.x}" y="${srcP.y + 34}" font-size="11" text-anchor="middle" paint-order="stroke" stroke="#0b1119" stroke-width="3.4" fill="var(--label)">${esc(valueLabel(A.src) || '')}</text>`;

    const svg = `<svg xmlns="${NS}" viewBox="0 0 ${W} ${H}" width="100%"
      class="cl-schematic" preserveAspectRatio="xMidYMid meet"
      style="--wire:#d7e2ef;--glyph-fill:#0d1622;--label:#cfe0f2;--label-dim:#7d93ad">
      <rect width="${W}" height="${H}" fill="transparent"/>
      ${wires}${glyphs}${labels}
    </svg>`;
    return { svg, layout: { comps: [], width: W, height: H, amp: true } };
  }

  /* One layout for the whole app. The 3D board must be the SAME board the
     schematic drew — if the two used different engines they silently disagreed
     about where the parts are, which is how a correct netlist ended up on an
     invented ladder. */
  function chooseLayout(circuit, opts) {
    let L = null;
    try { L = CL.netlist && CL.netlist.layoutNet(circuit, opts); } catch (e) { L = null; }
    if (!L || L.empty || !L.comps || !L.comps.length) L = layout(circuit, opts);
    return L;
  }

  /* Does this circuit need a MESH picture, or will a ladder do?
   *
   * A union-find cycle test is too eager: the voltage divider is
   * V1: vin-gnd, R1: vin-vout, R2: vout-gnd, and R2 closes a ring — but that
   * ring is just the circuit, and the ladder draws it perfectly as two rungs
   * between the supply bus and the return. What the ladder CANNOT draw is a
   * ring with parts on both sides of it, like the bridge's four diodes around
   * the diamond, because every part has to be a rung.
   */
  function isMesh(circuit) {
    const COMPS = (circuit && circuit.components) || [];
    const gndRe = /^(gnd|0|ground|earth|vss)$/i;
    let supply = null;
    for (const c of COMPS) {
      if (!/^(vsource|isource|vdc|v)$/i.test(c.type || '')) continue;
      for (const n of [c.from, c.to]) {
        if (n != null && !gndRe.test(n)) { supply = n; break; }
      }
      if (supply) break;
    }
    const per = {};
    const add = (n) => { if (n != null) per[n] = (per[n] || 0) + 1; };
    for (const c of COMPS) {
      if (c.type === 'bjt' || c.type === 'opamp' || c.type === 'scr') {
        const pn = c.pins || {};
        for (const k of Object.keys(pn)) add(pn[k]);
        continue;
      }
      add(c.from); add(c.to);
    }
    for (const n of Object.keys(per)) {
      if (gndRe.test(n)) continue;
      if (supply && n === supply) continue;
      if (per[n] >= 3) return true;
    }
    return false;
  }

  /* The layout the 2D sketch is drawn from.
   *
   * Two engines exist and they are good at different things. The ladder engine
   * puts a supply bus on top, a return at the bottom and one rung per part — the
   * textbook picture, and unambiguous for a series/parallel circuit. The netlist
   * engine reasons about nodes and channels; it is the only one that can draw a
   * MESH like the bridge's diamond.
   *
   * A circuit with a transistor or an op-amp keeps the netlist drawing whichever
   * shape it is, because the ladder renderer has no sound way to draw a THIRD
   * terminal: a transistor's base is not on a rail, so it cannot be a rung, and
   * wiring it to its net's middle-row position landed the lead exactly on the
   * ground rail — a picture saying the base is shorted to ground. A wrong
   * picture is worse than a plain one.
   */
  function sketchLayout(circuit, opts) {
    const hasMulti = ((circuit && circuit.components) || [])
      .some((c) => c.type === 'bjt' || c.type === 'opamp' || c.type === 'scr');
    if (hasMulti || isMesh(circuit)) return chooseLayout(circuit, opts);
    let L = null;
    try { L = layout(circuit, opts); } catch (e) { L = null; }
    if (L && L.comps && L.comps.length) return L;
    return chooseLayout(circuit, opts);
  }

  /* ------------------------------ render --------------------------------- */
  function render(circuit, opts) {
    const O = Object.assign({ showValues: true, showNodeLabels: true }, opts || {});
    const B = bridgeParts(circuit);
    if (B) return renderBridge(circuit, B, O);
    const T = bjtStage(circuit);
    if (T) return renderBjtStage(T, O);
    const A = ampStage(circuit);
    if (A) return renderAmp(circuit, A, O);
    /* Prefer the netlist engine: it keeps each part on its own two nodes, so
       topology is never bent into a ladder. Fall back only if it cannot place. */
    const L = sketchLayout(circuit, O);
    const netMode = L && L.layoutKind === 'net';
    const { comps, width, height, pos } = L;

    let wires = '', glyphs = '', labels = '', nodesSvg = '';
    const placedLabels = [];

    const { yTop, yBot, supply, ground, rails } = L || {};

    /* Draw the two supply buses as continuous lines. */
    if (!netMode && rails && rails.top && rails.top.length) {
      const xs = rails.top.slice().sort((a, b) => a - b);
      const x1 = Math.min(...xs), x2 = Math.max(...xs);
      wires += `<path d="M ${x1} ${yTop} L ${x2} ${yTop}" stroke="var(--wire)" stroke-width="2.1" fill="none"/>`;
      wires += `<text x="${x1}" y="${yTop - 10}" font-size="10" fill="var(--label-dim)">${esc(supply || '')}</text>`;
    }
    if (!netMode && rails && rails.bot && rails.bot.length) {
      const xs = rails.bot.slice().sort((a, b) => a - b);
      const x1 = Math.min(...xs), x2 = Math.max(...xs);
      wires += `<path d="M ${x1} ${yBot} L ${x2} ${yBot}" stroke="var(--wire)" stroke-width="2.1" fill="none"/>`;
    }
    // junction dots where a part meets a bus
    for (const r of ['top', 'bot']) {
      if (netMode || !rails || !rails[r]) continue;
      for (const x of rails[r]) {
        const y = r === 'top' ? yTop : yBot;
        wires += `<circle cx="${x}" cy="${y}" r="2.8" fill="var(--wire)"/>`;
      }
    }

    /* Orthogonal wire between two points: one bend, never diagonal. */
    function route(from, to) {
      const pts = [from, { x: from.x, y: to.y }, to];
      const out = [];
      for (const p of pts) {
        const last = out[out.length - 1];
        if (!last || Math.abs(last.x - p.x) > 0.01 || Math.abs(last.y - p.y) > 0.01) out.push(p);
      }
      let d = '';
      for (let i = 0; i < out.length; i++) d += (i ? 'L' : 'M') + out[i].x.toFixed(1) + ' ' + out[i].y.toFixed(1) + ' ';
      return d;
    }

    for (const p of comps) {
      const { a, b, x, y, vertical, c } = p;
      // multi-terminal devices carry their own orientation
      const ownOrient = (c.type === 'bjt') ? 'bjtdown' : (c.type === 'opamp') ? 'opright' : (c.type === 'scr') ? 'scr' : null;
      /* the glyph must lie along the wire it sits on: a part joining two
         diagonally-placed nodes is drawn as a diagonal, with its leads running
         to the real nodes, instead of being flattened to horizontal and landing
         on top of whatever else happens to share its midpoint. */
      let rot = ownOrient ? 0 : (vertical ? 90 : 0);
      let angDeg = 0, trueLen = 0;
      if (netMode && !ownOrient) {
        rot = vertical ? 90 : 0;          /* the part sits on its own dog-leg */
        angDeg = rot;
      }
      const half = SYM / 2 + 4;
      const dx = vertical ? 0 : (b.x >= a.x ? 1 : -1);
      const dy = vertical ? (b.y >= a.y ? 1 : -1) : 0;
      let flip = 1;
      if (c.type === 'bjt') {
        const bn0 = c.pins ? (c.pins.b || c.pins.base) : null;
        const qb = bn0 ? pos(bn0) : null;
        if (qb && qb.x > x + 1) flip = -1;   // base on the right: mirror the glyph
      }
      /* the real nodes this part sits between, before any lane offset */
      const nodeA_ = p.leadA || a;
      const nodeB_ = p.leadB || b;
      const t1 = { x: x - dx * half, y: y - dy * half };
      const t2 = { x: x + dx * half, y: y + dy * half };
      /* endpoints of the glyph along its true axis */
      const ux = netMode && !ownOrient ? Math.cos(angDeg * Math.PI / 180) : (vertical ? 0 : dx);
      const uy = netMode && !ownOrient ? Math.sin(angDeg * Math.PI / 180) : (vertical ? dy : 0);
      const g1 = { x: x - ux * half, y: y - uy * half };
      const g2 = { x: x + ux * half, y: y + uy * half };

      if (ownOrient === 'bjtdown') {
        /* a/b are the body's drawing axis, not the electrical pins. Route each
           BJT terminal from its real named node to the symbol's actual pin, or
           the collector and emitter wires stop beside the transistor and the
           drawing silently describes an open circuit. */
        const cp = { x: x + flip * 8, y: y - 14 };
        const ep = { x: x + flip * 8, y: y + 14 };
        wires += `<path d="${route(cp, nodeA_)}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
        wires += `<path d="${route(ep, nodeB_)}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
        const bn = c.pins ? (c.pins.b || c.pins.base || c.pins.gate) : null;
        if (bn) {
          const q = pos(bn);
          wires += `<path d="${route({ x: x - flip * 16, y: y }, q)}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
        }
      } else if (ownOrient === 'opright') {
        wires += `<path d="${route(a, { x: x - 15, y: y })}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
        wires += `<path d="M ${x + 15} ${y} L ${b.x} ${b.y}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
        const pn = c.pins || {};
        const plus = pos(pn['in+'] || pn.plus);
        if (plus) {
          wires += `<path d="${route(plus, { x: x - 15, y: y + 7 })}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
        }
      } else if (ownOrient === 'scr') {
        const roles = ['anode', 'cathode', 'gate'];
        for (const role of roles) {
          const pad = p.termPts && p.termPts[role];
          const netName = p.termNet && p.termNet[role];
          const node = netName != null ? pos(netName) : null;
          if (pad && node) {
            wires += `<path d="${route(pad, node)}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
          }
        }
      } else {
        if (netMode) {
          /* the part lies on its dog-leg; these two runs join that dog-leg to
             the nodes it belongs to, so every part keeps its own two nodes */
          const line = (q, r) => `<path d="M ${q.x.toFixed(1)} ${q.y.toFixed(1)} L ${r.x.toFixed(1)} ${r.y.toFixed(1)}" stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
          const arm = (node, end) => {
            if (Math.abs(node.x - end.x) < 0.6 || Math.abs(node.y - end.y) < 0.6) return line(node, end);
            /* one bend, always in the same pattern so the drawing stays tidy */
            return `<path d="M ${node.x.toFixed(1)} ${node.y.toFixed(1)} L ${end.x.toFixed(1)} ${node.y.toFixed(1)} L ${end.x.toFixed(1)} ${end.y.toFixed(1)}"
              stroke="var(--wire)" stroke-width="1.9" fill="none"/>`;
          };
          wires += arm(nodeA_, g1) + arm(nodeB_, g2);
        } else {
          wires += `<path d="${route(nodeA_, t1)}" stroke="var(--wire)" stroke-width="1.9" fill="none" stroke-linejoin="round"/>`;
          wires += `<path d="${route(t2, nodeB_)}" stroke="var(--wire)" stroke-width="1.9" fill="none" stroke-linejoin="round"/>`;
        }
      }

      const kind = c.type === 'zener' ? 'diode' : (G[c.type] ? c.type : 'resistor');
      let mirror = (c.type === 'bjt' && flip < 0) ? ' scale(-1 1)' : '';
      /* A diode glyph points down the page (anode at the top). Reflect it when
         the part's anode actually sits at the bottom, so every diode is drawn
         the way its own terminals say it should be. */
      if (['diode', 'zener', 'led'].includes(c.type) && vertical) {
        const anodeNode = c.from, cathodeNode = c.to;
        const anodeAtBottom = (anodeNode === L.bottomNode || anodeNode === (L.ground));
        if (anodeAtBottom) mirror = ' scale(1 -1)';
      }
      /* a current source must point along its own from -> to, so flip it when
         the part runs the other way along the page */
      let srcFlip = '';
      if (c.type === 'isource' || c.type === 'vsource') {
        const ux2 = Math.cos(rot * Math.PI / 180), uy2 = Math.sin(rot * Math.PI / 180);
        const toEnd = { x: x + ux2, y: y + uy2 };
        const aimAt = nodeB_;
        const dot = (aimAt.x - x) * ux2 + (aimAt.y - y) * uy2;
        if (dot < 0) srcFlip = ' rotate(180)';
      }
      glyphs += `<g transform="translate(${x} ${y}) rotate(${rot})${srcFlip}${mirror}"
        data-id="${esc(c.id)}" data-type="${esc(c.type)}">${G[kind](c)}</g>`;

      const val = valueLabel(c);
      /* vertical parts carry their caption at mid-height, on the side that has
         a free rail span; horizontal parts sit above the symbol */
      let lx = vertical ? x + 21 : x;
      let ly = vertical ? y - 13 : y - 22;
      if (c.type === 'bjt') { lx = x + flip * 34; ly = y + 4; }      // opposite the base wire
      if (c.type === 'opamp') { lx = x + 4; ly = y - 24; }
      placedLabels.push({ x: lx, y: ly, val, id: c.id, vertical: c.type === 'bjt',
        anchor: c.type === 'bjt' ? (flip < 0 ? 'end' : 'start') : 'middle' });
    }

    /* Keep labels from colliding: nudge overlaps apart, then emit. A column
       that carries several parts in series gets one label block per part. */
    placedLabels.sort((a, b) => a.y - b.y || a.x - b.x);
    for (let i = 0; i < placedLabels.length; i++) {
      const a = placedLabels[i];
      for (let k = 0; k < i; k++) {
        const b = placedLabels[k];
        /* two labels need pushing apart if their blocks overlap; keep pushing
           until clear instead of moving one step and hoping */
        let guard = 0;
        while (Math.abs(a.x - b.x) < 64 && Math.abs(a.y - b.y) < 27 && guard++ < 6) {
          a.y = b.y + 27;
        }
      }
    }
    const halo = 'paint-order="stroke" stroke="#0b1119" stroke-width="3.4" stroke-linejoin="round"';
    for (const a of placedLabels) {
      const anch = a.anchor || (a.vertical ? 'start' : 'middle');
      if (a.val) {
        labels += `<text x="${a.x}" y="${a.y}" font-size="11" text-anchor="${anch}" ${halo}
          fill="var(--label)">${esc(a.val)}</text>`;
      }
      labels += `<text x="${a.x}" y="${a.y + 12.5}" font-size="10.5" text-anchor="${anch}" ${halo}
        fill="var(--label-dim)" font-weight="600">${esc(a.id)}</text>`;
    }

    // one ground symbol on the bottom bus
    {
      let gx, gy;
      if (netMode && L.ground && L.posById && L.posById[L.net.uf.find(L.ground)]) {
        const gp = L.posById[L.net.uf.find(L.ground)];
        gx = gp.x; gy = gp.y + 14;
      } else {
        gx = (rails && rails.bot && rails.bot.length) ? (Math.min(...rails.bot) + Math.max(...rails.bot)) / 2 : width / 2;
        gy = (yBot !== undefined ? yBot : height - 40);
      }
      nodesSvg += `<path d="M ${gx} ${gy} L ${gx} ${gy + 10}" stroke="var(--wire)" stroke-width="1.9"/>`;
      nodesSvg += `<g transform="translate(${gx} ${gy + 10})">${G.gnd()}</g>`;
      if (O.showNodeLabels) {
        nodesSvg += `<text x="${gx + 14}" y="${gy + 20}" font-size="10" fill="var(--label-dim)">${esc(ground || 'gnd')}</text>`;
      }
    }
    // node labels: in net mode every real node gets its name at its own point
    if (O.showNodeLabels && netMode) {
      /* Label EVERY net the circuit actually uses, not just the ones the
         layout happened to give a position to.
       *
       * `posById` is built from the channel edges, so a net whose parts all
       * sit inside one column never got an entry: the bridge drew no s1, s2, vp
       * or vm at all, inv-amp drew no vin, and led drew no na. The drawing then
       * named a different set of nodes from the netlist it came from, which is
       * exactly the "node names do not match" complaint.
       *
       * For a net with no layout position, use the midpoint of the terminals
       * that sit on it — that is always on the copper by construction.
       */
      const gid = L.net && L.net.uf ? L.net.uf.find(L.ground) : null;
      const pinAt = {};
      for (const p of L.comps) {
        if (p.multi && p.termPts && p.termNet) {
          for (const r in p.termPts) {
            const n = L.net && L.net.uf ? L.net.uf.find(p.termNet[r]) : p.termNet[r];
            (pinAt[n] = pinAt[n] || []).push(p.termPts[r]);
          }
          continue;
        }
        const na = p.na != null ? p.na : p.c.from;
        const nb = p.nb != null ? p.nb : p.c.to;
        if (na != null && p.a) (pinAt[na] = pinAt[na] || []).push(p.a);
        if (nb != null && p.b) (pinAt[nb] = pinAt[nb] || []).push(p.b);
      }
      const seen = {};
      const all = Object.assign({}, L.posById || {});
      for (const n of Object.keys(pinAt)) if (!all[n]) all[n] = null;
      for (const id of Object.keys(all)) {
        if (id === gid) continue;                 /* the ground symbol names it */
        if (id === String(gid)) continue;
        let q = all[id];
        if (!q) {
          const pts = pinAt[id] || [];
          if (!pts.length) continue;
          let sx = 0, sy = 0;
          for (const t of pts) { sx += t.x; sy += t.y; }
          q = { x: sx / pts.length, y: sy / pts.length };
        }
        if (seen[id]) continue;
        seen[id] = 1;
        /* Show the node name EXACTLY as the circuit prints it. Stripping a
           leading "n_" turned NODE_A into lowercase "node_a" and made the
           drawing look like a different circuit from the page. */
        nodesSvg += `<text x="${q.x}" y="${q.y - 8}" font-size="10" text-anchor="middle"
          paint-order="stroke" stroke="#0b1119" stroke-width="3.2"
          fill="var(--label-dim)">${esc(String(id))}</text>`;
        nodesSvg += `<circle cx="${q.x}" cy="${q.y}" r="3.2" fill="var(--wire)"/>`;
      }
    }
    // node labels for the middle-row nodes
    if (O.showNodeLabels && !netMode) {
      const done = new Set();
      /* Also name nets that appear only on HORIZONTAL parts or on sources. The
         loop below visits vertical parts only, so a net used solely by a
         horizontal part (led's `na`, the divider's `vin`) was never labelled at
         all, even though the board and the netlist both name it. */
      /* Name EVERY net the circuit uses, wherever it appears.
       *
       * There used to be two loops here, and a hardcoded skip list between them
       * (`s\d+|n\d*|vm|vp|nx|ny|mid|na`) that was written to hide auto-generated
       * names because they were noisy where they landed. The effect was that a
       * real net called `na` was never drawn at all, while the netlist and the
       * board both called it na — the drawing and the circuit disagreed, which
       * is the complaint this whole pass is about.
       *
       * Naming every net is correct even when a name is terse. What was actually
       * wrong was WHERE they landed: on top of a glyph. So the label is offset
       * away from the part instead of being suppressed.
       */
      const placeLabel = (n, p, q) => {
        if (done.has(n)) return;
        done.add(n);
        const above = q.y < (yTop + yBot) / 2;
        /* A ladder part carries its value and reference to its RIGHT, at
           (x+24, y-1) and (x+24, y+11). Naming a net at the same terminal
           therefore printed the name through the value. Net names go to the
           LEFT of the terminal, clear of that block. */
        const tx = q.x;
        const ty = above ? q.y - 12 : q.y + 18;
        nodesSvg += `<text x="${tx}" y="${ty}" font-size="10" text-anchor="middle"
          paint-order="stroke" stroke="#0b1119" stroke-width="3.2"
          fill="var(--label-dim)">${esc(String(n))}</text>`;
      };
      for (const p of comps) {
        /* The inner node of a rung is named at that net's own position — the
           junction where its parts meet — not at the part that happens to be
           visited first. Labelling it at p.x/p.y put `vout` on R1's body, on
           top of the "1kΩ" value, and because placeLabel claims a name the
           first time it sees it, that wrong spot was also the one that stuck. */
        if (p.vertical && p.inner && p.inner !== supply && p.inner !== ground) {
          const at = L && L.posById ? L.posById[p.inner] : null;
          placeLabel(p.inner, p, at || { x: p.x, y: p.y });
        }
        /* Name a net ON THE WIRE that carries it, not at the part.
         *
         * A ladder part is drawn with its value and reference to its right at
         * (x+24, y-1) and (x+24, y+11), and its own body is 26px either side of
         * its centre. Labelling at a terminal therefore put the net name inside
         * the glyph or through the value — R1 read "vout1kΩ". A net name belongs
         * where the net is: above its wire, at the layout's own position for
         * that net, which `posById` reports for the ladder engine too. */
        for (const n of [p.na, p.nb]) {
          if (!n || n === supply || n === ground) continue;
          if (done.has(n)) continue;
          const at = L && L.posById ? L.posById[n] : null;
          const q = at || (p.vertical ? { x: p.x, y: p.y } : { x: p.x, y: p.y });
          placeLabel(n, p, q);
        }
      }
    }

    const svg = `<svg xmlns="${NS}" viewBox="0 0 ${width} ${height}" width="100%"
      class="cl-schematic" preserveAspectRatio="xMidYMid meet"
      style="--wire:#d7e2ef;--glyph-fill:#0d1622;--label:#cfe0f2;--label-dim:#7d93ad">
      <rect width="${width}" height="${height}" fill="transparent"/>
      ${wires}${nodesSvg}${glyphs}${labels}
    </svg>`;
    return { svg, layout: L };
  }

  function prettyNode(n) {
    if (/^(n\d+|out|in)$/i.test(n)) return n;
    return n;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (m) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  const PREFIX = { R: '\u03A9', C: 'F', L: 'H', V: 'V', I: 'A', D: '', '': '' };
  function valueLabel(c) {
    const t = c.type;
    if (t === 'resistor' || t === 'pot' || t === 'bulb') return fmtEng(c.value, '\u03A9');
    if (t === 'capacitor') return fmtEng(c.value, 'F');
    if (t === 'inductor') return fmtEng(c.value, 'H');
    if (t === 'vsource') {
      if (c.wave && c.wave !== 'dc') {
        return `${String(c.wave).toUpperCase()} ${fmtEng(c.amp, 'V')}${c.freq ? ' / ' + fmtEng(c.freq, 'Hz') : ''}`;
      }
      return fmtEng(c.value, 'V');
    }
    if (t === 'isource') return fmtEng(c.value !== undefined ? c.value : c.amp, 'A');
    if (t === 'zener') return 'Vz ' + fmtEng(c.vbr !== undefined ? c.vbr : c.vz, 'V');
    if (t === 'scr') return 'IGT ' + fmtEng(c.igt !== undefined ? c.igt : 0.005, 'A');
    if (t === 'led') return c.color || 'LED';
    if (t === 'bjt') {
      const b = c.beta !== undefined ? c.beta : c.hfe;
      return (c.polarity || 'npn').toUpperCase() + (b ? ' \u03B2=' + b : '');
    }
    if (t === 'opamp') return c.gain ? 'A=' + fmtEng(c.gain, '') : 'op-amp';
    return '';
  }

  function fmtEng(v, unit) {
    const n = typeof v === 'number' ? v : parseFloat(v);
    if (!isFinite(n)) return '';
    const a = Math.abs(n);
    const table = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, '\u00B5'], [1e-9, 'n'], [1e-12, 'p']];
    for (const [f, p] of table) {
      if (a >= f * 0.999) {
        const x = n / f;
        return trim(x) + p + unit;
      }
    }
    return trim(n) + unit;
  }
  function trim(x) {
    if (Math.abs(x) >= 100) return x.toFixed(0);
    if (Math.abs(x) >= 10) return x.toFixed(1).replace(/\.0$/, '');
    return x.toFixed(2).replace(/\.?0+$/, '');
  }

  CL.schematic = { render, layout, chooseLayout, sketchLayout, valueLabel, fmtEng, esc };
})();
