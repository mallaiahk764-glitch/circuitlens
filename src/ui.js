/* ============================================================================
 * CircuitLens — application shell
 * Photo intake -> recognition -> schematic + 3D + live simulation + curves
 * Global: window.CL
 * ==========================================================================*/
(function () {
  const CL = (window.CL = window.CL || {});
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (m) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

  const State = { photoUrl: '',
    circuit: null,
    title: '',
    topic: '',
    explanation: null,
    reading: null,        // { currents, nodeV }
    cam: { yaw: 0.55, pitch: 0.72, dist: 520, focal: 2.2, panX: 0, panY: 0 },
    spin: true,
    sim: { running: true, t: 0, mode: 'dc', wave: 'sine', freq: 50, amp: 1, userSetWave: false },
    anim: 0,
    key: '',              // optional user-supplied API key
    history: []
  };

  /* ------------------------------ boot ---------------------------------- */
  function boot() {
    try { State.key = localStorage.getItem('cl_key') || ''; } catch (e) {}
    renderLibrary();
    wireEvents();
    startLoop();
    const hash = (location.hash || '').replace('#', '');
    if (hash && CL.library.byId(hash)) loadLibrary(hash);
    else loadLibrary('divider');
    /* Accounts start after the first circuit is painted, so the visitor is
       never looking at an empty page while Firebase negotiates. */
    if (CL.accounts && CL.accounts.boot) setTimeout(() => CL.accounts.boot(), 0);
    paintAiState();
    /* The shared-key line says "sign in", so it must repaint when the student
       does sign in or out. accounts owns that event; listen without coupling. */
    if (CL.auth && CL.auth.onChange) CL.auth.onChange(() => setTimeout(paintAiState, 0));
    /* The tutor needs to exist before the first circuit is adopted, so it can
       receive the cl:circuit event and load that circuit's conversation. */
    if (CL.tutor && CL.tutor.boot) CL.tutor.boot();
  }

  /* --------------------------- photo intake ----------------------------- */
  function wireEvents() {
    const file = $('#file');
    const dz = $('#dropzone');
    dz.addEventListener('click', (e) => {
      /* When a photo is showing, the preview's own buttons handle clicks. */
      if (State.photoUrl) return;
      if (e.target && e.target.closest && e.target.closest('#preview')) return;
      file.click();
    });
    file.addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) handleFile(f);
    });
    ['dragenter', 'dragover'].forEach((ev) =>
      dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach((ev) =>
      dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
    dz.addEventListener('drop', (e) => {
      const f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleFile(f);
    });
    // paste a screenshot
    document.addEventListener('paste', (e) => {
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (const it of items) {
        if (it.type && it.type.startsWith('image/')) {
          const f = it.getAsFile();
          if (f) handleFile(f);
        }
      }
    });
    $('#readBtn').addEventListener('click', () => {
      const t = $('#describe').value.trim();
      if (t) readFromText(t);
    });
    $('#describe').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); $('#readBtn').click(); }
    });
    $('#deepBtn').addEventListener('click', () => deepExplain());
    const keyTest = $('#keyTest');
    if (keyTest) keyTest.addEventListener('click', async () => {
      const k = (CL.ai.cleanKey ? CL.ai.cleanKey($('#keyInput').value) : $('#keyInput').value.trim());
      if (!k) { toast('Paste a key first'); return; }
      State.key = k;
      try { localStorage.setItem('cl_key', k); } catch (e) {}
      const st = $('#status');
      keyTest.disabled = true;
      if (st) st.textContent = 'Testing the key with ' + (CL.ai.providerName ? CL.ai.providerName(CL.ai.providerOf(k)) : 'the provider') + '…';
      try {
        const r = await CL.ai.test(k);
        if (st) st.textContent = 'Key works — ' + r.provider + ' answered' + (r.model ? ' (' + r.model + ')' : '') + '.';
        toast('Key works — ' + r.provider + ' is answering');
      } catch (e) {
        if (st) st.textContent = 'Key test failed: ' + ((e && e.message) || e);
        toast('Key test failed');
      } finally {
        keyTest.disabled = false;
      }
    });

    $('#keyBtn').addEventListener('click', () => {
      const k = (CL.ai.cleanKey ? CL.ai.cleanKey($('#keyInput').value) : $('#keyInput').value.trim());
      const inp = $('#keyInput'); if (inp) inp.value = k;
      State.key = k;
      try { localStorage.setItem('cl_key', k); } catch (e) {}
      if (!k) { toast('Key cleared'); return; }
      const prov = CL.ai.providerOf(k);
      if (!prov) {
        toast('Key saved, but its format is not recognised — use a Gemini key (AIza…)');
        return;
      }
      toast('Saved — ' + CL.ai.providerName(prov) + ' key active on this device');
      $('#keyrow').hidden = false;
      paintAiState();
      if (State.circuit) status('Key active. Upload a photo or describe a circuit.', 'ok');
    });

    const forget = $('#keyForget');
    if (forget) forget.addEventListener('click', () => {
      State.key = '';
      try { localStorage.removeItem('cl_key'); } catch (e) {}
      const inp = $('#keyInput'); if (inp) inp.value = '';
      paintAiState();
      toast(CL.ai.hasDefault() ? 'Back on the shared key' : 'Key removed');
    });
    $$('[data-cam]').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.cam;
      if (a === 'spin') { State.spin = !State.spin; b.classList.toggle('on', State.spin); return; }
      if (a === 'reset') {
        State.cam.yaw = 0.55; State.cam.pitch = 0.72; State.cam.panX = 0; State.cam.panY = 0;
        const svg = $('#view3d'); const r = svg.getBoundingClientRect();
        if (sceneCache) CL.three.autofit(sceneCache, State.cam, r.width || 640, r.height || 460);
        return;
      }
      if (a === 'top') { State.cam.yaw = 0; State.cam.pitch = 1.35; return; }
      if (a === 'front') { State.cam.yaw = 0; State.cam.pitch = 0.05; return; }
    }));
    // 3D drag + wheel
    const svg3 = $('#view3d');
    let drag = null;
    svg3.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY, yaw: State.cam.yaw, pitch: State.cam.pitch };
      State.spin = false;
      $('#spinBtn') && $('#spinBtn').classList.remove('on');
      svg3.setPointerCapture(e.pointerId);
    });
    svg3.addEventListener('pointermove', (e) => {
      if (!drag) return;
      State.cam.yaw = drag.yaw + (e.clientX - drag.x) * 0.008;
      State.cam.pitch = Math.max(-1.4, Math.min(1.45, drag.pitch + (e.clientY - drag.y) * 0.006));
    });
    ['pointerup', 'pointercancel'].forEach((ev) => svg3.addEventListener(ev, () => { drag = null; }));
    svg3.addEventListener('wheel', (e) => {
      e.preventDefault();
      State.cam.focal = Math.max(0.4, Math.min(9, State.cam.focal * (e.deltaY > 0 ? 0.9 : 1.11)));
    }, { passive: false });
    // simulation controls
    $$('[data-wave]').forEach((b) => b.addEventListener('click', () => {
      $$('[data-wave]').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      State.sim.wave = b.dataset.wave;
      State.sim.mode = b.dataset.wave === 'dc' ? 'dc' : 'ac';
      State.sim.userSetWave = true;   /* explicit click: change the source shape */
      applySimSource();
    }));
    $('#freq').addEventListener('input', (e) => {
      State.sim.freq = Math.pow(10, parseFloat(e.target.value));
      $('#freqOut').textContent = CL.schematic.fmtEng(State.sim.freq, 'Hz');
      applySimSource();
    });
    $('#amp').addEventListener('input', (e) => {
      State.sim.amp = parseFloat(e.target.value);
      $('#ampOut').textContent = State.sim.amp.toFixed(2) + '×';
      applySimSource();
    });
    $('#playBtn').addEventListener('click', () => {
      State.sim.running = !State.sim.running;
      $('#playBtn').textContent = State.sim.running ? '❚❚ Pause' : '▶ Run';
    });
  }

  function handleFile(f) {
    if (!/^image\//.test(f.type)) { toast('That file is not an image'); return; }
    if (f.size > 6 * 1024 * 1024) { toast('Image is too large — keep it under 6 MB'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      /* Shrink before it goes anywhere: a 4 MB camera photo becomes ~300 KB,
         which uploads to the model several times faster and is still far more
         resolution than reading a diagram needs. */
      shrinkImage(reader.result, 1600, 0.82).then((dataUrl) => {
        showPreview(dataUrl);
        recognise(dataUrl, '');
      });
    };
    reader.readAsDataURL(f);
  }

  /* Downscale a data URL to fit maxPx on its long edge. Returns the original
     untouched if anything is unavailable (canvas missing, image broken). */
  function shrinkImage(dataUrl, maxPx, quality) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const w = img.width || 0, h = img.height || 0;
        const largest = Math.max(w, h);
        if (!largest || largest <= maxPx) { resolve(dataUrl); return; }
        const k = maxPx / largest;
        const cv = document.createElement('canvas');
        cv.width = Math.round(w * k);
        cv.height = Math.round(h * k);
        const g = cv.getContext('2d');
        if (!g) { resolve(dataUrl); return; }
        g.imageSmoothingQuality = 'high';
        g.drawImage(img, 0, 0, cv.width, cv.height);
        let out = '';
        try { out = cv.toDataURL('image/jpeg', quality); } catch (e) { out = ''; }
        resolve(out || dataUrl);
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  /* Preview keeps two ways out: remove the photo, or swap it for another.
     Both stop a click from bubbling to the dropzone (which opens the picker). */
  function showPreview(dataUrl) {
    const el = $('#preview');
    State.photoUrl = dataUrl;
    el.innerHTML = `<img src="${dataUrl}" alt="uploaded diagram">
      <div class="scanline"></div>
      <div class="pv-bar">
        <button type="button" class="btn tiny pv-replace" id="pvReplace">Replace</button>
        <button type="button" class="btn tiny pv-remove" id="pvRemove" aria-label="Remove photo">✕ Remove</button>
      </div>`;
    el.classList.add('has');
    const dzEl = $('#dropzone'); if (dzEl) dzEl.classList.add('has-photo');
    const rm = $('#pvRemove');
    if (rm) rm.addEventListener('click', (e) => { e.stopPropagation(); clearPhoto(); });
    const rp = $('#pvReplace');
    if (rp) rp.addEventListener('click', (e) => { e.stopPropagation(); $('#file').click(); });
  }

  /* Put the dropzone back the way it was. */
  function clearPhoto() {
    const el = $('#preview');
    if (el) { el.innerHTML = ''; el.classList.remove('has'); }
    const dzEl = $('#dropzone'); if (dzEl) dzEl.classList.remove('has-photo');
    State.photoUrl = '';
    const f = $('#file'); if (f) f.value = '';
    status('Photo removed — choose another, or pick a circuit from the library', 'ok');
    toast('Photo removed');
  }

  /* ------------------------- who may spend AI? --------------------------
   * Rules, in order:
   *   - a student with their OWN key can use AI, even signed out;
   *   - the shared key needs a Firebase-authenticated identity and a daily
   *     allowance. A device-local profile is not an identity the server can
   *     verify, so it must not unlock shared quota.
   * This browser keeps a friendly remaining-count display, but the shared-key
   * API independently verifies Firebase identity and atomically enforces the
   * same daily limit plus a per-minute burst limit in Firestore.
   */
  const CAP_KEY = 'cl_ai_day';
  const CAP_PER_DAY = 40;

  function usingDefaultKey() {
    if (!CL.ai || !CL.ai.resolveKey) return false;
    const resolved = CL.ai.resolveKey(State.key);
    return CL.ai.isSharedKey ? CL.ai.isSharedKey(resolved) :
      (!State.key && !!(CL.ai.hasDefault && CL.ai.hasDefault()));
  }

  function signedIn() {
    /* Only a Firebase identity is suitable for a shared-key gate. Local
       email/password profiles live in localStorage and can be invented or
       reset by anyone in this browser; treating their `local:<email>` uid as
       proof of identity made shared usage trivially self-authorisable. */
    const fromAuth = CL.auth && typeof CL.auth.state === 'function' ? CL.auth.state() : null;
    const user = fromAuth && fromAuth.user;
    return !!(fromAuth && fromAuth.configured && user && user.uid && user.emailVerified === true &&
      !user.local && !String(user.uid).startsWith('local:'));
  }

  function today() { return new Date().toISOString().slice(0, 10); }

  function capRead() {
    try {
      const raw = JSON.parse(localStorage.getItem(CAP_KEY) || '{}');
      return raw && raw.day === today() ? raw : { day: today(), used: 0 };
    } catch (e) { return { day: today(), used: 0 }; }
  }

  function capLeft() {
    const c = capRead();
    const used = Number(c.used);
    return Math.max(0, CAP_PER_DAY - (Number.isFinite(used) && used > 0 ? used : 0));
  }

  function recordSharedQuota(quota) {
    const remaining = Number(quota && quota.dailyRemaining);
    if (!Number.isFinite(remaining)) return;
    const left = Math.max(0, Math.min(CAP_PER_DAY, Math.floor(remaining)));
    try { localStorage.setItem(CAP_KEY, JSON.stringify({ day: today(), used: CAP_PER_DAY - left })); } catch (e) {}
    paintAiState();
  }

  /* Why the shared key cannot be spent right now, or '' when it can.
     PURE: no UI, no counters. Reading the answer must never open a dialog —
     the tutor asks this at boot just to word its empty state, and an earlier
     version called spendAi() there, which threw the sign-in sheet open on
     top of the simulator the moment the page loaded. */
  function aiBlocked() {
    if (!usingDefaultKey()) return '';
    if (!signedIn()) return 'signin';
    if (capLeft() <= 0) return 'cap';
    return '';
  }

  /* Called only when the built-in key will actually be spent. Returns true
     when the call may proceed; otherwise it has already told the student
     exactly what to do next. */
  function spendAi(action) {
    const why = aiBlocked();
    if (!why) {
      if (!usingDefaultKey()) return true;       /* their key, their quota */
      const c = capRead();
      c.used = (c.used || 0) + 1;
      try { localStorage.setItem(CAP_KEY, JSON.stringify(c)); } catch (e) {}
      console.log('[AI] ' + action + ' — shared key use ' + c.used + '/' + CAP_PER_DAY + ' today');
      return true;
    }
    if (why === 'signin') {
      status('Sign in to use the shared AI key — or add your own key to skip this', 'warn');
      toast('AI needs an account, or paste your own key');
      if (CL.accounts && CL.accounts.openSheet) CL.accounts.openSheet('signin');
      return false;
    }
    status('Today’s ' + CAP_PER_DAY + ' shared AI uses are gone. Add your own key for unlimited use.', 'warn');
    toast('Daily limit reached — paste your own key to continue');
    openKeyRow();
    return false;
  }

  /* --------------------------- recognition ------------------------------ */
  /* The deployed site has no server, so the browser calls the model directly.
   * The student's own key wins; otherwise the built-in key is used, which
   * needs an account (spendAi decides). No key at all -> the library. */
  async function recognise(dataUrl, hint) {
    if (!State.key && !spendAi('photo')) { offlineFallback(hint); return; }
    if (!CL.ai.resolveKey(State.key)) {
      status('Add your Google Gemini key above to read photos', 'warn');
      toast('“Use my key” → paste a Gemini key → Save');
      openKeyRow();
      offlineFallback(hint);
      return;
    }
    const beat = heartbeat('Reading the diagram with ' +
      CL.ai.providerName(CL.ai.providerOf(State.key)));
    setBusy(true);
    try {
      const j = await CL.ai.read(dataUrl, hint, State.key);
      beat.stop();
      adoptCircuit(j.circuit, j.title, j.topic, j.explanation, 'read from your photo');
      status('Recognised ' + j.title + ' — ' + j.circuit.components.length +
        ' parts in ' + elapsed().toFixed(1) + ' s', 'ok');
      toast('Built ' + j.circuit.components.length + ' parts — scroll down to simulate');
    } catch (e) {
      beat.stop();
      const msg = String(e.message || e);
      const tried = (e && e.tried) || [];
      if (/401|403|API key|API_KEY|invalid|PERMISSION_DENIED|SERVICE_DISABLED|not enabled/i.test(msg)) {
        status('That key was rejected — check it and Save again', 'warn');
        openKeyRow();
      } else if (/404|is not found|is not supported|no usable Gemini model/i.test(msg) && tried.length) {
        status('Could not read the photo: no Gemini model on this key answered (tried ' +
          tried.slice(0, 4).join(', ') + (tried.length > 4 ? '…' : '') +
          '). Press Test to see the exact reason.', 'warn');
        openKeyRow();
      } else {
        reportAiFailure(e, hint);
      }
      offlineFallback(hint);
    } finally {
      setBusy(false);
    }
  }

  /* A typed description: library first (instant), then the AI, then ask. */
  async function readFromText(text) {
    const hit = CL.library.match(text);
    if (hit) { loadLibrary(hit.id); status('Matched “' + hit.title + '” from the library', 'ok'); return; }
    if (!CL.ai.resolveKey(State.key)) {
      status('No library match. Add a Google Gemini key to build it with AI.', 'warn');
      openKeyRow();
      return;
    }
    if (!State.key && !spendAi('describe')) return;
    const usingKey = CL.ai.resolveKey(State.key);
    const beat = heartbeat('Asking ' + CL.ai.providerName(CL.ai.providerOf(usingKey)) +
      (usingKey === State.key ? ' to build it' : ' to build it (shared key)'));
    setBusy(true);
    try {
      const j = await CL.ai.generate(text, State.key);
      beat.stop();
      adoptCircuit(j.circuit, j.title, j.topic, j.explanation, 'built from your description');
      status('Built ' + j.title + ' (' + j.circuit.components.length + ' parts) in ' + elapsed().toFixed(1) + ' s', 'ok');
    } catch (e) {
      beat.stop();
      reportAiFailure(e, text);
    } finally {
      setBusy(false);
    }
  }

  /* One place that decides what to tell the student when a model reply is
     unusable. A bare "the model did not return a circuit" is true, unhelpful
     and reads like the app is broken; every branch here ends in something the
     person can actually do next. */
  function reportAiFailure(e, hintText) {
    const msg = String((e && e.message) || e);
    const code = e && e.code;
    let line = msg;
    let extra = '';

    if (code === 'MAX_TOKENS') {
      line = 'The diagram was too big for one pass — the answer was cut off.';
      extra = 'Try a tighter crop of just the circuit, or type its name instead.';
    } else if (code === 'NO_CIRCUIT') {
      const near = hintText ? CL.library.match(hintText) : null;
      line = 'The model answered, but not with a circuit I can simulate.';
      extra = near ? 'Did you mean “' + near.title + '” from the library?' : 'Try a tighter crop, or describe it in words.';
    } else if (/429|quota|rate limit/i.test(msg)) {
      line = 'The AI key is over its quota or rate limit right now.';
      extra = 'Wait a minute and press Find again, or use the library below.';
    } else if (/401|403|API key|PERMISSION_DENIED|SERVICE_DISABLED/i.test(msg)) {
      line = 'That AI key was refused.';
      extra = 'Press Test next to the key, or paste a working Gemini key.';
      openKeyRow();
    } else if (/network|fetch|Failed to fetch/i.test(msg)) {
      line = 'Could not reach the AI service.';
      extra = 'Check the connection and try again — the library below works offline.';
    }

    status(line + (extra ? ' ' + extra : ''), 'warn');
    toast(line);
    /* Never leave the student with an empty screen: fall back to the closest
       library circuit when one is a plausible match. */
    if (hintText && !State.circuit) {
      const near = CL.library.match(hintText);
      if (near) { loadLibrary(near.id); status('Showing “' + near.title + '” from the library instead', 'ok'); }
    }
  }

  function openKeyRow() {
    const row = $('#keyrow');
    if (!row) return;
    row.hidden = false;
    const inp = $('#keyInput');
    if (inp) { if (State.key) inp.value = State.key; inp.focus(); }
  }

  function offlineFallback(hint, why) {
    const hit = CL.library.match(hint || '');
    if (hit && !State.circuit) loadLibrary(hit.id);
  }

  function loadLibrary(id) {
    const item = CL.library.byId(id);
    if (!item) return;
    adoptCircuit(item.circuit, item.title, item.topic, item.explanation, 'from the built-in library');
    if (State.photoUrl) clearPhoto();
  }

  /* --------------------------- adopt + render --------------------------- */
  function adoptCircuit(circuit, title, topic, explanation, source) {
    if (!circuit || !circuit.components || !circuit.components.length) {
      toast('That did not produce a usable circuit');
      return;
    }
    State.circuit = circuit;
    State.title = title || 'Circuit';
    State.topic = topic || '';
    State.explanation = explanation || null;
    State.source = source || '';
    State.cam = { yaw: 0.55, pitch: 0.72, dist: 520, focal: 2.2, panX: 0, panY: 0 };
    history.replaceState(null, '', '#' + (CL.library.byId(circuit.id) ? circuit.id : slug(title)));

    /* Paint in the order a student reads: title and schematic appear at once,
       then the solver-backed panes and the curves on the next frame. Waiting
       for every pane before showing anything made the page look frozen for the
       length of the slowest chart. */
    $('#result').classList.add('has');
    $('#resultTitle').textContent = State.title;
    $('#resultTopic').textContent = (State.topic ? State.topic + ' · ' : '') + (source || '');
    document.body.classList.add('has-result');
    drawSchematic();

    const rest = () => {
      drawReadings();
      drawExplanation();
      drawTable();
      refresh3D(true);
      drawCorrector();
      /* Charts last: a transfer sweep is the one pane that costs real time. */
      requestAnimationFrame(() => { drawCharts(); });
    };
    requestAnimationFrame(rest);

    /* Every circuit that reaches the screen is remembered — that is what makes
       a repeat visit instant. Silent for built-in library entries. */
    autoSave(circuit, title, topic, explanation, source);

    /* Tell the tutor which circuit is open; it swaps to that circuit's own
       conversation instead of answering about the previous one. */
    try {
      window.dispatchEvent(new CustomEvent('cl:circuit', {
        detail: { circuit, title: title || '', topic: topic || '', source: source || '' }
      }));
    } catch (e) {}
  }

  /* Persistence hook. Kept out of adoptCircuit's callers so there is exactly
     one write path, and the photo's thumbnail travels with the record. */
  function autoSave(circuit, title, topic, explanation, source) {
    if (!CL.accounts || !CL.accounts.saveCircuit) return;
    const fromLibrary = (source || '').indexOf('library') >= 0;
    CL.accounts.saveCircuit({
      circuit, title, topic, explanation, source,
      image: source === 'read from your photo' ? State.photoUrl : ''
    }, { silent: fromLibrary });
    if (CL.accounts.renderLibraryChips) CL.accounts.renderLibraryChips();
  }

  function slug(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  }

  function drawSchematic() {
    const out = CL.schematic.render(State.circuit, {});
    $('#schematic').innerHTML = out.svg;
    // clicking a component highlights its row in the table
    $$('#schematic [data-id]').forEach((g) => {
      g.style.cursor = 'pointer';
      g.addEventListener('click', () => {
        $$('#table tr').forEach((tr) => tr.classList.remove('hi'));
        const tr = $('#table tr[data-id="' + g.dataset.id + '"]');
        if (tr) { tr.classList.add('hi'); tr.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
      });
    });
  }

  /* A one-click path from "that number looks odd" to asking about it. The
     question is pre-filled with the student's real value, so the tutor answers
     about THIS circuit rather than in the abstract. */
  function askChip(question) {
    return `<button class="rd-ask" type="button" data-ask="${esc(question)}"` +
      ` title="Ask the tutor about this">?</button>`;
  }

  function wireAskChips(root) {
    if (!root) return;
    Array.from(root.querySelectorAll('[data-ask]')).forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!CL.tutor) return;
        CL.tutor.open();
        setTimeout(() => CL.tutor.ask(b.getAttribute('data-ask')), 260);
      });
    });
  }

  function paintEnergised() {
    if (!State.reading) return;
    const cur = State.reading.currents || {};
    $$('#schematic [data-id]').forEach((g) => {
      const id = g.dataset.id;
      const i = Math.abs(cur[id] || 0);
      const c = (State.circuit.components || []).find((k) => k.id === id);
      let heat = 0;
      if (c && (c.type === 'led')) heat = Math.min(i / 0.02, 1);
      else if (c && c.type === 'bulb') heat = Math.min(i / 0.05, 1);
      else heat = Math.min(i / 0.05, 1) * 0.55;
      if (heat > 0.02) {
        g.style.filter = `drop-shadow(0 0 ${(2 + heat * 12).toFixed(1)}px rgba(255,${Math.round(190 - heat * 110)},80,${(heat * 0.95).toFixed(2)}))`;
      } else {
        g.style.filter = '';
      }
    });
  }

  function drawReadings() {
    const op = CL.solver.op(State.circuit);
    if (!op || !op.ok) {
      $('#readings').innerHTML = `<div class="rd warn">The solver could not find an operating point for this diagram. Check that every part forms a closed path back to ground.</div>`;
      State.reading = null;
      return;
    }
    const live = annotateAc(op);
    if (!live) {
      State.reading = op;
      renderReadingCards(op);
      State.steady = null;
      drawTable();
      return;
    }
    /* A driven circuit must never be reported as a t=0 snapshot: a square or
       sine source sits at 0 V at t=0, so every current and every power in the
       table came out as 0 mA / 0 µW while the node cards showed hundreds of
       volts. Hand the transient's own operating point to the table instead. */
    State.reading = live.op;
    State.steady = live;
    let html = '';
    for (const [n, v] of live.nodes) {
      html += `<div class="rd"><span class="rd-n">${esc(n)}</span>
        <span class="rd-v">${fmtV(v)}</span><span class="rd-n">peak</span>
        ${askChip('V(' + n + ') reads ' + fmtV(v) + ' at peak — why?')}</div>`;
    }
    for (const [id, p] of live.powers) {
      html += `<div class="rd small"><span class="rd-n">P(${esc(id)})</span>
        <span class="rd-v">${fmtW(p)}</span></div>`;
    }
    html += scrReadingMarkup(live.op);
    $('#readings').innerHTML = html;
    wireAskChips($('#readings'));
    paintEnergised();
  }

  /* For a driven circuit (sine/square source) the DC operating point sits at
   * t=0, which is 0 V for a sine — everything reads zero and looks broken.
   * Run one transient period at steady state and report the peaks instead. */
  function annotateAc(op) {
    const comps = State.circuit.components || [];
    const src = comps.find((c) => (c.type === 'vsource' || c.type === 'isource') &&
      c.wave && c.wave !== 'dc');
    if (!src) return null;
    const f = Math.abs(src.freq || 50) || 50;
    const period = 1 / f;
    let tr;
    try { tr = CL.solver.tran(State.circuit, period * 4, period / 900); } catch (e) { return null; }
    if (!tr || !tr.ok || !tr.t || tr.t.length < 10) return null;
    const n = tr.t.length, from = Math.floor(n * 0.75);   // last quarter = settled
    const nodes = [];
    for (const nm of (tr.nodes || [])) {
      const a = tr.traces[nm];
      if (!a) continue;
      let mx = -Infinity, mn = Infinity;
      for (let i = from; i < n; i++) { if (a[i] > mx) mx = a[i]; if (a[i] < mn) mn = a[i]; }
      if (!isFinite(mx)) continue;
      nodes.push([nm, Math.max(Math.abs(mx), Math.abs(mn))]);
    }
    nodes.sort((x, y) => y[1] - x[1]);
    const powers = [];
    for (const id in (tr.cur || {})) {
      const a = tr.cur[id];
      if (!a || /:rs$/.test(id)) continue;
      let mx = 0;
      for (let i = from; i < n; i++) { const v = Math.abs(a[i]); if (v > mx) mx = v; }
      const comp = comps.find((c) => c.id === id.replace(/:.*$/, ''));
      if (!comp || comp.type === 'vsource' || comp.type === 'isource') continue;
      const ref = comp.value !== undefined ? Math.abs(comp.value) : (comp.vbr ? Math.abs(comp.vbr) : 1);
      powers.push([id, mx * mx * (comp.type === 'resistor' || comp.type === 'pot' ? ref : 0.7 * ref)]);
    }
    /* currents and powers at the same instant the node peaks were measured */
    const currents = {};
    for (const id in (tr.cur || {})) {
      const a = tr.cur[id];
      if (!a) continue;
      let mx = 0;
      for (let i = from; i < n; i++) { const v = Math.abs(a[i]); if (v > mx) mx = v; }
      currents[id.replace(/:rs$/, '')] = mx;
    }
    /* Peak magnitudes are useful in the table, but directions and KCL must
       come from one simultaneous transient sample. Pick the last-quarter
       sample with the greatest total branch activity and retain its signed
       currents separately for the flow animation. */
    let sampleIndex = from, bestActivity = -1;
    const branchAt = (c) => (tr.curOrig && tr.curOrig[c.id]) || (tr.cur && tr.cur[c.id]);
    for (let i = from; i < n; i++) {
      let activity = 0;
      for (const c of comps) {
        const a = branchAt(c);
        if (a) activity += Math.abs(a[i] || 0);
        if (c.type === 'scr') {
          const ig = tr.cur && tr.cur[c.id + ':ig'];
          if (ig) activity += Math.abs(ig[i] || 0);
        }
      }
      if (activity > bestActivity) { bestActivity = activity; sampleIndex = i; }
    }
    const directionCurrents = {}, directionGateCurrents = {};
    for (const c of comps) {
      const a = branchAt(c);
      if (a) directionCurrents[c.id] = a[sampleIndex] || 0;
      if (c.type === 'scr') {
        const ig = tr.cur && tr.cur[c.id + ':ig'];
        if (ig) directionGateCurrents[c.id] = ig[sampleIndex] || 0;
      }
    }
    const power = {}, gateCurrents = {}, scrOn = {};
    for (const c of comps) {
      if (c.type === 'scr') {
        const ig = tr.cur && tr.cur[c.id + ':ig'];
        let peakGate = 0;
        if (ig) for (let i = from; i < n; i++) peakGate = Math.max(peakGate, Math.abs(ig[i]));
        gateCurrents[c.id] = peakGate;
        const states = tr.scrOn && tr.scrOn[c.id];
        scrOn[c.id] = !!(states && states[sampleIndex]);
      }
      const fromNode = c.type === 'scr' ? ((c.pins || {}).anode || (c.pins || {}).a || c.anode || c.a) : c.from;
      const toNode = c.type === 'scr' ? ((c.pins || {}).cathode || (c.pins || {}).k || c.cathode || c.k) : c.to;
      if (!fromNode || !toNode) continue;
      const i = currents[c.id];
      const v = tr.traces && (c.type === 'resistor')
        ? Math.abs((tr.traces[fromNode] ? tr.traces[fromNode][n - 1] : 0) - (tr.traces[toNode] ? tr.traces[toNode][n - 1] : 0))
        : 0;
      if (i !== undefined) {
        const volts = c.type === 'scr'
          ? (op.nodeV[fromNode] || 0) - (op.nodeV[toNode] || 0)
          : (op.nodeV[fromNode] || 0);
        power[c.id] = c.type === 'resistor' ? i * i * Math.abs(c.value || 0) : Math.abs(i * volts);
      }
    }
    powers.sort((x, y) => y[1] - x[1]);
    /* nodeV must come from the SAME transient sample as `currents`. Copying
       the DC op's nodeV was silently mixing two solutions: a sine source sits
       at 0 V at t=0, so the voltages were all zero while the currents were the
       transient's real amplitudes (or the reverse), and the solver believed
       whichever it read last. Everything the 3D view and the table show now
       comes from one sample. */
    const peakV = {};
    for (const nm of (tr.nodes || [])) {
      const a = tr.traces[nm];
      if (!a) continue;
      let mx = 0;
      for (let i = from; i < n; i++) { const v = Math.abs(a[i]); if (v > mx) mx = v; }
      peakV[nm] = mx;
    }
    const steadyOp = {
      ok: true,
      nodeV: Object.assign({}, op.nodeV, peakV),
      /* Keep peak magnitudes for the readings/table. The board and flow story
         use the separately retained signed values from one simultaneous sample
         so KCL and arrow directions remain physically consistent. */
      currents: Object.assign({}, op.currents, currents),
      gateCurrents: Object.assign({}, op.gateCurrents || {}, gateCurrents),
      directionCurrents,
      directionGateCurrents,
      sampleIndex,
      scrOn: Object.assign({}, op.scrOn || {}, scrOn),
      power: Object.assign({}, op.power, power),
      steady: true,
      peak: true
    };
    return { op: steadyOp, nodes: nodes.slice(0, 4), powers: powers.slice(0, 2) };
  }

  function renderReadingCards(op) {
    const entries = Object.entries(op.nodeV)
      .filter(([n]) => !/^(gnd|0)$/i.test(n))
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
      .slice(0, 4);
    let html = '';
    for (const [n, v] of entries) {
      html += `<div class="rd"><span class="rd-n">${esc(n)}</span>
        <span class="rd-v">${fmtV(v)}</span>
        ${askChip('V(' + n + ') is ' + fmtV(v) + ' — why?')}</div>`;
    }
    const powers = Object.entries(op.power || {}).sort((a, b) => b[1] - a[1]).slice(0, 2);
    for (const [id, p] of powers) {
      const comp = (State.circuit.components || []).find((c) => c.id === id);
      if (!comp || comp.type === 'vsource') continue;
      html += `<div class="rd small"><span class="rd-n">P(${esc(id)})</span>
        <span class="rd-v">${fmtW(p)}</span>
        ${askChip('Why does ' + id + ' dissipate ' + fmtW(p) + '?')}</div>`;
    }
    html += scrReadingMarkup(op);
    $('#readings').innerHTML = html;
    wireAskChips($('#readings'));
    paintEnergised();
  }

  function scrReadingMarkup(op) {
    let html = '';
    for (const c of (State.circuit && State.circuit.components) || []) {
      if (c.type !== 'scr') continue;
      const gate = (op.gateCurrents && op.gateCurrents[c.id]) || 0;
      const on = !!(op.scrOn && op.scrOn[c.id]);
      const label = op.peak ? '|IG| peak' : 'IG';
      html += `<div class="rd small scr-reading" data-scr-reading="${esc(c.id)}">
        <span class="rd-n">${label}(${esc(c.id)})</span>
        <span class="rd-v">${fmtI(gate)}</span>
        <span class="rd-n">${on ? 'latched ON' : 'blocking'}</span>
        ${askChip(`${c.id} gate current is ${fmtI(gate)}; it is ${on ? 'latched on' : 'blocking'}. Why?`)}</div>`;
    }
    return html;
  }

  function drawCharts() {
    const host = $('#charts');
    host.innerHTML = '';
    const plan = CL.analyses.plan(State.circuit);
    let n = 0;
    for (const p of plan) {
      let r = null;
      try { r = p.fn(State.circuit); } catch (e) { r = null; }
      if (!r || !r.series || !r.series.length) continue;
      n++;
      const fig = document.createElement('figure');
      fig.className = 'card chart';
      const svg = CL.plot.plot(r.series, {
        xLabel: r.xLabel, yLabel: r.yLabel, title: '',
        logX: r.logX, logY: r.logY, annotate: r.annotate
      });
      fig.innerHTML = `
        <div class="chart-head">
          <h3>${esc(r.title)}</h3>
          <button class="btn tiny" data-dl="${esc(p.id)}" title="Download this graph as PNG">PNG</button>
        </div>
        <div class="chart-body">${svg}</div>
        <figcaption>${esc(r.note || '')}</figcaption>`;
      host.appendChild(fig);
      const dl = fig.querySelector('[data-dl]');
      dl.addEventListener('click', () => downloadSvgAsPng(fig.querySelector('svg'), slug(r.title) + '.png', '#0b1119'));
    }
    if (!n) host.innerHTML = `<div class="empty">No characteristic curve applies to this particular diagram.</div>`;
  }

  /* The prose is written by a model; the schematic is solved by us. When the
     two disagree the student is left reading a sentence that describes a
     different circuit — "a 5 V DC source ... a 10 mA current source" printed
     directly above a 10 V square source and a 10 A source. Reconcile the text
     against the netlist before it is shown. */
  const fmtEng = (v, u) => (CL.schematic && CL.schematic.fmtEng ? CL.schematic.fmtEng(v, u) : v + u);

  function reconcileExplanation(e) {
    if (!e) return e;
    const comps = (State.circuit && State.circuit.components) || [];
    const src = comps.find((c) => c.type === 'vsource' || c.type === 'isource');
    if (!src) return e;

    const isV = src.type === 'vsource';
    const mag = Math.abs(src.value !== undefined ? src.value : src.amp) || 0;
    const wave = (src.wave || 'dc');
    const truth = `${fmtEng(mag, isV ? 'V' : 'A')} ${wave === 'dc' ? 'DC' : wave + ' ' + fmtEng(src.freq || 50, 'Hz')}`;

    /* a sentence claiming a different magnitude or waveform is a lie about the
       circuit on screen; drop those sentences rather than rewrite them */
    const conflicts = (text) => {
      const t = String(text || '');
      const numbers = t.match(/(\d+(?:\.\d+)?)\s*(k|M)?\s*(V|A|mA|V DC|amp|volt)/gi) || [];
      for (const m of numbers) {
        const n = parseFloat(m);
        if (!isFinite(n)) continue;
        if (Math.abs(n - mag) / Math.max(mag, 1e-12) > 0.02) return true;   // wrong magnitude
      }
      if (/square/i.test(t) && wave !== 'square') return true;
      if (/sine|sinusoid/i.test(t) && wave !== 'sine') return true;
      if (/\bDC\b/.test(t) && wave !== 'dc' && /source/i.test(t)) return true;
      return false;
    };

    const out = Object.assign({}, e);
    if (Array.isArray(e.working)) {
      const kept = e.working.filter((line) => !conflicts(line));
      if (kept.length !== e.working.length) {
        out.working = kept;
        out.reconciled = true;
      }
    }
    if (!out.working || !out.working.length) {
      /* everything contradicted the netlist: replace it with the truth */
      const others = comps.filter((c) => c !== src);
      out.working = [
        `The ${isV ? 'voltage' : 'current'} source ${src.id} drives the circuit with ${truth}.`,
        others.length
          ? `Its ${others.length} other part${others.length > 1 ? 's' : ''} form the network it works into: ${others.map((c) => c.id).join(', ')}.`
          : 'It is the only part in the loop.',
        'Every reading below comes from solving that network, not from the photo caption.'
      ];
      out.reconciled = true;
    }
    return out;
  }

  function drawExplanation() {
    const e = reconcileExplanation(State.explanation);
    const host = $('#explain');
    if (!e) {
      host.innerHTML = `<div class="empty">Use the <b>Explain deeper</b> button to generate a step-by-step walkthrough.</div>`;
      return;
    }
    let html = '';
    if (e.working && e.working.length) {
      html += `<ol class="steps">${e.working.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`;
    }
    if (e.analogy) html += `<div class="analogy"><b>Think of it like this:</b> ${esc(e.analogy)}</div>`;
    if (e.keyPoints && e.keyPoints.length) {
      html += `<h4>Remember</h4><ul class="kp">${e.keyPoints.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>`;
    }
    if (e.equations && e.equations.length) {
      html += `<h4>Key formulas</h4><div class="eqs">${e.equations.map((s) => `<code>${esc(s)}</code>`).join('')}</div>`;
    }
    if (e.examTip) html += `<div class="tip"><b>Exam tip:</b> ${esc(e.examTip)}</div>`;
    host.innerHTML = html;
    const srcEl = $('#explainSrc');
    if (srcEl) {
      srcEl.textContent = (State.source ? State.source : 'step by step') +
        (e && e.reconciled ? ' \u2014 corrected to match the schematic' : '');
    }
  }

  function drawTable() {
    const comps = State.circuit.components || [];
    const cur = (State.reading && State.reading.currents) || {};
    const pw = (State.reading && State.reading.power) || {};
    let html = `<thead><tr><th>Ref</th><th>Part</th><th>Value</th><th>Current</th><th>Power</th></tr></thead><tbody>`;
    for (const c of comps) {
      const i = cur[c.id];
      html += `<tr data-id="${esc(c.id)}">
        <td class="mono">${esc(c.id)}</td>
        <td>${esc(kindName(c.type))}</td>
        <td class="mono">${esc(CL.schematic.valueLabel(c) || '—')}</td>
        <td class="mono">${i === undefined ? '—' : fmtI(i)}</td>
        <td class="mono">${pw[c.id] === undefined ? '—' : fmtW(pw[c.id])}</td>
      </tr>`;
    }
    html += '</tbody>';
    $('#table').innerHTML = html;
  }

  function kindName(t) {
    return ({
      resistor: 'Resistor', capacitor: 'Capacitor', inductor: 'Inductor',
      diode: 'Diode', led: 'LED', zener: 'Zener diode', scr: 'SCR / thyristor', bjt: 'Transistor',
      opamp: 'Op-amp', vsource: 'Voltage source', isource: 'Current source',
      switch: 'Switch', bulb: 'Lamp', pot: 'Potentiometer'
    })[t] || t;
  }

  /* -------------------------- live simulation --------------------------- */
  let sceneCache = null;
  function refresh3D(rebuild) {
    const svg = $('#view3d');
    if (!svg || !State.circuit) return;
    const layout = CL.schematic.chooseLayout(State.circuit, {});   /* PCB layout */
    sceneCache = CL.three.buildScene(State.circuit, layout, State.reading);
    /* Tell the student the truth about what they are looking at: if the netlist
       does not balance, the animation would be fiction, so we say so. */
    const legend = $('#flowLegend'), info = $('#flowInfo');
    if (legend) {
      legend.hidden = !(sceneCache && sceneCache.flows && sceneCache.flows.length);
      if (info && sceneCache) {
        const bad = (sceneCache.kclResidual || 0) > 1e-6;
        info.textContent = bad
          ? 'this netlist does not balance — currents shown per part only'
          : 'currents solved from your values · arrow side is −, tip is +';
        info.className = 'fl-info' + (bad ? ' fl-warn' : '');
        if (!bad && CL.flow && CL.flow.story && window.__clShowStory !== false) {
          const cur = (State.reading && (State.reading.directionCurrents || State.reading.currents)) || {};
          const rows = CL.flow.story(State.circuit, cur, sceneCache.ground || 'gnd');
          if (rows.length) info.textContent = rows.join(' ');
        }
      }
    }
    const r = svg.getBoundingClientRect();
    CL.three.autofit(sceneCache, State.cam, r.width || 640, r.height || 460);
    svg.setAttribute('viewBox', '0 0 640 460');
  }

  function applySimSource() {
    if (!State.circuit) return;
    const src = (State.circuit.components || []).find((c) => c.type === 'vsource');
    if (!src) return;
    /* A source copied straight off a textbook page ("5 V", cells, a battery
       symbol) is DC. It must never be silently turned into a 50 Hz sine just
       because the simulator happens to be in AC mode — students then see a
       waveform and currents the book never mentioned. Only a source that is
       already AC, or one the student explicitly switches, changes shape. */
    const base = Math.abs(src.value !== undefined ? src.value : src.amp) || 5;
    const alreadyAc = src.wave && src.wave !== 'dc';
    if (State.sim.mode === 'ac' && (alreadyAc || State.sim.userSetWave)) {
      src.wave = State.sim.wave || 'sine';
      src.freq = src.freq || State.sim.freq || 50;
      src.amp = base;
      src.offset = 0;
    } else {
      src.wave = 'dc';
      src.value = base;
      src.offset = src.offset || 0;
    }
    if (State.reading && State.reading.sources) {
      const r = State.reading.sources.find((x) => x.id === src.id);
      src._isAc = !!(r && r.wave && r.wave !== 'dc');
    }
    const op = CL.solver.op(State.circuit);
    if (op && op.ok) { State.reading = op; }
    drawReadings();
    drawTable();
    sceneCache = null;
  }

  function startLoop() {
    const svg = $('#view3d');
    let last = performance.now();
    function frame(now) {
      const dt = Math.min(now - last, 60);
      last = now;
      if (State.spin) State.cam.yaw += dt * 0.00022;
      if (svg && sceneCache) {
        // animated current: recompute readings on a slow cadence when running
        if (State.sim.running) {
          State.sim.t += dt / 1000;
        }
        const rr = svg.getBoundingClientRect();
        CL.three.render(svg, sceneCache, State.cam, rr.width || 640, rr.height || 460, now);
        drawWave(now);
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  /* Live waveform strip: the real transient from the solver, scrolling.
     This is the actual node waveform, not a drawn sine. */
  let waveCache = { key: '', t: null, traces: null, node: '' };

  function buildWave() {
    if (!State.circuit) return null;
    const src = (State.circuit.components || []).find((c) => c.type === 'vsource');
    if (!src) return null;
    const f = Math.max(num(State.sim.freq, src.freq || 50), 0.1);
    const key = State.title + '|' + f + '|' + (State.sim.wave || '') + '|' + (src.amp || src.value);
    if (waveCache.key === key) return waveCache;

    const c2 = JSON.parse(JSON.stringify(State.circuit));
    const s2 = c2.components.find((c) => c.id === src.id);
    const amp = Math.abs(src.amp || src.value || 5);
    if (State.sim.mode === 'ac') {
      s2.wave = State.sim.wave === 'square' ? 'square' : 'sine';
      s2.amp = amp; s2.freq = f;
    } else {
      s2.wave = 'pulse'; s2.amp = amp; s2.freq = f; s2.duty = 0.5;
    }
    const T = Math.min(2 / f, 0.5);
    const step = Math.min(T / 320, 2e-4);
    const out = CL.analyses.pickOutputNode(c2);
    let tr = null;
    try { tr = CL.solver.tran(c2, T, step); } catch (e) { tr = null; }
    waveCache = {
      key, t: tr && tr.ok ? tr.t : null, traces: tr && tr.ok ? tr.traces : null,
      node: out, inputNode: src.from
    };
    return waveCache;
  }
  function num(v, d) { const x = parseFloat(v); return isFinite(x) ? x : d; }

  function drawWave(now) {
    const el = $('#waveform');
    if (!el || !State.circuit) return;
    const w = buildWave();
    if (!w || !w.traces) { el.innerHTML = ''; return; }
    const W = 420, Hh = 56, n = w.t.length;
    const inTr = w.traces[w.inputNode];
    const outTr = w.node ? w.traces[w.node] : null;
    let lo = 0, hi = 0;
    for (const tr of [inTr, outTr]) {
      if (!tr) continue;
      for (const v of tr) { if (v < lo) lo = v; if (v > hi) hi = v; }
    }
    if (hi - lo < 1e-6) { hi = lo + 1; }
    const yOf = (v) => Hh - 6 - ((v - lo) / (hi - lo)) * (Hh - 12);
    const path = (tr) => {
      let d = '';
      for (let i = 0; i < n; i++) d += (i ? 'L' : 'M') + (i / (n - 1) * W).toFixed(1) + ' ' + yOf(tr[i]).toFixed(1) + ' ';
      return d;
    };
    // scroll a playhead across the captured waveform
    const phase = State.sim.running ? ((now / 3200) % 1) : 0;
    const hx = phase * W;
    el.innerHTML = `<svg viewBox="0 0 ${W} ${Hh}" width="100%">
      <line x1="0" y1="${yOf(0).toFixed(1)}" x2="${W}" y2="${yOf(0).toFixed(1)}" stroke="rgba(255,255,255,.10)"/>
      ${inTr ? `<path d="${path(inTr)}" fill="none" stroke="#4cc9f0" stroke-width="1.5" opacity=".8"/>` : ''}
      ${outTr ? `<path d="${path(outTr)}" fill="none" stroke="#ffd166" stroke-width="1.9"/>` : ''}
      <line x1="${hx.toFixed(1)}" y1="0" x2="${hx.toFixed(1)}" y2="${Hh}" stroke="rgba(255,255,255,.20)"/>
    </svg>
    <div class="wave-legend">
      ${inTr ? '<span class="k in"></span>input' : ''}
      ${outTr ? `<span class="k out"></span>output at ${esc(w.node)}` : ''}
      <span style="margin-left:auto">${esc(CL.schematic.fmtEng(1 / Math.max(num(State.sim.freq, 50), .1), 's'))} period</span>
    </div>`;
  }

  /* Let the student fix what the photo got wrong. A textbook diagram is
     genuinely ambiguous — a wrong part number or a missing connection is
     normal, and being able to correct it beats re-photographing the page. */
  function drawCorrector() {
    const host = $('#corrector');
    if (!host) return;
    const comps = State.circuit.components || [];
    const rows = comps.map((c, i) => {
      const isV = c.type === 'vsource' || c.type === 'isource';
      const val = isV ? (c.value !== undefined ? c.value : c.amp) : c.value;
      const showValue = ['resistor', 'capacitor', 'inductor', 'vsource', 'isource', 'pot'].includes(c.type);
      const showVbr = c.type === 'zener';
      return `<tr data-i="${i}">
        <td class="mono">${esc(c.id)}</td>
        <td>${esc(kindName(c.type))}</td>
        <td>${showValue ? `<input type="text" class="cv" aria-label="Value of ${esc(c.id)}" value="${val !== undefined ? val : ''}" data-id="${esc(c.id)}">` : ''}
            ${showVbr ? `<input type="text" class="cv" aria-label="Breakdown voltage of ${esc(c.id)}" value="${c.vbr !== undefined ? c.vbr : 5.1}" data-id="${esc(c.id)}">` : ''}</td>
        <td class="mono small">${esc(c.from && c.to ? c.from + '→' + c.to : Object.entries(c.pins || {}).map(([k, v]) => k + ':' + v).join(' '))}</td>
      </tr>`;
    }).join('');
    host.innerHTML = `
      <div class="corr-head">
        <b>Not what your book shows?</b>
        <span class="sub">Fix a value and press Apply — everything re-simulates.</span>
      </div>
      <div class="tbl-wrap"><table class="corr">
        <thead><tr><th>Ref</th><th>Part</th><th>Value</th><th>Connections</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
      <div class="corr-foot"><button class="btn tiny primary" id="applyFix">Apply changes</button>
      <span class="sub">values accept 4k7, 10uF, 2.2k, 1meg</span></div>`;
    const btn = host.querySelector('#applyFix');
    btn.addEventListener('click', () => {
      host.querySelectorAll('input.cv').forEach((inp) => {
        const c = (State.circuit.components || []).find((k) => k.id === inp.dataset.id);
        if (!c) return;
        if (!String(inp.value).trim()) return;
        const v = parseValue(inp.value);
        if (c.type === 'zener') c.vbr = v;
        else if (c.type === 'vsource' || c.type === 'isource') { c.value = v; c.amp = v; }
        else c.value = v;
      });
      // full refresh with the corrected values
      sceneCache = null;
      drawSchematic();
      drawReadings();
      drawCharts();
      drawTable();
      waveCache.key = '';
      refresh3D(true);
      toast('Re-simulated with your values');
    });
  }

  /* Engineering-notation parser. "4k7" -> 4700, "10k" -> 10000, "10uF" -> 1e-5.
     Note "10k" means ten kilo, while "4k7" means four-point-seven kilo. */
  const MULT = { meg: 1e6, k: 1e3, m: 1e-3, u: 1e-6, n: 1e-9, p: 1e-12, g: 1e9 };

  function parseValue(txt) {
    let s = String(txt == null ? '' : txt).trim().toLowerCase();
    s = s.replace(/[\u03A9\u2126]/g, '').replace(/\s+/g, '');
    if (!s) return 0;
    // trailing unit letters: 10uF, 5V, 2.2kohm
    s = s.replace(/(ohms?|hz|volts?|amps?)$/, '').replace(/[vafh]$/, '');
    // 4k7 / 2u2 / 1m5  -> split around the multiplier
    let m = s.match(/^(\d+)(meg|k|m|u|n|p)(\d+)$/);
    if (m) return parseFloat(m[1] + '.' + m[3]) * MULT[m[2]];
    // 10k / 2.2meg / 4700
    m = s.match(/^(\d+(?:\.\d+)?(?:e[+-]?\d+)?)(meg|k|m|u|n|p|g)?$/);
    if (m) return parseFloat(m[1]) * (m[2] ? MULT[m[2]] : 1);
    // anything else: take the leading number
    const f = parseFloat(s);
    return isFinite(f) ? f : 0;
  }

  /* Ask the AI for a deeper, circuit-specific walkthrough. */
  async function deepExplain() {
    if (!State.circuit) return;
    if (!CL.ai.resolveKey(State.key)) {
      toast('Add a Google Gemini key to get deeper explanations');
      openKeyRow();
      return;
    }
    if (!State.key && !spendAi('deep explain')) return;
    const btn = $('#deepBtn');
    const was = btn.textContent;
    btn.textContent = 'Thinking…';
    btn.disabled = true;
    try {
      const j = await CL.ai.explain({
        title: State.title,
        topic: State.topic,
        circuit: State.circuit,
        operatingPoint: State.reading ? { nodeV: State.reading.nodeV, currents: State.reading.currents } : null
      }, State.key, { depth: 'deep' });
      State.explanation = j.explanation;
      drawExplanation();
      $('#explainSrc').textContent = 'from the AI · ' + (j.provider || '');
      toast('Explanation updated');
    } catch (e) {
      toast('AI explanation unavailable — ' + e.message);
    } finally {
      btn.textContent = was;
      btn.disabled = false;
    }
  }

  /* ------------------------------ helpers ------------------------------- */
  function fmtV(v) {
    const a = Math.abs(v);
    if (a >= 100) return v.toFixed(0) + ' V';
    if (a >= 10) return v.toFixed(1) + ' V';
    if (a >= 1) return v.toFixed(2) + ' V';
    if (a >= 1e-3) return (v * 1e3).toFixed(1) + ' mV';
    return (v * 1e6).toFixed(0) + ' µV';
  }
  function fmtI(i) {
    const a = Math.abs(i);
    if (a >= 1) return i.toFixed(2) + ' A';
    if (a >= 1e-3) return (i * 1e3).toFixed(a * 1e3 >= 10 ? 1 : 2) + ' mA';
    if (a >= 1e-6) return (i * 1e6).toFixed(a * 1e6 >= 10 ? 0 : 1) + ' µA';
    return (i * 1e9).toFixed(0) + ' nA';
  }
  function fmtW(p) {
    if (p >= 1) return p.toFixed(2) + ' W';
    if (p >= 1e-3) return (p * 1e3).toFixed(1) + ' mW';
    return (p * 1e6).toFixed(0) + ' µW';
  }
  /* A model call can take ten seconds. A frozen sentence reads as a hang, so
     every wait shows the phase and a running clock; students would rather see
     "6s · still reading" than nothing. */
  let beatTimer = null, beatStart = 0;
  function heartbeat(msg) {
    stopHeartbeat();
    const t0 = Date.now();
    beatStart = t0;
    const tick = () => {
      const s = (Date.now() - t0) / 1000;
      status(msg + ' · ' + (s < 10 ? s.toFixed(1) : Math.round(s)) + 's', '');
    };
    tick();
    beatTimer = setInterval(tick, 250);
    return { start: t0, stop: stopHeartbeat };
  }
  function stopHeartbeat() {
    if (beatTimer) { clearInterval(beatTimer); beatTimer = null; }
  }
  function elapsed() { return beatStart ? ((Date.now() - beatStart) / 1000) : 0; }

  /* One line under the search box that answers "what will my next AI click
     spend?" — their key, the shared key with today's count, or nothing yet.
     Silent guessing about which key pays is how quotas surprise people. */
  function paintAiState() {
    const el = $('#aiState');
    if (!el) return;
    if (State.key && !(CL.ai.isSharedKey && CL.ai.isSharedKey(CL.ai.resolveKey(State.key)))) {
      const p = CL.ai.providerOf(State.key);
      el.textContent = 'Using your own ' + CL.ai.providerName(p) + ' key on this device. ' +
        'The library below still works without it.';
      el.style.color = 'var(--ink-3)';
      return;
    }
    if (CL.ai.hasDefault()) {
      if (!signedIn()) {
        el.textContent = 'AI features need an account, or paste your own key. Simulating from the library needs neither.';
        el.style.color = 'var(--amber)';
        return;
      }
      el.textContent = 'Using the shared AI key — ' + capLeft() + ' of ' + CAP_PER_DAY +
        ' uses left today. Add your own key for unlimited use.';
      el.style.color = 'var(--ink-3)';
      return;
    }
    el.textContent = 'No AI key configured. Add your own key to read photos and describe circuits; ' +
      'the library below still works fully.';
    el.style.color = 'var(--ink-3)';
  }

  function status(msg, kind) {
    const el = $('#status');
    if (!el) return;
    el.textContent = msg;
    el.className = 'status ' + (kind || '');
  }
  function setBusy(b) { document.body.classList.toggle('busy', !!b); }
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), 3800);
  }

  function downloadSvgAsPng(svgEl, filename, bg) {
    const vb = svgEl.viewBox.baseVal;
    const W = Math.max(vb.width || 560, 300), H = Math.max(vb.height || 340, 200);
    const scale = Math.min(3, 2000 / Math.max(W, H));
    const clone = svgEl.cloneNode(true);
    clone.setAttribute('width', W);
    clone.setAttribute('height', H);
    const xml = new XMLSerializer().serializeToString(clone);
    const img = new Image();
    const svg64 = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(xml)));
    img.onload = () => {
      const cv = document.createElement('canvas');
      cv.width = Math.round(W * scale); cv.height = Math.round(H * scale);
      const ctx = cv.getContext('2d');
      ctx.fillStyle = bg || '#0b1119';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
      cv.toBlob((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      });
    };
    img.onerror = () => toast('Could not export this graph');
    img.src = svg64;
  }
  /* Exposed for tests and for the "paste a netlist" path: adopt a circuit the
     same way a photo or the library would. */
  function adoptForTest(spec) {
    if (!spec) return 'no spec';
    adoptCircuit(spec.circuit || spec, spec.title || 'Test circuit', spec.topic || '', spec.explanation || null, 'test');
    return 'ok';
  }

  CL.ui = { boot, downloadSvgAsPng, State, adopt: adoptForTest,
    shrinkImage, heartbeat, stopHeartbeat,
    /* Shared-key rules the tutor and any future caller must obey. */
    spendAi, aiBlocked, capLeft: () => capLeft(), usingDefaultKey: () => usingDefaultKey(),
    recordSharedQuota, paintAiState,
    /* Open a record straight from the saved store (accounts.openSaved). */
    loadSaved(rec) {
      if (!rec || !rec.circuit) return;
      adoptCircuit(rec.circuit, rec.title, rec.topic, rec.explanation, rec.source || 'from your saved circuits');
    } };
  window.__adopt = (c,t,tp,e) => adoptCircuit(c,t,tp,e,'recognised from your photo');

  /* library rail */
  function renderLibrary() {
    const host = $('#library');
    if (!host) return;
    host.innerHTML = CL.library.all().map((c) => `
      <button class="lib" data-lib="${esc(c.id)}">
        <span class="lib-t">${esc(c.title)}</span>
        <span class="lib-s">${esc(c.topic)}</span>
      </button>`).join('');
    $$('[data-lib]', host).forEach((b) =>
      b.addEventListener('click', () => loadLibrary(b.dataset.lib)));
  }

  window.addEventListener('DOMContentLoaded', boot);
})();
