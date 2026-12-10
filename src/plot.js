/* ============================================================================
 * CircuitLens — plot engine
 * Multi-curve XY plots for device characteristics (diode I-V, transistor
 * output family, load lines, Bode plots). Global: window.CL
 * ==========================================================================*/
(function () {
  const CL = (window.CL = window.CL || {});
  const NS = 'http://www.w3.org/2000/svg';

  const CFG = {
    width: 560, height: 340, pad: { l: 58, r: 16, t: 18, b: 44 },
    colors: ['#4cc9f0', '#f72585', '#ffd166', '#06d6a0', '#b388ff', '#ff9f1c', '#8ecae6', '#e07a5f']
  };

  function niceNum(range, round) {
    const exp = Math.floor(Math.log10(Math.max(range, 1e-12)));
    const f = range / Math.pow(10, exp);
    let nf;
    if (round) nf = f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10;
    else nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
    return nf * Math.pow(10, exp);
  }
  function ticks(min, max, count) {
    if (!isFinite(min) || !isFinite(max)) return [];
    if (min === max) { min -= 1; max += 1; }
    const range = niceNum(max - min, false);
    const step = niceNum(range / Math.max(count - 1, 1), true);
    const out = [];
    const start = Math.ceil(min / step) * step;
    for (let v = start; v <= max + step * 0.5; v += step) {
      out.push(Math.abs(v) < step * 1e-6 ? 0 : v);
      if (out.length > 40) break;
    }
    return out;
  }
  function fmt(v) {
    const a = Math.abs(v);
    if (a === 0) return '0';
    if (a >= 1e5 || (a < 1e-3 && a > 0)) return v.toExponential(1).replace('e', 'e');
    if (a >= 100) return v.toFixed(0);
    if (a >= 10) return v.toFixed(1).replace(/\.0$/, '');
    if (a >= 1) return v.toFixed(2).replace(/\.?0+$/, '');
    return v.toFixed(3).replace(/\.?0+$/, '');
  }

  /* series: [{x:[], y:[], label, color, dash}] */
  function plot(series, opts) {
    const O = Object.assign({
      xLabel: '', yLabel: '', title: '', logX: false, logY: false,
      width: CFG.width, height: CFG.height, showGrid: true, annotate: []
    }, opts || {});
    const W = O.width, H = O.height;
    const { l, r, t, b } = CFG.pad;
    const iw = W - l - r, ih = H - t - b;

    let xs = [], ys = [];
    for (const s of series) {
      for (const v of s.x) if (isFinite(v)) xs.push(O.logX ? Math.log10(Math.max(v, 1e-12)) : v);
      for (const v of s.y) if (isFinite(v)) ys.push(O.logY ? Math.log10(Math.max(v, 1e-12)) : v);
    }
    if (!xs.length) return `<svg xmlns="${NS}" viewBox="0 0 ${W} ${H}"><text x="20" y="40" fill="#888">no data</text></svg>`;

    let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    if (x1 === x0) { x1 += 1; x0 -= 1; }
    if (y1 === y0) { y1 += 1; y0 -= 1; }
    // include zero for linear axes when the data sits near it
    if (!O.logY && y0 > 0 && y0 < (y1 - y0) * 0.6) y0 = 0;
    if (!O.logX && x0 > 0 && x0 < (x1 - x0) * 0.6) x0 = 0;
    const py = (y1 - y0) * 0.06, px = (x1 - x0) * 0.02;
    y0 -= py; y1 += py; x0 -= px; x1 += px;

    const X = (v) => l + ((O.logX ? Math.log10(Math.max(v, 1e-12)) : v) - x0) / (x1 - x0) * iw;
    const Y = (v) => t + ih - ((O.logY ? Math.log10(Math.max(v, 1e-12)) : v) - y0) / (y1 - y0) * ih;

    let g = '';
    // grid + ticks
    const xt = O.logX ? logTicks(x0, x1) : ticks(x0, x1, 6);
    const yt = O.logY ? logTicks(y0, y1) : ticks(y0, y1, 5);
    for (const v of xt) {
      const x = X(O.logX ? Math.pow(10, v) : v);
      if (x < l - 1 || x > l + iw + 1) continue;
      if (O.showGrid) g += `<line x1="${x}" y1="${t}" x2="${x}" y2="${t + ih}" stroke="rgba(255,255,255,.07)"/>`;
      g += `<line x1="${x}" y1="${t + ih}" x2="${x}" y2="${t + ih + 4}" stroke="#5b6d80"/>`;
      const lab = O.logX ? fmt(Math.pow(10, v)) : fmt(v);
      g += `<text x="${x}" y="${t + ih + 17}" font-size="10.5" fill="#8ba3ba" text-anchor="middle">${lab}</text>`;
    }
    for (const v of yt) {
      const y = Y(O.logY ? Math.pow(10, v) : v);
      if (y < t - 1 || y > t + ih + 1) continue;
      if (O.showGrid) g += `<line x1="${l}" y1="${y}" x2="${l + iw}" y2="${y}" stroke="rgba(255,255,255,.07)"/>`;
      g += `<line x1="${l - 4}" y1="${y}" x2="${l}" y2="${y}" stroke="#5b6d80"/>`;
      const lab = O.logY ? fmt(Math.pow(10, v)) : fmt(v);
      g += `<text x="${l - 8}" y="${y + 3.5}" font-size="10.5" fill="#8ba3ba" text-anchor="end">${lab}</text>`;
    }
    // axes
    g += `<line x1="${l}" y1="${t + ih}" x2="${l + iw}" y2="${t + ih}" stroke="#7d93ad" stroke-width="1.2"/>`;
    g += `<line x1="${l}" y1="${t}" x2="${l}" y2="${t + ih}" stroke="#7d93ad" stroke-width="1.2"/>`;
    if (O.xLabel) g += `<text x="${l + iw / 2}" y="${H - 6}" font-size="11.5" fill="#a9c0d6" text-anchor="middle">${esc(O.xLabel)}</text>`;
    if (O.yLabel) g += `<text x="12" y="${t + ih / 2}" font-size="11.5" fill="#a9c0d6" text-anchor="middle" transform="rotate(-90 12 ${t + ih / 2})">${esc(O.yLabel)}</text>`;
    if (O.title) g += `<text x="${l}" y="${t - 5}" font-size="12" fill="#cfe0f2" font-weight="600">${esc(O.title)}</text>`;

    // curves
    let ci = 0;
    for (const s of series) {
      const col = s.color || CFG.colors[ci % CFG.colors.length];
      ci++;
      let d = '';
      for (let i = 0; i < s.x.length; i++) {
        const xv = s.x[i], yv = s.y[i];
        if (!isFinite(xv) || !isFinite(yv)) { continue; }
        const px2 = X(xv), py2 = Y(yv);
        d += (d === '' ? 'M' : 'L') + px2.toFixed(1) + ' ' + py2.toFixed(1) + ' ';
      }
      if (d) {
        g += `<path d="${d}" fill="none" stroke="${col}" stroke-width="${s.width || 2}"
          ${s.dash ? `stroke-dasharray="${s.dash}"` : ''} stroke-linejoin="round"/>`;
      }
      // point markers for short series
      if (s.x.length <= 24) {
        for (let i = 0; i < s.x.length; i++) {
          if (!isFinite(s.x[i]) || !isFinite(s.y[i])) continue;
          g += `<circle cx="${X(s.x[i]).toFixed(1)}" cy="${Y(s.y[i]).toFixed(1)}" r="2.1" fill="${col}"/>`;
        }
      }
    }
    // annotations: markers with a dot + label, clamped inside the plot area
    for (const a of O.annotate || []) {
      const cx0 = O.logX ? Math.log10(Math.max(a.x, 1e-12)) : a.x;
      const cy0 = O.logY ? Math.log10(Math.max(a.y, 1e-12)) : a.y;
      let x = X(O.logX ? Math.pow(10, cx0) : a.x), y = Y(O.logY ? Math.pow(10, cy0) : a.y);
      x = Math.max(l + 4, Math.min(l + iw - 4, x));
      y = Math.max(t + 4, Math.min(t + ih - 4, y));
      const offScale = a.clamped || !isFinite(X(a.x));
      if (!isFinite(x) || !isFinite(y)) continue;
      g += `<circle cx="${x}" cy="${y}" r="4" fill="none" stroke="${a.color || '#ffd166'}" stroke-width="1.8"/>`;
      if (a.label) {
        const flip = x > l + iw - 190;
        const tx = flip ? x - 26 : x + 26;
        const anchor = flip ? 'end' : 'start';
        g += `<line x1="${x}" y1="${y}" x2="${tx}" y2="${y - 20}" stroke="${a.color || '#ffd166'}" stroke-width="1"/>`;
        g += `<text x="${tx + (flip ? -3 : 3)}" y="${y - 18}" font-size="10.5" text-anchor="${anchor}"
          fill="${a.color || '#ffd166'}">${esc(a.label)}</text>`;
      }
    }
    return `<svg xmlns="${NS}" viewBox="0 0 ${W} ${H}" width="100%" class="cl-plot" preserveAspectRatio="xMidYMid meet">${g}</svg>`;
  }

  function logTicks(a, b) {
    const out = [];
    for (let e = Math.floor(a); e <= Math.ceil(b); e++) out.push(e);
    return out;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (m) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  CL.plot = { plot, ticks, fmt };
})();
