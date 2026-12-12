/* ============================================================================
 * CircuitLens — the tutor
 *
 * A panel that stays open beside the simulation so a student can ask "why is
 * this node at 0.15 V" without losing their place. Design decisions that
 * matter:
 *
 *  - It is a drawer, not a modal: the simulator keeps running underneath, so
 *    answers can be checked against the animated board while reading.
 *  - The model is told what the student is doing right now (which pane is open,
 *    what the source is set to, what changed last), not just the netlist. A
 *    tutor that does not know you just switched to a square wave gives useless
 *    answers.
 *  - Text arrives streamed. A ten-second silence reads as broken.
 *  - History lives per circuit id in memory + localStorage, so reopening the
 *    same circuit brings the conversation back.
 *  - Without a key the panel still works: it answers from the circuit itself
 *    (solved numbers, component roles) and says plainly what the AI would add.
 *
 * Global: CL.tutor
 * ==========================================================================*/
(function () {
  const CL = (window.CL = window.CL || {});
  const $ = (s, r) => (r || document).querySelector(s);

  const T = {
    open: false,
    busy: false,
    messages: [],        // {role:'user'|'assistant', content, ts, error?}
    key: '',
    circuitId: '',
    abortNote: '',
    lastAction: '',      // what the student just did, for context
    unread: 0
  };

  const HISTORY_KEY = 'cl_tutor_';

  /* ------------------------------------------------------------- rendering */
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /* Model text is plain by instruction, but never trust it: render paragraphs,
     dashes and **bold** only, and escape everything else first. */
  function renderText(raw) {
    const safe = esc(raw || '');
    const lines = safe.split(/\n{2,}/);
    return lines.map((block) => {
      const trimmed = block.trim();
      if (!trimmed) return '';
      if (/^[-•*]\s/m.test(trimmed)) {
        const items = trimmed.split(/\n/).map((l) => l.replace(/^\s*[-•*]\s*/, '')).filter(Boolean);
        return '<ul>' + items.map((i) => '<li>' + bold(i) + '</li>').join('') + '</ul>';
      }
      return '<p>' + bold(trimmed.replace(/\n/g, '<br>')) + '</p>';
    }).join('');
  }
  function bold(s) {
    return s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  /* ------------------------------------------------------------------ boot */
  function boot() {
    build();
    wire();
    updateKeyState();
  }

  /* The student's own key, or '' — a pure read used for wording the panel. */
  function ownKey() {
    try { return (CL.ui && CL.ui.State && CL.ui.State.key) || localStorage.getItem('cl_key') || ''; }
    catch (e) { return ''; }
  }

  /* What answers the next question, without spending anything or opening
     anything: returns the key to use, or '' and explains why in the panel. */
  function loadKey() {
    var own = ownKey();
    if (own) return own;
    if (CL.ui && CL.ui.aiBlocked) {
      var why = CL.ui.aiBlocked();
      if (why === 'signin') {
        $('#tutorKeyRow').hidden = false;
        footer('The shared key needs an account. Sign in from the header, or paste your own key above — the simulation itself never needs either.');
        return '';
      }
      if (why === 'cap') {
        $('#tutorKeyRow').hidden = false;
        footer('Today’s shared key allowance is used up. Paste your own key above for unlimited questions — the simulation keeps running regardless.');
        return '';
      }
    }
    try { return CL.ai && CL.ai.resolveKey ? CL.ai.resolveKey('') : ''; } catch (e) { return ''; }
  }

  /* The one line under the input. Every state gets a truthful sentence. */
  function footer(text) {
    var f = $('#tutorFoot');
    if (f) f.textContent = text;
  }

  function settleFooter() {
    if (ownKey()) { footer('Answers use your own key and stay in this browser. The simulation keeps running while you read.'); return; }
    if (!CL.ui || !CL.ui.aiBlocked) return;
    var why = CL.ui.aiBlocked();
    if (why === 'signin') footer('Ask with the shared key after you sign in — or paste your own key. The simulation never needs either.');
    else if (why === 'cap') footer('Shared key allowance used up today. Add your own key for unlimited questions.');
    else {
      var left = CL.ui.capLeft ? CL.ui.capLeft() : null;
      footer('Using the shared key' + (left != null ? ' — ' + left + ' questions left today' : '') + '. The simulation keeps running while you read.');
    }
  }

  function build() {
    if ($('#tutor')) return;
    const wrap = el('div', 'tutor');
    wrap.id = 'tutor';
    wrap.innerHTML = `
      <button class="tutor-tab" id="tutorTab" aria-controls="tutorDrawer" aria-expanded="false"
              aria-label="Open the AI tutor" title="Open the AI tutor (Esc closes it)">
        <span class="tutor-tab-in chat">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9.6 9.6 0 0 1-3-.5L3 21l1.5-4.2A8.4 8.4 0 0 1 3 11.5 8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5Z"/>
            <path d="M9.5 12.5a2.5 2.5 0 1 1 3.2 2.4v.6"/>
            <circle cx="12" cy="17.6" r=".6" fill="currentColor"/>
          </svg>
          <span class="tutor-tab-label">Tutor</span>
        </span>
        <span class="tutor-tab-in x">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
            <path d="M5 5l14 14M19 5L5 19"/>
          </svg>
          <span class="tutor-tab-label">Close</span>
        </span>
        <span class="tutor-fab-dot" id="tutorDot" hidden></span>
      </button>
      <aside class="tutor-drawer" id="tutorDrawer" aria-hidden="true" aria-label="AI tutor">
        <div class="tutor-head">
          <div class="tutor-title">
            <b>Tutor</b>
            <span id="tutorCtx">no circuit</span>
          </div>
          <div class="tutor-head-btns">
            <button class="btn tiny" id="tutorDepth" title="Quick answers use Flash; Deep uses the slower, stronger model"
                    aria-pressed="false">Flash</button>
            <button class="btn tiny" id="tutorClear" title="Clear this conversation">Clear</button>
            <button class="btn tiny tutor-x" id="tutorClose" title="Close the tutor (Esc)" aria-label="Close the tutor">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"><path d="M5 5l14 14M19 5L5 19"/></svg>
              Close
            </button>
          </div>
        </div>
        <div class="tutor-key" id="tutorKeyRow" hidden>
          <input type="password" id="tutorKeyInput" aria-label="Your API key for the tutor" placeholder="Paste a Gemini / OpenAI / Claude API key">
          <button class="btn tiny" id="tutorKeySave">Use</button>
        </div>
        <div class="tutor-log" id="tutorLog" role="log" aria-live="polite"></div>
        <div class="tutor-suggest" id="tutorSuggest"></div>
        <form class="tutor-ask" id="tutorForm">
          <textarea id="tutorInput" rows="1" placeholder="Ask about this circuit…" aria-label="Your question"></textarea>
          <button class="tutor-send" id="tutorSend" type="submit" title="Send (Enter)" aria-label="Send">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h15M13 6l6 6-6 6"/></svg>
          </button>
        </form>
        <div class="tutor-foot" id="tutorFoot">Answers use your own API key and stay in this browser.</div>
      </aside>`;
    document.body.appendChild(wrap);
  }

  function wire() {
    const tab = $('#tutorTab');
    if (tab) tab.addEventListener('click', () => (T.open ? close() : open()));

    $('#tutorClose').addEventListener('click', close);
    var depthBtn = $('#tutorDepth');
    if (depthBtn) {
      try { T.deep = localStorage.getItem('cl_tutor_depth') === 'deep'; } catch (e) {}
      paintDepth();
      depthBtn.addEventListener('click', function () {
        T.deep = !T.deep;
        try { localStorage.setItem('cl_tutor_depth', T.deep ? 'deep' : 'flash'); } catch (e) {}
        paintDepth();
      });
    }
    /* Esc closes the drawer. It is the shortcut people try first, and it makes
       "shut it for a minute" work without hunting for a button. */
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && T.open) { e.stopPropagation(); close(); }
    });
    $('#tutorClear').addEventListener('click', () => {
      T.messages = [];
      persist();
      paintLog();
      paintSuggestions();
      toast('Conversation cleared');
    });

    const form = $('#tutorForm');
    const input = $('#tutorInput');
    form.addEventListener('submit', (e) => { e.preventDefault(); send(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    });
    input.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 140) + 'px';
    });

    $('#tutorKeySave').addEventListener('click', () => {
      const k = (CL.ai.cleanKey ? CL.ai.cleanKey($('#tutorKeyInput').value) : $('#tutorKeyInput').value.trim());
      if (!k) return;
      T.key = k;
      try { localStorage.setItem('cl_key', k); } catch (e) {}
      if (CL.ui && CL.ui.State) CL.ui.State.key = k;
      $('#tutorKeyRow').hidden = true;
      updateKeyState();
      toast('Key saved for the tutor');
    });

    /* Escape closes the drawer, but never eats text being typed into it. */
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && T.open && document.activeElement !== input) close();
    });

    /* Keep the tutor aware of what the student is doing. These are the actions
     * that change what an answer should say, so they are worth tracking. */
    ['[data-wave]', '#freq', '#amp', '#playBtn', '[data-cam]', '#deepBtn', '#readBtn'].forEach((sel) => {
      document.querySelectorAll(sel).forEach((n) => {
        n.addEventListener('click', () => { T.lastAction = describeAction(n); }, true);
        if (n.type === 'range') {
          n.addEventListener('change', () => { T.lastAction = describeAction(n); }, true);
        }
      });
    });

    window.addEventListener('cl:circuit', (e) => {
      adoptForCircuit(e.detail);
    });
  }

  function describeAction(node) {
    if (!node) return '';
    if (node.dataset && node.dataset.wave) return 'switched the source to a ' + node.dataset.wave + ' wave';
    if (node.dataset && node.dataset.cam) return 'moved the camera to the ' + node.dataset.cam + ' view';
    if (node.id === 'freq') return 'set the source frequency to ' + ($('#freqOut') || {}).textContent;
    if (node.id === 'amp') return 'set the source amplitude to ' + ($('#ampOut') || {}).textContent;
    if (node.id === 'playBtn') return 'paused or resumed the current animation';
    if (node.id === 'deepBtn') return 'asked for a deeper written explanation';
    if (node.id === 'readBtn') return 'asked the app to build a different circuit';
    return '';
  }

  /* ---------------------------------------------------------------- open */
  function open() {
    T.open = true;
    T.unread = 0;
    const d = $('#tutorDrawer'), t = $('#tutorTab');
    if (d) { d.classList.add('open'); d.setAttribute('aria-hidden', 'false'); }
    if (t) {
      t.setAttribute('aria-expanded', 'true');
      t.setAttribute('aria-label', 'Close the AI tutor');
      t.title = 'Close the AI tutor (Esc)';
    }
    document.body.classList.add('tutor-open');
    const dot = $('#tutorDot'); if (dot) dot.hidden = true;
    paintLog();
    paintSuggestions();
    syncFromState();
    settleFooter();
    setTimeout(() => { const i = $('#tutorInput'); if (i) i.focus(); }, 320);
  }

  function close() {
    T.open = false;
    const d = $('#tutorDrawer'), t = $('#tutorTab');
    if (d) { d.classList.remove('open'); d.setAttribute('aria-hidden', 'true'); }
    if (t) {
      t.setAttribute('aria-expanded', 'false');
      t.setAttribute('aria-label', 'Open the AI tutor');
      t.title = 'Open the AI tutor (Esc closes it)';
    }
    document.body.classList.remove('tutor-open');
  }

  function toggle() { T.open ? close() : open(); }

  /* One button, two states. "Deep" is the honest word for it: answers cost
     noticeably more time and quota, so it is never the default. */
  function paintDepth() {
    var b = $('#tutorDepth');
    if (!b) return;
    b.textContent = T.deep ? 'Deep' : 'Flash';
    b.setAttribute('aria-pressed', T.deep ? 'true' : 'false');
    b.classList.toggle('on', !!T.deep);
    b.title = T.deep
      ? 'Deep answers use the slower, stronger model — press for quick Flash answers'
      : 'Quick answers use Flash — press for the slower, stronger model';
  }

  /* Header line: what the tutor is looking at. */
  function syncFromState() {
    const st = (CL.ui && CL.ui.State) || {};
    const ctxEl = $('#tutorCtx');
    if (!ctxEl) return;
    if (!st.circuit) { ctxEl.textContent = 'open a circuit first'; return; }
    const n = (st.circuit.components || []).length;
    const src = (st.circuit.components || []).find((c) => c.type === 'vsource' || c.type === 'isource');
    let detail = n + ' parts';
    if (src) {
      const v = src.amp !== undefined && src.amp !== null ? src.amp : src.value;
      detail += ' · ' + (src.wave && src.wave !== 'dc' ? src.wave + ' ' : '') + fmtNum(v) + (src.type === 'isource' ? ' A' : ' V');
    }
    /* Three buttons crowd a 430px header. The name is what the student needs
       at a glance; the part count and supply go in the tooltip, where they
       are one hover away and never push the name into an ellipsis. */
    ctxEl.textContent = (st.title || 'circuit');
    ctxEl.title = (st.title || 'circuit') + ' · ' + detail;
  }
  function fmtNum(v) {
    const x = Math.abs(v);
    if (!isFinite(x)) return '—';
    if (x >= 1e6) return (v / 1e6).toFixed(2).replace(/\.00$/, '') + 'M';
    if (x >= 1e3) return (v / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
    if (x >= 1) return String(parseFloat(v.toFixed(2)));
    if (x >= 1e-3) return (v * 1e3).toFixed(1).replace(/\.0$/, '') + 'm';
    return v.toExponential(1);
  }

  /* ------------------------------------------------------- circuit context */
  /* What the model is told before every question. Enough to answer in the
     student's own numbers, small enough not to cost a second of latency. */
  function context() {
    const st = (CL.ui && CL.ui.State) || {};
    const c = st.circuit;
    if (!c) return { note: 'no circuit open' };
    const reading = st.reading || {};
    const nodeV = {};
    Object.keys(reading.nodeV || {}).slice(0, 14).forEach((k) => {
      nodeV[k] = round(reading.nodeV[k], 4);
    });
    const currents = {};
    Object.keys(reading.currents || {}).slice(0, 14).forEach((k) => {
      currents[k] = round(reading.currents[k], 6);
    });
    return {
      title: st.title || '',
      topic: st.topic || '',
      components: (c.components || []).map((x) => ({
        id: x.id, type: x.type, from: x.from, to: x.to,
        value: x.value !== undefined ? x.value : x.amp,
        wave: x.wave, freq: x.freq, beta: x.beta, vbr: x.vbr
      })),
      solved: { nodeVoltages: nodeV, branchCurrents: currents },
      simulator: {
        sourceMode: st.sim && st.sim.mode,
        wave: st.sim && st.sim.wave,
        frequencyHz: st.sim && st.sim.freq,
        amplitudeScale: st.sim && st.sim.amp,
        running: st.sim && st.sim.running
      },
      studentJustDid: T.lastAction || 'nothing yet',
      explanationAlreadyShown: (st.explanation && st.explanation.working || []).slice(0, 4)
    };
  }
  function round(v, d) {
    const x = parseFloat(v);
    if (!isFinite(x)) return null;
    return parseFloat(x.toPrecision(Math.max(1, d)));
  }

  /* ------------------------------------------------------------ messaging */
  function paintLog() {
    const log = $('#tutorLog');
    if (!log) return;
    if (!T.messages.length) {
      log.innerHTML = '<div class="tutor-empty">' +
        '<b>Ask about what you are seeing.</b>' +
        '<p>The tutor can read this circuit, its solved voltages and whatever you are doing in the simulator — so ask about your numbers, not just the theory.</p>' +
        '</div>';
      return;
    }
    log.innerHTML = T.messages.map((m, i) => {
      if (m.role === 'user') {
        return '<div class="msg user"><div class="bubble">' + esc(m.content) + '</div></div>';
      }
      if (m.error) {
        return '<div class="msg bot"><div class="bubble err" data-i="' + i + '">' + esc(m.content) + '</div></div>';
      }
      return '<div class="msg bot"><div class="bubble' + (m.streaming ? ' streaming' : '') + '" data-i="' + i + '">' +
        renderText(m.content) + '</div></div>';
    }).join('');
    log.scrollTop = log.scrollHeight;
  }

  /* During streaming, update only the last bubble: repainting the whole log on
     every token would fight the scroll container and drop frames. */
  function appendToLast(piece, full) {
    const log = $('#tutorLog');
    if (!log) return;
    const last = T.messages[T.messages.length - 1];
    if (!last || last.role !== 'assistant') return;
    last.content = full;
    const nodes = log.querySelectorAll('.msg.bot .bubble');
    let node = nodes[nodes.length - 1];
    if (!node) { paintLog(); return; }
    node.innerHTML = renderText(full);
    node.classList.add('streaming');
    log.scrollTop = log.scrollHeight;
  }

  function suggestions() {
    const st = (CL.ui && CL.ui.State) || {};
    if (!st.circuit) return ['What is a rectifier?'];
    const kinds = (st.circuit.components || []).map((c) => c.type);
    const has = (t) => kinds.indexOf(t) >= 0;
    const out = [];
    /* Ask about the student's own numbers whenever there are any. */
    const nv = (st.reading && st.reading.nodeV) || {};
    const names = Object.keys(nv).filter((n) => n !== 'gnd');
    if (names.length) {
      out.push('Why is ' + names[0] + ' at ' + fmtNum(nv[names[0]]) + ' V?');
    }
    if (has('capacitor') || has('inductor')) {
      out.push('What happens if I raise the frequency?');
      out.push('Why does the output lag the input here?');
    }
    if (has('diode') || has('led') || has('zener')) out.push('Where does the 0.7 V drop come from?');
    if (has('bjt') || has('opamp')) out.push('How is the gain set in this circuit?');
    out.push('Which part wastes the most power, and why?');
    out.push('What would I measure with a multimeter at each node?');
    return out.slice(0, 4);
  }

  function paintSuggestions() {
    const host = $('#tutorSuggest');
    if (!host) return;
    const list = T.messages.length ? [] : suggestions();
    host.innerHTML = list.map((s) => '<button type="button" class="chip">' + esc(s) + '</button>').join('');
    Array.from(host.querySelectorAll('.chip')).forEach((b, i) => {
      b.addEventListener('click', () => { const inp = $('#tutorInput'); inp.value = list[i]; send(); });
    });
  }

  async function send(text) {
    if (T.busy) return;
    const input = $('#tutorInput');
    const q = String(text != null ? text : (input.value || '')).trim();
    if (!q) return;
    if (!CL.ui || !CL.ui.State || !CL.ui.State.circuit) {
      toast('Open a circuit first, then ask'); return;
    }
    /* Own key first; the shared key costs the owner money, so it is spent
       through CL.ui.spendAi, which enforces sign-in and the daily cap. */
    var own = ownKey();
    if (!own && CL.ui && CL.ui.spendAi && CL.ui.spendAi('tutor') === false) {
      settleFooter();
      return;
    }
    T.key = own || (CL.ai && CL.ai.resolveKey ? CL.ai.resolveKey('') : '');
    if (!T.key) {
      $('#tutorKeyRow').hidden = false;
      const ki = $('#tutorKeyInput'); if (ki) ki.focus();
      toast('Add an API key to talk to the tutor'); return;
    }
    settleFooter();

    input.value = '';
    input.style.height = 'auto';
    T.messages.push({ role: 'user', content: q, ts: Date.now() });
    T.messages.push({ role: 'assistant', content: '', ts: Date.now(), streaming: true });
    T.busy = true;
    $('#tutorSend').disabled = true;
    paintLog();
    paintSuggestions();
    syncFromState();

    const ctx = context();
    const history = T.messages.filter((m) => !m.error && !m.streaming).slice(0, -2);
    let got = false;
    try {
      const out = await CL.ai.chat(q, history, ctx, T.key, (piece, full) => {
        got = true;
        appendToLast(piece, full);
      }, T.deep ? 'deep' : 'flash');
      const last = T.messages[T.messages.length - 1];
      last.content = out.text || last.content || '';
      last.streaming = false;
      last.provider = out.provider;
      /* Always repaint once at the end: the streamed bubble still carries the
         .streaming class, so leaving it there leaves a caret blinking forever
         under a finished answer, which reads as "still thinking". */
      paintLog();
    } catch (e) {
      const last = T.messages[T.messages.length - 1];
      last.streaming = false;
      last.error = true;
      last.content = explainFailure(e);
      paintLog();
    } finally {
      T.busy = false;
      const btn = $('#tutorSend'); if (btn) btn.disabled = false;
      persist();
      const log = $('#tutorLog'); if (log) log.scrollTop = log.scrollHeight;
      if (!T.open) {
        T.unread++;
        const dot = $('#tutorDot'); if (dot) dot.hidden = false;
      }
    }
  }

  function explainFailure(e) {
    const msg = String((e && e.message) || e);
    const code = e && e.code;
    if (/^no API key/.test(msg)) return 'No API key set. Paste one above and ask again.';
    if (code === 'SAFETY') return 'The model declined to answer that one. Try rephrasing.';
    if (/\b429\b|quota|rate limit|exhausted/i.test(msg)) return 'The key is over its rate limit right now. Wait a minute and ask again.';
    if (/\b401\b|\b403\b|API key|PERMISSION_DENIED|SERVICE_DISABLED/i.test(msg)) return 'That API key was refused. Press Clear, paste a working key, and try again.';
    if (/network|fetch|Failed to fetch/i.test(msg)) return 'Could not reach the AI service. Check the connection — the simulation itself keeps working offline.';
    if (/no usable Gemini model/i.test(msg)) return 'No model on this key answered for streaming. Try the key\'s Test button in the main panel.';
    return 'The tutor could not answer: ' + msg;
  }

  /* ----------------------------------------------------------- persistence */
  function keyFor() {
    const st = (CL.ui && CL.ui.State) || {};
    return HISTORY_KEY + (CL.store && CL.store.idFor && st.circuit
      ? CL.store.idFor(st.circuit) : 'generic');
  }

  function persist() {
    try {
      const keep = T.messages.filter((m) => !m.error).slice(-30).map((m) => ({ role: m.role, content: m.content, ts: m.ts }));
      localStorage.setItem(keyFor(), JSON.stringify(keep));
    } catch (e) {}
  }

  function restore() {
    try {
      const raw = localStorage.getItem(keyFor());
      T.messages = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(T.messages)) T.messages = [];
    } catch (e) { T.messages = []; }
  }

  /* Called by ui.adoptCircuit (via the cl:circuit event) whenever the open
     circuit changes: save the old conversation, load the new one. */
  function adoptForCircuit(spec) {
    persist();
    T.lastAction = '';
    restore();
    syncFromState();
    if (T.open) { paintLog(); paintSuggestions(); }
    updateKeyState();
  }

  /* Called at boot and after the key row changes. Pure: it must never call
     spendAi, or merely loading the page would open the sign-in sheet. */
  function updateKeyState() {
    const row = $('#tutorKeyRow');
    const has = !!ownKey() || !!(CL.ai && CL.ai.resolveKey && CL.ai.resolveKey(''));
    if (row) row.hidden = has ? true : false;
    settleFooter();
  }

  function toast(m) {
    if (CL.ui && CL.ui.toast) CL.ui.toast(m);
  }

  CL.tutor = {
    boot, open, close, toggle,
    ask: (q) => send(q),
    context, suggestions, renderText,
    get messages() { return T.messages; },
    T
  };
})();
