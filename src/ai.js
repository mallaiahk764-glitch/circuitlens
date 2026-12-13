/* Client-side AI layer.
 *
 * The site ships as a single HTML file with no server, so the browser talks to
 * the model directly using the student's own key (never sent anywhere else).
 *
 *   provider(key):  AIza...      -> gemini
 *                   sk-ant-...   -> anthropic
 *                   gsk_...      -> groq (text/chat only; no photo input)
 *                   otherwise    -> openai
 *
 * Exposes: CL.ai.read(imageDataUrl, hint)  -> {ok, circuit, title, topic, explanation, provider}
 *          CL.ai.explain(ctx)             -> {ok, explanation, provider}
 */
(function (root) {
  var CL = root.CL = root.CL || {};

  var SCHEMA_HINT = [
    'You convert a photo of a textbook circuit diagram into a strict JSON netlist.',
    'Return ONLY JSON, no prose, no markdown fences, matching exactly this shape:',
    '{',
    '  "title": "short name of the circuit, e.g. Half-wave rectifier",',
    '  "topic": "the textbook topic this figure illustrates",',
    '  "components": [',
    '    { "id": "R1", "type": "resistor", "from": "n1", "to": "n2", "value": 1000 }',
    '  ],',
    '  "notes": "one sentence on what the circuit does",',
    '  "explanation": {',
    '    "working": ["3-6 ordered sentences explaining how it works, in simple student language"],',
    '    "keyPoints": ["3-5 short bullet facts worth remembering"],',
    '    "equations": ["2-4 key formulas as plain text, e.g. Vout = Vin * R2/(R1+R2)"]',
    '  }',
    '}',
    '',
    'COMPONENT TYPES (use exactly one of these strings):',
    '  resistor   {from,to,value}                      ohms',
    '  capacitor  {from,to,value}                      farads',
    '  inductor   {from,to,value}                      henries',
    '  diode      {from,to}',
    '  led        {from,to,color}',
    '  zener      {from,to,vbr}                        vbr = breakdown volts',
    '  bjt        {pins:{c,b,e}, polarity:"npn"|"pnp", beta}',
    '  scr        {pins:{anode,cathode,gate}, igt, il, ih, von, ron, rg}   SCR / thyristor',
    '  opamp      {pins:{"in+","in-","out"}, vcc, vee, gain}',
    '  vsource    {from,to,value,wave:"dc"|"sine"|"square",amp,freq}',
    '  isource    {from,to,value}',
    '  switch     {from,to}',
    '  bulb       {from,to,value}',
    '  pot        {from,to,value}',
    '',
    'RULES',
    '- Node names: PRESERVE the names printed on the diagram exactly, including capitals and underscores (NODE_A stays NODE_A, not node_a). Use "gnd" for the earthed/negative rail. Only invent a plain name when the page has none.',
    '- For every source, state which terminal is + : {"from": "<plus terminal>", "to": "<minus terminal>"}. A voltage source obeys v(from) - v(to) = value, so `from` is the plate/arrow side.',
    '- Give magnitudes as a number plus a unit field when the page prints one, e.g. {"value": 10, "unit": "mA"}. Never drop the unit from a current.',
    '- Read the values printed on the diagram where visible. Convert suffixes to plain numbers: 4k7 -> 4700, 10uF -> 0.00001, 0.5mH -> 0.0005, 2.2meg -> 2200000.',
    '- If a value is unreadable, choose the standard value that makes the circuit work as drawn.',
    '- Every two-terminal component must connect to two valid nodes. A thyristor/SCR is three-terminal: use type "scr" with pins {"anode":"...","cathode":"...","gate":"..."}; preserve all three nets.',
    '- Never invent a component that is not in the image.',
    '- Always include a vsource (or isource) that powers the circuit.',
    '- A battery, a cell, or a plain voltage like "5 V" / "12V" is wave:"dc". Use wave:"sine" ONLY when the symbol is an AC source: a circle with a sine wave inside, or a "~" / "VAC" / "50 Hz" marking. Never invent an AC waveform for a DC supply.',
    '- If the image is not a circuit diagram at all, return {"error":"not a circuit"}.'
  ].join('\n');

  var TEXT_HINT = [
    'You build a strict JSON netlist for the circuit a student describes.',
    'Return ONLY JSON with the same shape and component types as a photo conversion:',
    '{ "title": "...", "topic": "...", "components": [ ... ],',
    '  "notes": "...", "explanation": {"working":["..."],"keyPoints":["..."],"equations":["..."]} }',
    '',
    'Use conventional textbook values that make the circuit work.',
    'Always include a vsource powering it. Use "gnd" for the negative rail.',
    'For a thyristor or silicon-controlled rectifier, use type "scr" with pins {"anode":"...","cathode":"...","gate":"..."}; do not replace it with a diode. Optional trigger/latching/holding currents are igt, il, ih in amperes.',
    'If the description is not a circuit, return {"error":"not a circuit"}.'
  ].join('\n');

  var EXPLAIN_HINT = [
    'You are a patient electronics tutor. Explain the circuit below to a first-year student.',
    'Return ONLY JSON:',
    '{"working":["4-7 ordered sentences"],"keyPoints":["3-6 bullets"],"equations":["2-4 formulas"],"analogy":"one everyday analogy","tip":"one exam or practical tip"}',
    'Ground the numbers in the solver output when it is given. No markdown fences.'
  ].join('\n');

  /* ------------------------------- utils -------------------------------- */
  /* Keys get pasted with invisible junk all the time (zero-width spaces, non-breaking
     spaces from a web page, smart quotes, a stray trailing dot). Strip it before use. */
  function cleanKey(key) {
    if (!key) return '';
    var k = String(key).replace(/[\u200B-\u200D\u2060\uFEFF\u00A0\u2028\u2029\u2018\u2019\u201C\u201D]/g, '');
    for (var i = 0; i < 6; i++) {
      var before = k;
      k = k.replace(/^\s+|\s+$/g, '');
      k = k.replace(/^['"`<>()[\],;.]+|['"`<>()[\],;.]+$/g, '');
      if (k === before) break;
    }
    return k;
  }

  /* A private sentinel selects the authenticated same-origin server proxy. It
     is a route marker only, never a provider credential and never sent outside
     the app. Student-supplied keys continue to go directly to their provider. */
  var SHARED_ROUTE = '__circuitlens_shared_gemini__';

  /* Never refuse a user key on its prefix. Route known formats to their
     provider and let the provider itself reject a bad key with its own message. */
  function providerOf(key) {
    if (key === SHARED_ROUTE) return 'gemini';
    var k = cleanKey(key);
    if (!k) return '';
    if (/^sk-ant-/i.test(k)) return 'anthropic';
    if (/^gsk_/i.test(k)) return 'groq';
    if (/^AIza[0-9A-Za-z_\-]{20,}$/.test(k)) return 'gemini';
    if (/^AQ\.[0-9A-Za-z_\-\.]{20,}$/.test(k)) return 'gemini';
    if (/^sk-(proj-|svcacct-|admin-)?[0-9A-Za-z_\-]{16,}$/.test(k)) return 'openai';
    /* Anything else: treat as a Google key, which is the flow the UI asks for. */
    return 'gemini';
  }

  function providerName(p) {
    return { gemini: 'Google Gemini', openai: 'OpenAI', anthropic: 'Claude', groq: 'Groq' }[p] || p || 'AI';
  }

  /* ---------------------------- which key? ------------------------------
   * A site's shared key is never embedded in the public HTML. When the owner
   * explicitly enables the backend, the marker below routes requests through
   * /api/ai, which verifies a Firebase ID token and enforces a Firestore quota.
   * A student's own saved/pasted key still takes precedence and stays in the
   * browser-to-provider path.
   */
  function sharedEnabled() { return root.CL_SHARED_AI_ENABLED === true; }

  function defaultKey() {
    return sharedEnabled() ? SHARED_ROUTE : '';
  }

  function useKey(key) {
    if (key === SHARED_ROUTE) return SHARED_ROUTE;
    /* Keep any pasted key as the selected key. If its provider cannot handle a
       particular task (e.g. Groq vision), report that; never silently spend
       the site's shared quota instead. */
    return cleanKey(key);
  }

  /* The single funnel used by every online call. The shared route marker is
     deliberately not a secret and cannot be used as a provider credential. */
  function resolveKey(key) {
    var mine = useKey(key);
    if (mine && mine !== SHARED_ROUTE) return mine;
    if (mine === SHARED_ROUTE) return SHARED_ROUTE;
    return defaultKey();
  }

  function hasDefault() { return sharedEnabled(); }
  function isSharedKey(key) { return key === SHARED_ROUTE; }

  /* Pull a JSON object out of a model reply.
   *
   * Models do three things that broke the old version (which simply took the
   * first '{' and the last '}' and JSON.parse'd it):
   *   - stop mid-object when the output budget runs out;
   *   - emit two objects (a "thinking" one and the real answer);
   *   - wrap the answer in prose that also contains braces.
   * Each of those produced null and surfaced as "the model did not return a
   * circuit", which told the student nothing they could act on. */
  function balancedEnd(t, start) {
    /* Index just past the object that starts at `start`, respecting strings
       and escapes; returns -1 when the object never closes. */
    var depth = 0, inStr = false, esc = false;
    for (var i = start; i < t.length; i++) {
      var ch = t[i];
      if (inStr) {
        if (esc) { esc = false; }
        else if (ch === '\\') { esc = true; }
        else if (ch === '"') { inStr = false; }
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) return i + 1;
      }
    }
    return -1;
  }

  /* Close an object that was cut off mid-write.
   *
   * The first version of this stripped a trailing "key": with a regex, which
   * happily ate the whole `"components": [ … ]` section from the middle of the
   * document and left a bare component object behind — it would have turned a
   * truncated netlist into a DIFFERENT circuit silently. So: measure where the
   * cut is relative to the open brackets, and only remove a dangling property
   * that is currently open, never closed content. */
  function repairTruncated(slice) {
    var t = String(slice);
    var stack = [], inStr = false, esc = false, lastComma = -1;
    for (var i = 0; i < t.length; i++) {
      var ch = t[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{' || ch === '[') stack.push(ch);
      else if (ch === '}' || ch === ']') stack.pop();
      else if (ch === ',' && stack.length) lastComma = i;
    }
    var out = t;
    /* A cut inside a string is only harmless if that string is a VALUE we can
       close ("notes": "one sentence…"). If it is a key, the fragment has no
       value at all and JSON cannot contain it, so the property is dropped. */
    var tailSrc = t.slice(lastComma + 1);
    var quotesInTail = tailSrc.split('"').length - 1;
    var cutInString = inStr;
    var cutInKey = cutInString && (quotesInTail % 2 === 1);
    if (cutInString && !cutInKey) out += '"';
    if ((cutInKey || !cutInString) && lastComma >= 0) {
      /* an unterminated key/value pair (or a bare partial token) is dropped;
         everything before the last comma is complete and is kept */
      var dangling = tailSrc.replace(/[\s,]+$/, '');
      var completeProp = /^\s*"[^"]*"\s*:\s*("[^"]*"|[-\d.eE+]+|true|false|null|\{.*\}|\[.*\])\s*,?\s*$/.test(dangling);
      if (cutInKey || !completeProp) out = out.slice(0, lastComma);
    }
    out = out.replace(/[\s,]+$/, '');
    for (var k = stack.length - 1; k >= 0; k--) {
      out += stack[k] === '{' ? '}' : ']';
    }
    out = out.replace(/,\s*([}\]])/g, '$1');
    return out;
  }

  function tryParse(slice) {
    try { return JSON.parse(slice); } catch (e) {}
    try { return JSON.parse(slice.replace(/,\s*([}\]])/g, '$1')); } catch (e2) {}
    try { return JSON.parse(repairTruncated(slice)); } catch (e3) {}
    return null;
  }

  function looksUseful(o) {
    return !!(o && typeof o === 'object' &&
      (Array.isArray(o.components) && o.components.length) || (o && o.error));
  }

  function extractJson(text) {
    if (!text) return null;
    var t = String(text).trim();
    var fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fence) t = fence[1].trim();

    /* Try every '{' in order; keep the first object that actually carries a
       netlist. If none does, keep the largest object we managed to parse —
       that is far more informative than returning null. */
    var fallback = null, fallbackLen = 0;
    for (var i = 0; i < t.length; i++) {
      if (t[i] !== '{') continue;
      var end = balancedEnd(t, i);
      var slice = end > 0 ? t.slice(i, end) : t.slice(i);
      var parsed = tryParse(slice);
      if (parsed && looksUseful(parsed)) return parsed;
      if (parsed) {
        var len = JSON.stringify(parsed).length;
        if (len > fallbackLen) { fallback = parsed; fallbackLen = len; }
      }
    }
    return fallback;
  }

  function arr(v) {
    if (!v) return [];
    if (typeof v === 'string') return [v].filter(Boolean);
    return v.filter(function (x) { return typeof x === 'string' && x.trim(); })
      .map(function (x) { return x.trim(); }).slice(0, 8);
  }

  /* Parse a value *and* the unit printed beside it. The model is told to
     return plain numbers, but a textbook page prints "10 mA" and that unit has
     to survive: reading 10 mA as the number 10 turned a 10 mA source into a
     10 A source and multiplied every node voltage on the board by 1000. */
  var UNIT = {
    a: 1, amp: 1, amps: 1, ampere: 1, amperes: 1,
    ma: 1e-3, ua: 1e-6, '\\u00b5a': 1e-6, na: 1e-9,
    v: 1, volt: 1, volts: 1, mv: 1e-3,
    w: 1, mw: 1e-3,
    s: 1, ms: 1e-3, us: 1e-6, '\\u00b5s': 1e-6, ns: 1e-9,
    ohm: 1, ohms: 1, k: 1e3, kohm: 1e3, mohm: 1e6, meg: 1e6, megohm: 1e6,
    hz: 1, khz: 1e3, mhz: 1e6
  };

  function scalar(v, dflt, unitKind) {
    if (v === undefined || v === null || v === '') return dflt;
    if (typeof v === 'number') return isFinite(v) ? v : dflt;
    var raw = String(v).trim().replace(/[\\u03a9\\u2126]/g, 'ohm');
    var m = raw.match(/(-?\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\s*([a-zA-Z\\u00b5]*)/);
    if (!m) return num(v, dflt);
    var value = parseFloat(m[1]);
    if (!isFinite(value)) return dflt;
    var u = (m[2] || '').toLowerCase();
    if (!u) return value;

    /* "4k7", "2m2" style: the unit letter sits inside the digits */
    var embedded = raw.match(/(-?\\d+)(meg|k|m|u|n|p)(\\d+)/);
    if (embedded) {
      var mult = UNIT[embedded[2]] || 1;
      return parseFloat(embedded[1] + '.' + embedded[3]) * mult;
    }
    /* "10 mA": the letter after the number is a prefix on the base unit */
    var pre = { m: 1e-3, u: 1e-6, '\\u00b5': 1e-6, n: 1e-9, k: 1e3 };
    if (unitKind === 'current' || unitKind === 'voltage') {
      if (u === 'ma') return value * 1e-3;
      if (u === 'ua' || u === '\\u00b5a') return value * 1e-6;
      if (u === 'na') return value * 1e-9;
      if (u === 'a' || u === 'amp' || u === 'amps' || u === 'ampere' || u === 'amperes') return value;
      if (u === 'v' || u === 'volt' || u === 'volts') return value;
      if (u === 'mv') return value * 1e-3;
      return value;                    /* bare number: leave it alone */
    }
    if (UNIT[u] !== undefined) return value * UNIT[u];
    if (u.length > 1 && pre[u[0]] && (u.slice(1, 3) === 'hz')) return value * pre[u[0]];
    return value;
  }

  function num(v, dflt) {
    if (v === undefined || v === null || v === '') return dflt;
    if (typeof v === 'number') return isFinite(v) ? v : dflt;
    var s = String(v).trim().toLowerCase();
    s = s.replace(/[ΩΩ]/g, '');
    s = s.replace(/^[a-z_]+\s*=?\s*/, '');
    s = s.replace(/(ohms?|hz|volts?|amps?)$/, '');
    s = s.replace(/[vafh]$/, '');
    if (!s) return dflt;
    var m = s.match(/^(-?\d+(?:\.\d+)?)\s*(meg|k|m|u|µ|n|p)(\d+)$/);
    if (m) {
      var mu = { meg: 1e6, k: 1e3, m: 1e-3, u: 1e-6, 'µ': 1e-6, n: 1e-9, p: 1e-12 };
      return parseFloat(m[1] + '.' + m[3]) * (mu[m[2]] || 1);
    }
    m = s.match(/^(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*(meg|k|m|u|µ|n|p)?$/);
    if (m) {
      var mu2 = { meg: 1e6, k: 1e3, m: 1e-3, u: 1e-6, 'µ': 1e-6, n: 1e-9, p: 1e-12 };
      return parseFloat(m[1]) * (mu2[m[2]] || 1);
    }
    m = s.match(/^(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/);
    if (m) { var x = parseFloat(m[1]); return isFinite(x) ? x : dflt; }
    return dflt;
  }

  /* Repair a model netlist so the solver never sees junk. */
  var ALIAS = {
    r: 'resistor', res: 'resistor', c: 'capacitor', cap: 'capacitor', l: 'inductor', ind: 'inductor',
    v: 'vsource', voltage_source: 'vsource', battery: 'vsource', dc_source: 'vsource', source: 'vsource',
    vs: 'vsource', vdc: 'vsource', vac: 'vsource',
    i: 'isource', current_source: 'isource', is: 'isource',
    d: 'diode', transistor: 'bjt', npn: 'bjt', pnp: 'bjt', q: 'bjt', bipolar: 'bjt',
    op_amp: 'opamp', 'op-amp': 'opamp', opamp_ic: 'opamp', aop: 'opamp', amp: 'opamp',
    scr: 'scr', thyristor: 'scr', scr_thyristor: 'scr', thyristor_device: 'scr',
    thyristor_rectifier: 'scr', silicon_controlled_rectifier: 'scr', controlled_rectifier: 'scr',
    sw: 'switch', lamp: 'bulb', light: 'bulb', led_diode: 'led', zener_diode: 'zener',
    potentiometer: 'pot', vr: 'pot', rheostat: 'pot'
  };
  var ALLOWED = ['resistor', 'capacitor', 'inductor', 'diode', 'led', 'zener', 'scr',
    'bjt', 'opamp', 'vsource', 'isource', 'switch', 'bulb', 'pot'];

  function sanitise(spec) {
    if (!spec || typeof spec !== 'object') return { error: 'empty response' };
    if (spec.error) return { error: String(spec.error) };
    var comps = [], seen = {}, n = 0, unsupported = [], invalid = [];

    (spec.components || []).forEach(function (raw) {
      if (!raw || typeof raw !== 'object') return;
      var rawType = String(raw.type || '').trim();
      var type = rawType.toLowerCase().replace(/[\s-]+/g, '_');
      if (ALIAS[type]) type = ALIAS[type];
      if (ALLOWED.indexOf(type) < 0) {
        var label = rawType || '(missing type)';
        if (unsupported.indexOf(label) < 0) unsupported.push(label);
        return;
      }

      var id = String(raw.id || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 12);
      if (!id) id = type.slice(0, 2).toUpperCase() + (++n);
      var base = id, k = 1;
      while (seen[id]) { id = base + (++k); }
      seen[id] = 1;

      var c = { id: id, type: type };

      if (type === 'bjt' || type === 'opamp' || type === 'scr') {
        var pins = {}, src = raw.pins || {};
        for (var key in src) { if (src[key] != null) pins[String(key).toLowerCase()] = String(src[key]).trim(); }
        if (type === 'scr') {
          var anode = pins.anode || pins.a || pins.anodenode || String(raw.anode || raw.anodeNode || raw.a || raw.from || '').trim();
          var cathode = pins.cathode || pins.k || pins.cathodenode || String(raw.cathode || raw.cathodeNode || raw.k || raw.to || '').trim();
          var gate = pins.gate || pins.g || pins.gatenode || String(raw.gate || raw.gateNode || raw.g || '').trim();
          if (!anode || !cathode || !gate) {
            invalid.push('SCR ' + id + ' needs anode, cathode, and gate node names.');
            return;
          }
          c.pins = { anode: anode, cathode: cathode, gate: gate };
          c.igt = scalar(raw.igt !== undefined ? raw.igt : (raw.gateTriggerCurrent !== undefined ? raw.gateTriggerCurrent : raw.triggerCurrent), 0.005, 'current');
          c.il = scalar(raw.il !== undefined ? raw.il : raw.latchingCurrent, 0.02, 'current');
          c.ih = scalar(raw.ih !== undefined ? raw.ih : raw.holdingCurrent, 0.01, 'current');
          c.von = scalar(raw.von !== undefined ? raw.von : raw.onStateVoltage, 1.0, 'voltage');
          c.ron = scalar(raw.ron !== undefined ? raw.ron : raw.onStateResistance, 0.05, 'resistance');
          c.rg = scalar(raw.rg !== undefined ? raw.rg : raw.gateResistance, 10, 'resistance');
          c.vbo = scalar(raw.vbo !== undefined ? raw.vbo : raw.breakoverVoltage, 400, 'voltage');
          c.gateN = num(raw.gateN !== undefined ? raw.gateN : raw.gn, 1.05);
          c.gateIs = num(raw.gateIs, 1e-14);
        } else if (type === 'bjt') {
          c.pins = {
            c: pins.c || pins.collector || raw.c || raw.collector || 'nc',
            b: pins.b || pins.base || raw.b || raw.base || 'nb',
            e: pins.e || pins.emitter || raw.e || raw.emitter || 'ne'
          };
          c.polarity = String(raw.polarity || '').toLowerCase() === 'pnp' ? 'pnp' : 'npn';
          c.beta = num(raw.beta !== undefined ? raw.beta : raw.hfe, 100);
          c.is = num(raw.is, 1e-15);
        } else {
          c.pins = {
            'in+': pins['in+'] || pins.plus || pins.nonInverting || pins.noninverting || raw['in+'] || 'nplus',
            'in-': pins['in-'] || pins.minus || pins.inverting || raw['in-'] || 'nminus',
            out: pins.out || pins.output || raw.out || 'nout'
          };
          c.vcc = num(pins.vcc || raw.vcc, 15);
          if (raw.vee !== undefined) c.vee = num(raw.vee, -15);
          c.gain = num(raw.gain, 1e5);
        }
      } else {
        var from = String(raw.from || raw['in'] || raw.a || '').trim();
        var to = String(raw.to || raw['out'] || raw.b || '').trim();
        var plus = String(raw.plus || raw.positive || raw['+'] || '').trim();
        var minus = String(raw.minus || raw.negative || raw['-'] || '').trim();

        /* For a source, `from` must be the terminal the arrow/plate points to,
           i.e. the + side: v(from) - v(to) = value. When the model identifies
           the terminals as plus/minus we trust those over from/to, because a
           reversed pair silently negates every DC reading in the app. */
        if ((type === 'vsource' || type === 'isource') && plus && minus) {
          from = plus; to = minus;
        } else if (!from || !to) {
          if (plus && minus) { from = plus; to = minus; }
        }
        if (!from || !to || from === to) return;
        c.from = from; c.to = to;

        if (type === 'vsource' || type === 'isource') {
          var w = String(raw.wave || raw.waveform || 'dc').toLowerCase();
          if (['sine', 'sin', 'ac'].indexOf(w) >= 0) w = 'sine';
          else if (['square', 'pulse', 'pwm'].indexOf(w) >= 0) w = 'square';
          else w = 'dc';
          var kind = type === 'isource' ? 'current' : 'voltage';
          var rawV = raw.value !== undefined ? raw.value : raw.amp;
          /* a source's unit is carried in `unit` when the model supplies it,
             otherwise the value string itself still includes it ("10 mA") */
          if (raw.unit && typeof rawV === 'number') {
            var uu = String(raw.unit).toLowerCase();
            if (uu === 'ma') rawV = rawV / 1000;
            else if (uu === 'ua' || uu === '\\u00b5a') rawV = rawV / 1e6;
          }
          var v = scalar(rawV, type === 'isource' ? 0.001 : 5, kind);
          c.wave = w;
          c.value = v;
          c.amp = scalar(raw.amp !== undefined ? raw.amp : v, v, kind);
          if (raw.unit) c.unit = String(raw.unit);
          c.freq = num(raw.freq !== undefined ? raw.freq : raw.frequency, 50);
          c.offset = num(raw.offset, 0);
          c.duty = num(raw.duty, 0.5);
        } else if (type === 'zener') {
          c.vbr = num(raw.vbr !== undefined ? raw.vbr : raw.vz, 5.1);
          c.n = num(raw.n, 1.05);
          c.is = num(raw.is, 1e-14);
          c.rs = num(raw.rs, 0.5);
        } else if (type === 'diode' || type === 'led') {
          c.n = num(raw.n, type === 'led' ? 1.8 : 1.05);
          c.is = num(raw.is, type === 'led' ? 1e-21 : 1e-14);
          c.rs = num(raw.rs, type === 'led' ? 8 : 0.5);
          if (raw.color) c.color = String(raw.color).slice(0, 12);
        } else if (type === 'switch') {
          c.pressed = raw.pressed !== undefined ? !!raw.pressed : true;
          c.ron = num(raw.ron, 0.05);
        } else {
          var kindP = type === 'capacitor' ? 'capacitance' : type === 'inductor' ? 'inductance' : 'resistance';
          c.value = scalar(raw.value !== undefined ? raw.value : raw.ohm, 1000, kindP);
          /* a units field wins when the model supplies both, e.g. {value:470,unit:"uF"} */
          if (raw.unit && typeof raw.value === 'number') {
            var up = String(raw.unit).toLowerCase().replace(/[^a-z\u00b5]/g, '');
            var pre = { m: 1e-3, u: 1e-6, '\u00b5': 1e-6, n: 1e-9, p: 1e-12 };
            if (up && pre[up[0]]) c.value = Math.abs(raw.value) * pre[up[0]] * (raw.value < 0 ? -1 : 1);
            else if (up[0] === 'k') c.value = raw.value * 1e3;
          }
        }
      }
      comps.push(c);
    });

    if (unsupported.length) {
      return { error: 'Unsupported AI component type(s): ' + unsupported.join(', ') +
        '. The circuit was not partially loaded. Re-run with supported component names; an SCR/thyristor is supported as type "scr" with pins {anode, cathode, gate}.' };
    }
    if (invalid.length) return { error: invalid.join(' ') };
    if (!comps.length) return { error: 'The model returned no usable circuit components. Check that it returned a supported component type and valid terminal connections.' };

    return {
      title: String(spec.title || 'Recognised circuit').slice(0, 90),
      topic: String(spec.topic || '').slice(0, 120),
      notes: String(spec.notes || '').slice(0, 400),
      circuit: { components: comps },
      explanation: {
        working: arr(spec.explanation && spec.explanation.working),
        keyPoints: arr(spec.explanation && spec.explanation.keyPoints),
        equations: arr(spec.explanation && spec.explanation.equations),
        analogy: spec.explanation && spec.explanation.analogy ? String(spec.explanation.analogy).slice(0, 400) : '',
        tip: spec.explanation && spec.explanation.tip ? String(spec.explanation.tip).slice(0, 400) : ''
      }
    };
  }

  /* ----------------------------- providers ------------------------------ */
  function stripDataUrl(dataUrl) {
    var m = /^data:([^;]+);base64,(.*)$/.exec(dataUrl || '');
    if (!m) return { mime: 'image/jpeg', b64: String(dataUrl || '').split(',')[1] || '' };
    return { mime: m[1], b64: m[2] };
  }

  function post(url, body, headers) {
    return fetch(url, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.text().then(function (t) {
        if (!r.ok) {
          var msg = t.slice(0, 300);
          try { var j = JSON.parse(t); msg = (j.message || (j.error && (j.error.message || j.error))) || msg; } catch (e) {}
          var err = new Error(r.status + ' ' + msg);
          err.status = r.status;
          throw err;
        }
        try { return JSON.parse(t); } catch (e) { return { raw: t }; }
      });
    });
  }

  function postShared(body) {
    if (!CL.auth || typeof CL.auth.getIdToken !== 'function') {
      return Promise.reject(new Error('Sign in with Google before using shared AI.'));
    }
    return CL.auth.getIdToken().then(function (token) {
      return fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(body)
      });
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = {};
        try { data = JSON.parse(text); } catch (e) {}
        if (!res.ok || !data.ok) {
          if (data.error === 'daily-limit' && CL.ui && CL.ui.recordSharedQuota) {
            CL.ui.recordSharedQuota({ dailyRemaining: 0 });
          }
          var message = data.message || data.error || text.slice(0, 240) || 'Shared AI request failed.';
          var err = new Error(res.status + ' ' + message);
          err.status = res.status;
          err.code = data.error || '';
          throw err;
        }
        if (data.quota && CL.ui && CL.ui.recordSharedQuota) CL.ui.recordSharedQuota(data.quota);
        return data;
      });
    });
  }

  /* Google retires and renames models constantly (1.5 and 2.0 are gone; 2.5 is
     deprecated and restricted for new keys). So never hardcode a list: ask the
     key what it can use, rank the answers, and remember whichever one works. */
  var GEMINI_PREF = [
    'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite',
    'gemini-flash-latest', 'gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash'
  ];
  /* "Explain deeper" is an explicit ask for the better reasoning, so it gets
     Pro first and falls back to Flash and then to whatever the key owns. */
  var GEMINI_PREF_PRO = [
    'gemini-3.8-pro', 'gemini-3.5-pro', 'gemini-pro-latest', 'gemini-2.5-pro', 'gemini-2.0-pro'
  ].concat(GEMINI_PREF);
  function prefFor(opts) {
    var d = opts && opts.depth;
    return (d === 'deep' || d === 'pro') ? GEMINI_PREF_PRO : GEMINI_PREF;
  }
  var MODEL_SKIP = /(tts|image|audio|native|live|computer-use|embedding|aqa|imagen|veo|gemma|learnlm)/i;
  var CACHE_KEY = 'cl_model_gemini';

  function cachedModel() { try { return localStorage.getItem(CACHE_KEY) || ''; } catch (e) { return ''; } }
  function rememberModel(m) { try { localStorage.setItem(CACHE_KEY, m); } catch (e) {} }

  function rankModels(names) {
    function score(n) {
      var s = 0;
      if (/flash-lite/i.test(n)) s += 36;
      else if (/flash/i.test(n)) s += 40;
      else if (/pro/i.test(n)) s += 8;
      if (/^gemini-4/i.test(n)) s += 15;
      if (/^gemini-3\.8/i.test(n)) s += 13;
      if (/^gemini-3\.7/i.test(n)) s += 12;
      if (/^gemini-3\.6/i.test(n)) s += 11;
      if (/^gemini-3\.5/i.test(n)) s += 10;
      if (/^gemini-3(?!\.)/i.test(n)) s += 9;
      if (/^gemini-2\.5/i.test(n)) s += 3;
      if (/-latest$/i.test(n)) s += 6;
      if (/preview|exp\b|-exp-|experimental/i.test(n)) s -= 8;
      return s;
    }
    return names.slice().sort(function (a, b) { return score(b) - score(a); });
  }

  /* GET /v1beta/models — returns the model ids this key may call with generateContent. */
  function listModels(key) {
    var url = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=' + encodeURIComponent(key);
    return fetch(url).then(function (r) {
      return r.text().then(function (t) {
        if (!r.ok) {
          var msg = t.slice(0, 200);
          try { var j = JSON.parse(t); msg = (j.error && (j.error.message || j.error)) || msg; } catch (e) {}
          var err = new Error(r.status + ' ' + msg); err.status = r.status; throw err;
        }
        var d = {}; try { d = JSON.parse(t); } catch (e) { return []; }
        var out = [];
        (d.models || []).forEach(function (m) {
          var name = String(m.name || '').replace(/^models\//, '');
          var methods = m.supportedGenerationMethods || [];
          if (!name || methods.indexOf('generateContent') < 0) return;
          if (MODEL_SKIP.test(name)) return;
          out.push(name);
        });
        return rankModels(out);
      });
    });
  }

  /* The cached model is only a hint for SPEED. It must not outrank an explicit
     request: a Deep answer that silently used the cached Flash model would be
     the wrong model with the right label. So the order is pref first, then the
     cache, then whatever the key listed. */
  function candidatesFrom(listed, pref) {
    var seen = {}, out = [];
    var explicitPro = pref === GEMINI_PREF_PRO;
    var allowed = explicitPro ? /(?:pro|flash)/i : /flash/i;
    (pref || GEMINI_PREF).concat([cachedModel()], listed || []).forEach(function (m) {
      if (!m || !allowed.test(m) || seen[m]) return;
      seen[m] = 1; out.push(m);
    });
    return out;
  }

  function geminiBody(parts, bare) {
    var body = { contents: [{ parts: parts }] };
    if (!bare) {
      /* Newer models reject sampling parameters; try with them, retry bare on 400. */
      /* 4096 was far too small for a reasoning-capable model: thinking tokens
         are billed against this budget, so a model that pauses to think about
         the diagram can exhaust it before writing a single JSON character and
         return an empty candidate with finishReason MAX_TOKENS. */
      body.generationConfig = { temperature: 0.15, responseMimeType: 'application/json', maxOutputTokens: 16384 };
    }
    return body;
  }

  function geminiOnce(key, model, parts, bare) {
    var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + model +
      ':generateContent?key=' + encodeURIComponent(key);
    return post(url, geminiBody(parts, bare)).then(function (d) {
      var cand = (d.candidates && d.candidates[0]) || {};
      var text = ((cand.content && cand.content.parts) || [])
        .map(function (p) { return p.text || ''; }).join('');
      var fr = cand.finishReason || (d.promptFeedback && d.promptFeedback.blockReason) || '';
      if (fr === 'MAX_TOKENS') {
        var tooLong = new Error('the model ran out of room before finishing the netlist (MAX_TOKENS). Try a simpler crop of the diagram, or describe the circuit in words.');
        tooLong.code = 'MAX_TOKENS';
        tooLong.partial = text;
        throw tooLong;
      }
      if (!text) {
        if (fr && fr !== 'STOP') {
          var stopped = new Error('model stopped early (' + fr.toLowerCase().replace(/_/g, ' ') + ')');
          stopped.code = fr;
          throw stopped;
        }
      }
      return { text: text, provider: 'gemini', model: model };
    });
  }

  function gemini(key, parts, opts) {
    var plain = !!(opts && opts.json === false);
    var pref = prefFor(opts);
    var tried = [], lastErr = null, stopAll = false;

    function attemptOver(models) {
      var i = 0;
      function next() {
        if (i >= models.length) {
          if (lastErr) {
            var e = new Error(lastErr.message);
            e.status = lastErr.status;
            e.code = lastErr.code;     /* MAX_TOKENS etc. must survive the retry loop */
            e.partial = lastErr.partial;
            e.tried = tried;
            throw e;
          }
          throw new Error('no usable Gemini model found for this key');
        }
        var model = models[i++];
        tried.push(model);
        return geminiOnce(key, model, parts, plain).catch(function (e) {
          var msg = String((e && e.message) || e);
          var st = e && e.status;
          /* A safety block or an exhausted output budget is a property of the
             REQUEST, not of the model: trying eight more models burns eight
             more calls and shows eight more failures for the same reason. */
          if (e && (e.code === 'SAFETY' || e.code === 'MAX_TOKENS' || e.code === 'RECITATION' ||
                    e.code === 'PROHIBITED_CONTENT' || e.code === 'BLOCKLIST')) {
            stopAll = true; throw e;
          }
          /* A rejected key or disabled API will never work on another model — stop. */
          if (/API_KEY_INVALID|API key not valid|PERMISSION_DENIED|SERVICE_DISABLED|is not enabled/i.test(msg)) {
            stopAll = true; throw e;
          }
          /* Model rejected our request shape (newer models drop sampling params): retry bare. */
          if (st === 400 && /generationConfig|temperature|responseMimeType|thinking|Invalid JSON payload|Unknown name|unsupported/i.test(msg)) {
            return geminiOnce(key, model, parts, true).then(function (d) {
              return d;
            }).catch(function (e2) {
              lastErr = e2;
              return next();
            });
          }
          lastErr = e;
          return next();
        }).then(function (d) {
          if (d && d.model) rememberModel(d.model);
          return d;
        });
      }
      return next();
    }

    /* First pass with the preferred list, then widen to whatever ListModels reports. */
    return attemptOver(candidatesFrom(null, pref)).catch(function (e) {
      if (stopAll) throw e;
      return listModels(key).catch(function () { return []; }).then(function (listed) {
        if (!listed.length) throw e;
        var wider = candidatesFrom(listed, pref).filter(function (m) { return tried.indexOf(m) < 0; });
        if (!wider.length) throw e;
        return attemptOver(wider);
      });
    });
  }

  function openai(key, partsText, dataUrl, opts) {
    var content = [{ type: 'text', text: partsText }];
    if (dataUrl) content.push({ type: 'image_url', image_url: { url: dataUrl } });
    return post('https://api.openai.com/v1/chat/completions', {
      model: 'gpt-4o-mini',
      temperature: 0.15,
      response_format: (opts && opts.json === false) ? undefined : { type: 'json_object' },
      messages: [{ role: 'user', content: content }]
    }, { Authorization: 'Bearer ' + key }).then(function (d) {
      var text = (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || '';
      return { text: text, provider: 'openai', model: 'gpt-4o-mini' };
    });
  }

  function groq(key, partsText, dataUrl, opts) {
    if (dataUrl) return Promise.reject(new Error('Groq keys do not read photos here. Use your Google Gemini, OpenAI, or Claude key for image input.'));
    return post('https://api.groq.com/openai/v1/chat/completions', {
      model: 'llama-3.3-70b-versatile',
      temperature: 0.15,
      response_format: (opts && opts.json === false) ? undefined : { type: 'json_object' },
      messages: [{ role: 'user', content: partsText }]
    }, { Authorization: 'Bearer ' + key }).then(function (d) {
      var text = (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || '';
      return { text: text, provider: 'groq', model: 'llama-3.3-70b-versatile' };
    });
  }

  function anthropic(key, partsText, dataUrl) {
    var content = [];
    if (dataUrl) {
      var im = stripDataUrl(dataUrl);
      content.push({ type: 'image', source: { type: 'base64', media_type: im.mime, data: im.b64 } });
    }
    content.push({ type: 'text', text: partsText });
    return post('https://api.anthropic.com/v1/messages', {
      model: 'claude-sonnet-4-5',
      max_tokens: 4096,
      messages: [{ role: 'user', content: content }]
    }, {
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    }).then(function (d) {
      var text = (d.content || []).map(function (c) { return c.text || ''; }).join('');
      return { text: text, provider: 'anthropic', model: 'claude-sonnet-4-5' };
    });
  }

  function complete(key, prompt, dataUrl, opts) {
    key = resolveKey(key);
    if (isSharedKey(key)) {
      return postShared({
        task: 'complete',
        prompt: String(prompt || ''),
        image: dataUrl || undefined,
        json: !(opts && opts.json === false),
        depth: opts && (opts.depth === 'deep' || opts.depth === 'pro') ? 'deep' : 'flash'
      });
    }
    var p = providerOf(key);
    if (p === 'gemini') {
      var parts = [{ text: prompt }];
      if (dataUrl) {
        var im = stripDataUrl(dataUrl);
        parts.push({ inline_data: { mime_type: im.mime, data: im.b64 } });
      }
      return gemini(key, parts, opts);
    }
    if (p === 'anthropic') return anthropic(key, prompt, dataUrl);
    if (p === 'groq') return groq(key, prompt, dataUrl, opts);
    if (p === 'openai') return openai(key, prompt, dataUrl, opts);
    return Promise.reject(new Error(
      'That key was not usable. Paste a Google Gemini key (starts with AIza) and press Save again.'
    ));
  }

  /* ------------------------------ streaming ----------------------------- */
  /* A tutor that only answers after the whole reply is written feels dead for
     ten seconds. These three functions stream the text as it is generated, so
     the student sees the first sentence while the rest is still being made.
     Each provider uses its own wire format; all three are parsed here rather
     than in the UI. */

  function readSse(res, onText) {
    /* Reads a text/event-stream body and feeds every `data:` payload to
       onText. Returns once the stream ends; resolves with the full text. */
    var full = '';
    function handle(raw) {
      var lines = String(raw).split(/\r?\n/);
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (line.slice(0, 5) !== 'data:') continue;
        var payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        var obj;
        try { obj = JSON.parse(payload); } catch (e) { continue; }
        var piece = streamPiece(obj);
        if (piece) { full += piece; onText(piece, full); }
      }
    }
    var hasDecoder = typeof TextDecoder !== 'undefined';
    if (!res.body || !res.body.getReader || !hasDecoder) {
      /* No streaming support (old browser, or a runtime without TextDecoder):
         fall back to the whole body rather than throwing. The student still
         gets the answer, just not typed out live. */
      return res.text().then(function (t) { handle(t); return full; });
    }
    var reader = res.body.getReader();
    var dec = new TextDecoder();
    var buf = '';
    function pump() {
      return reader.read().then(function (r) {
        if (r.done) { if (buf) handle(buf); return full; }
        buf += dec.decode(r.value, { stream: true });
        var idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          handle(buf.slice(0, idx));
          buf = buf.slice(idx + 2);
        }
        return pump();
      });
    }
    return pump();
  }

  /* Pull the text out of one streamed event, whatever provider sent it. */
  function streamPiece(obj) {
    if (!obj || typeof obj !== 'object') return '';
    /* Gemini */
    var gc = obj.candidates && obj.candidates[0];
    if (gc) {
      var parts = (gc.content && gc.content.parts) || [];
      var t = parts.map(function (p) { return p.text || ''; }).join('');
      if (t) return t;
      if (gc.finishReason === 'SAFETY') {
        var se = new Error('the model refused this question on safety grounds');
        se.code = 'SAFETY';
        throw se;
      }
      return '';
    }
    /* OpenAI */
    if (obj.choices && obj.choices[0]) {
      var d = obj.choices[0].delta || {};
      if (d.content) return d.content;
      return '';
    }
    /* Anthropic */
    if (obj.type === 'content_block_delta' && obj.delta && obj.delta.text) return obj.delta.text;
    if (obj.type === 'error' && obj.error) {
      var ae = new Error(obj.error.message || 'stream error');
      ae.code = obj.error.type;
      throw ae;
    }
    return '';
  }

  function streamPost(url, body, headers, onText) {
    return fetch(url, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
      body: JSON.stringify(body)
    }).then(function (r) {
      if (!r.ok) {
        return r.text().then(function (t) {
          var msg = t.slice(0, 300);
          try { var j = JSON.parse(t); msg = (j.error && (j.error.message || j.error)) || msg; } catch (e) {}
          var err = new Error(r.status + ' ' + msg);
          err.status = r.status;
          throw err;
        });
      }
      return readSse(r, onText);
    });
  }

  /* chat(): a multi-turn conversation about one circuit.
   *   messages : [{ role: 'user' | 'assistant', content: '…' }]
   *   ctx      : what the tutor is looking at — the netlist, the live readings,
   *              what the student just did in the simulator
   *   onText   : called with (piece, fullSoFar) for every streamed fragment
   * Resolves with { ok, text, provider, model }. */
  function chat(question, messages, ctx, key, onText, depth) {
    key = resolveKey(key);
    var p = providerOf(key);
    if (!key) return Promise.reject(new Error('no API key'));
    var system = TUTOR_HINT + '\n\n' + JSON.stringify(ctx, null, 1).slice(0, 12000);
    var history = (messages || []).slice(-12).map(function (m) {
      return { role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 4000) };
    });
    var cb = function (piece, full) { try { onText && onText(piece, full); } catch (e) {} };

    if (isSharedKey(key)) {
      return postShared({
        task: 'chat', prompt: system, messages: history, question: question,
        depth: depth === 'deep' || depth === 'pro' ? 'deep' : 'flash'
      }).then(function (out) {
        cb(out.text || '', out.text || '');
        return out;
      });
    }

    if (p === 'gemini') {
      var contents = history.map(function (m) {
        return { role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] };
      }).concat([{ role: 'user', parts: [{ text: question }] }]);
      return geminiStream(key, system, contents, cb, { depth: depth }).then(function (out) {
        if (out.model) rememberModel(out.model);
        return { ok: true, text: out.text, provider: 'gemini', model: out.model };
      });
    }
    if (p === 'anthropic') {
      return streamPost('https://api.anthropic.com/v1/messages', {
        model: 'claude-sonnet-4-5',
        max_tokens: 2048,
        system: system,
        stream: true,
        messages: history.concat([{ role: 'user', content: question }])
      }, {
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      }, cb).then(function (text) {
        return { ok: true, text: text, provider: 'anthropic', model: 'claude-sonnet-4-5' };
      });
    }
    if (p === 'groq') {
      return streamPost('https://api.groq.com/openai/v1/chat/completions', {
        model: 'llama-3.3-70b-versatile',
        temperature: depth === 'deep' ? 0.3 : 0.4,
        stream: true,
        messages: [{ role: 'system', content: system }].concat(history)
          .concat([{ role: 'user', content: question }])
      }, { Authorization: 'Bearer ' + key }, cb).then(function (text) {
        return { ok: true, text: text, provider: 'groq', model: 'llama-3.3-70b-versatile' };
      });
    }
    /* openai-shaped */
    return streamPost('https://api.openai.com/v1/chat/completions', {
      model: 'gpt-4o-mini',
      temperature: 0.4,
      stream: true,
      messages: [{ role: 'system', content: system }].concat(history)
        .concat([{ role: 'user', content: question }])
    }, { Authorization: 'Bearer ' + key }, cb).then(function (text) {
      return { ok: true, text: text, provider: 'openai', model: 'gpt-4o-mini' };
    });
  }

  /* Gemini streams over streamGenerateContent; the model list retry logic is
     the same as the non-streaming path, but only the first usable model is
     tried with streaming (a tutor answer must start fast). */
  function geminiStream(key, system, contents, onText, opts) {
    var pref = prefFor(opts);
    var models = candidatesFrom(null, pref).slice(0, 3);
    var i = 0, triedAll = [], widened = false, lastErr = null;
    function attempt() {
      if (i >= models.length) {
        /* ONE widening pass, never more. The first version reset the list and
           re-entered attempt() with whatever ListModels returned; when that
           came back empty the same models were queued again and the loop ran
           forever, firing requests until the page died. */
        if (widened) {
          var err = new Error(lastErr ? lastErr.message : 'no usable Gemini model answered for streaming');
          err.code = lastErr && lastErr.code;
          err.status = lastErr && lastErr.status;
          err.tried = triedAll;
          throw err;
        }
        widened = true;
        return listModels(key).catch(function () { return []; }).then(function (listed) {
          var wider = candidatesFrom(listed, pref).filter(function (m) { return triedAll.indexOf(m) < 0; });
          if (!wider.length) {
            var err2 = new Error(lastErr ? lastErr.message : 'no usable Gemini model answered for streaming');
            err2.code = lastErr && lastErr.code;
            err2.status = lastErr && lastErr.status;
            err2.tried = triedAll;
            throw err2;
          }
          models = wider.slice(0, 3);
          i = 0;
          return attempt();
        });
      }
      var model = models[i++];
      triedAll.push(model);
      var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + model +
        ':streamGenerateContent?alt=sse&key=' + encodeURIComponent(key);
      var body = {
        systemInstruction: { parts: [{ text: system }] },
        contents: contents,
        generationConfig: { temperature: 0.4, maxOutputTokens: 2048 }
      };
      return streamPost(url, body, null, onText).then(function (text) {
        if (!text) throw new Error('the model sent an empty answer');
        return { text: text, model: model };
      }).catch(function (e) {
        var msg = String((e && e.message) || e);
        lastErr = e;
        if (/API_KEY_INVALID|API key not valid|PERMISSION_DENIED|SERVICE_DISABLED|^no API key/i.test(msg)) throw e;
        if (e && (e.code === 'SAFETY' || e.code === 'PROHIBITED_CONTENT' || e.code === 'MAX_TOKENS')) throw e;
        /* A 404/400 on this model means "try another"; a network failure will
           fail on the next one too, but the widening pass bounds that. */
        return attempt();
      });
    }
    return attempt();
  }

  /* The tutor's standing instructions. Deliberately short: the model already
     gets the netlist and the live readings, and a long prompt costs latency
     the student feels. */
  var TUTOR_HINT = [
    'You are CircuitLens Tutor, a patient electronics lab partner sitting beside a first-year student.',
    'You can see the circuit they have open: the netlist, the solved node voltages, the currents and whatever they are doing in the simulator right now.',
    '',
    'How to answer:',
    '- Answer the question that was asked, first, in one or two sentences.',
    '- Then explain WHY, using the numbers you can see. Quote real values from the operating point instead of generic formulas.',
    '- Keep it short: 3-6 sentences unless they ask for a walkthrough. A student reading mid-simulation needs the point, not an essay.',
    '- If they are setting up the simulator and ask something like "what happens if I raise the frequency", predict it from the actual components and tell them what to watch on screen.',
    '- If their reading looks wrong for what they described, say so plainly and give the likely cause.',
    '- Plain text only. No markdown headers, no tables, no LaTeX. Short paragraphs, and a dash list only when listing steps.',
    '- If something cannot be known from the circuit alone, say what extra measurement would settle it.',
    '- Never invent a component or a value that is not in the netlist.'
  ].join('\n');

  /* A model reply that cannot be turned into a circuit is a normal event
     (blocked photo, refusal, cut-off answer). Say which one it was and what
     the student can do about it, rather than "the model did not return a
     circuit", which is true, unhelpful and looks like a bug in their app. */
  function unusable(out, what) {
    var raw = String((out && out.text) || '').trim();
    var err = new Error(
      raw
        ? 'the model replied with text that is not a netlist. Try a tighter crop of just the diagram, or type the circuit name instead.'
        : 'the model returned nothing for that ' + (what || 'request') + '. Check the photo is a clear circuit diagram, or describe it in words.'
    );
    err.code = 'NO_CIRCUIT';
    err.raw = raw.slice(0, 400);
    err.provider = out && out.provider;
    err.model = out && out.model;
    return err;
  }

  /* ------------------------------ public -------------------------------- */
  /* One tiny real call, so the student sees the provider's own answer. */
  function test(key) {
    key = resolveKey(key);
    var k = cleanKey(key);
    var p = providerOf(k);
    if (!k) return Promise.reject(new Error('no key entered'));
    var prompt = 'Reply with exactly the two words: key ok';
    return complete(k, prompt, null, { json: false }).then(function (out) {
      return { ok: true, provider: providerName(out.provider), model: out.model || '', text: String(out.text || '').slice(0, 120) };
    }).catch(function (e) {
      var msg = String((e && e.message) || e);
      if (/\b400\b|API_KEY_INVALID|API key not valid/i.test(msg)) msg = 'the provider rejected this key (invalid or wrong type)';
      else if (/\b401\b|\b403\b|permission|unauthor/i.test(msg)) msg = 'the provider refused this key (permission / disabled API)';
      else if (/\b429\b|quota|rate/i.test(msg)) msg = 'the key works but is over its quota or rate limit';
      var err = new Error(msg);
      err.provider = providerName(p);
      throw err;
    });
  }

  function read(imageDataUrl, hint, key) {
    var prompt = SCHEMA_HINT + (hint ? '\nThe student adds this context: "' + hint + '"\n' : '');
    return complete(key, prompt, imageDataUrl).then(function (out) {
      var spec = extractJson(out.text);
      if (!spec) throw unusable(out, 'photo');
      var clean = sanitise(spec);
      if (clean.error) throw new Error(clean.error === 'not a circuit'
        ? 'that photo does not look like a circuit diagram — try a tighter crop, or pick a circuit from the library'
        : clean.error);
      clean.provider = providerName(out.provider);
      clean.ok = true;
      return clean;
    });
  }

  function generate(description, key) {
    var prompt = TEXT_HINT + '\n\nThe student describes: "' + description + '"\n';
    return complete(key, prompt).then(function (out) {
      var spec = extractJson(out.text);
      if (!spec) throw unusable(out, 'description');
      var clean = sanitise(spec);
      if (clean.error) throw new Error(clean.error);
      clean.provider = providerName(out.provider);
      clean.ok = true;
      return clean;
    });
  }

  function explain(ctx, key, opts) {
    var prompt = EXPLAIN_HINT + '\n\n' + JSON.stringify(ctx, null, 1);
    return complete(key, prompt, null, opts).then(function (out) {
      var spec = extractJson(out.text);
      if (!spec) throw unusable(out, 'explanation');
      return {
        ok: true,
        provider: providerName(out.provider),
        explanation: {
          working: arr(spec.working),
          keyPoints: arr(spec.keyPoints),
          equations: arr(spec.equations),
          analogy: spec.analogy ? String(spec.analogy).slice(0, 400) : '',
          tip: spec.tip ? String(spec.tip).slice(0, 400) : ''
        }
      };
    });
  }

  CL.ai = { scalar, num,
    providerOf: providerOf,
    sharedEnabled: sharedEnabled,
    isSharedKey: isSharedKey,
    cleanKey: cleanKey,
    resolveKey: resolveKey,
    defaultKey: defaultKey,
    hasDefault: hasDefault,
    providerName: providerName,
    unusable: unusable,
    read: read,
    generate: generate,
    explain: explain,
    chat: chat,
    streamPiece: streamPiece,
    TUTOR_HINT: TUTOR_HINT,
    test: test,
    sanitise: sanitise,
    extractJson: extractJson
  };
})(typeof window !== 'undefined' ? window : this);
