/* ============================================================================
 * CircuitLens — account UI, dashboard, auto-save
 *
 * Owns every DOM node added for accounts: the header button and its menu, the
 * sign-in sheet, the saved-circuits dashboard, the guest ribbon. Also owns the
 * one write path: saveCircuit() is called whenever the app adopts a circuit,
 * and it is what makes "the circuit should save there by itself" true.
 *
 * Rendering is deliberately plain: build DOM with textContent, never html
 * strings carrying user data, because a circuit title comes from a model or a
 * photo and must never be treated as markup.
 * ==========================================================================*/
(function () {
  const CL = (window.CL = window.CL || {});
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  const S = {
    cloud: null,
    state: null,
    dashQuery: '',
    ribbonDismissed: false,
    lastSaveToast: 0
  };

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function fmtAgo(ts) {
    if (!ts) return '';
    const s = Math.max(0, (Date.now() - ts) / 1000);
    if (s < 90) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    const d = Math.round(s / 86400);
    return d === 1 ? 'yesterday' : d + ' days ago';
  }

  /* ------------------------------------------------------------------ boot */
  function boot() {
    S.cloud = new CL.store.CloudStore(CL.auth.cloudDriver());
    CL.store.cloud = S.cloud;

    wireHeader();
    wireSheet();
    wireDash();
    wireRibbon();

    /* Watch auth once. Everything else reacts to the callback, so the page
       never blocks on Firebase: boot() returns immediately. The extra
       subscription covers local sign-in and sign-out, which have no Firebase
       watcher behind them. */
    CL.auth.watch((st) => onAuth(st)).then((st) => onAuth(st));
    CL.auth.onChange((st) => { onAuth(st); if ($('#dashBack').classList.contains('open')) renderDash(); });

    paintCount();
    renderLibraryChips();
  }

  function onAuth(st) {
    S.state = st;
    if (st.user && st.user.uid) S.cloud.bind(st.user.uid);
    else S.cloud.bind('');
    paintHeader(st);
    paintRibbon(st);
    paintCount();
    if (st.canSave && st.user) syncFromCloud();
  }

  async function syncFromCloud() {
    const cloud = await S.cloud.pull();
    if (!cloud || !cloud.length) {
      /* First sign-in on this device: offer the local history to the account. */
      adoptLocalIntoCloud();
      return;
    }
    const merged = CL.store.merge(CL.store.list(), cloud);
    CL.store.local.writeAll(merged);
    paintCount();
    if ($('#dashBack').classList.contains('open')) renderDash();
  }

  function adoptLocalIntoCloud() {
    const mine = CL.store.list();
    for (const r of mine) S.cloud.push(r);
  }

  /* ---------------------------------------------------------------- header */
  function wireHeader() {
    const btn = $('#acctBtn');
    const menu = $('#acctMenu');
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = menu.classList.toggle('open');
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.addEventListener('click', () => {
      menu.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
    });
    menu.addEventListener('click', (e) => e.stopPropagation());

    $('#menuSignIn').addEventListener('click', () => { menu.classList.remove('open'); openSheet('signin'); });
    const reg = $('#menuRegister');
    if (reg) reg.addEventListener('click', () => { menu.classList.remove('open'); openSheet('register'); });
    $('#menuSaved').addEventListener('click', () => { menu.classList.remove('open'); openDash(); });
    $('#menuSignOut').addEventListener('click', async () => {
      menu.classList.remove('open');
      await CL.auth.signOut();
      onAuth(CL.auth.state());          /* repaint the header at once */
      renderDash();
      toast('Signed out — still exploring as a guest');
    });
    $('#dashBtn').addEventListener('click', () => openDash());
    $('#savedCount').textContent = '';
  }

  function paintHeader(st) {
    const av = $('#acctAv'), nm = $('#acctNm'), badge = $('#acctBadge');
    const who = $('#acctWho');
    const signIn = $('#menuSignIn'), signOut = $('#menuSignOut');
    const u = st.user;
    if (u) {
      nm.textContent = u.name || u.email || 'Account';
      av.textContent = '';
      if (u.photo) {
        const img = document.createElement('img');
        img.src = u.photo; img.alt = '';
        av.appendChild(img);
      } else {
        av.textContent = (u.name || u.email || '?').trim().charAt(0).toUpperCase();
      }
      badge.hidden = !u.admin;
      if (who) {
        while (who.firstChild) who.removeChild(who.firstChild);
        who.appendChild(el('b', null, u.name || 'Account'));
        who.appendChild(el('span', null, (u.email || '') + (u.admin ? ' · admin' : '')));
      }
      signIn.hidden = true;
      const rg = $('#menuRegister'); if (rg) rg.hidden = true;
      signOut.hidden = false;
    } else {
      nm.textContent = 'Sign in';
      av.textContent = '';
      const ph = document.createElement('span');
      ph.textContent = '?';
      av.appendChild(ph);
      badge.hidden = true;
      if (who) {
        while (who.firstChild) who.removeChild(who.firstChild);
        who.appendChild(el('b', null, 'Not signed in'));
        who.appendChild(el('span', null, st.mode === 'offline'
          ? 'Accounts are not set up on this copy'
          : 'Exploring as a guest'));
      }
      signIn.hidden = false;
      const rg2 = $('#menuRegister'); if (rg2) rg2.hidden = false;
      signOut.hidden = true;
    }
  }

  /* -------------------------------------------------------------- ribbon */
  function wireRibbon() {
    const rib = $('#guestRibbon');
    if (!rib) return;
    $('#ribbonSignIn').addEventListener('click', () => openSheet('signin'));
    const rr = $('#ribbonRegister');
    if (rr) rr.addEventListener('click', () => openSheet('register'));
    $('#ribbonHide').addEventListener('click', () => { S.ribbonDismissed = true; rib.hidden = true; });
  }

  function paintRibbon(st) {
    const rib = $('#guestRibbon');
    if (!rib) return;
    const show = !st.user && !S.ribbonDismissed;
    rib.hidden = !show;
  }

  /* --------------------------------------------------------------- sheet */
  const Sheet = { mode: 'signin', busy: false };

  function setMode(mode) {
    Sheet.mode = mode === 'register' ? 'register' : 'signin';
    const reg = Sheet.mode === 'register';
    $('#tabSignIn').classList.toggle('on', !reg);
    $('#tabRegister').classList.toggle('on', reg);
    $('#tabSignIn').setAttribute('aria-selected', String(!reg));
    $('#tabRegister').setAttribute('aria-selected', String(reg));
    $('#authTitle').textContent = reg ? 'Create your account' : 'Sign in';
    $('#authLead').textContent = reg
      ? 'One account keeps every circuit you upload, on this device.'
      : 'Your saved circuits stay private to this account.';
    $('#nameFld').hidden = !reg;
    $('#pass2Fld').hidden = !reg;
    $('#authSubmit').textContent = reg ? 'Create account' : 'Sign in';
    $('#acctPass').setAttribute('autocomplete', reg ? 'new-password' : 'current-password');
    $('#authErr').textContent = '';
    if (reg) $('#acctName').focus(); else $('#acctEmail').focus();
  }

  function wireSheet() {
    const back = $('#authBack');
    if (!back) return;
    $('#authX').addEventListener('click', closeSheet);
    $('#guestBtn').addEventListener('click', () => { CL.auth.continueAsGuest(); closeSheet(); toast('Exploring as a guest'); });
    back.addEventListener('click', (e) => { if (e.target === back) closeSheet(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeSheet(); closeDash(); }
    });
    $('#tabSignIn').addEventListener('click', () => setMode('signin'));
    $('#tabRegister').addEventListener('click', () => setMode('register'));

    /* The one form handles both modes: register creates the account, sign in
       checks the password. Errors are shown in place, never as an alert. */
    $('#authForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (Sheet.busy) return;
      const err = $('#authErr'), btn = $('#authSubmit');
      const email = $('#acctEmail').value.trim();
      const pass = $('#acctPass').value;
      const name = $('#acctName').value.trim();
      err.textContent = '';
      const fail = (m) => { err.textContent = m; };

      if (!CL.auth.validEmail(email)) { fail('Enter a real email address, e.g. you@gmail.com'); $('#acctEmail').focus(); return; }
      if (pass.length < 8) { fail('Use at least 8 characters for the password'); $('#acctPass').focus(); return; }
      if (Sheet.mode === 'register' && pass !== $('#acctPass2').value) {
        fail('The two passwords do not match'); $('#acctPass2').focus(); return;
      }

      Sheet.busy = true; btn.disabled = true;
      btn.textContent = Sheet.mode === 'register' ? 'Creating…' : 'Signing in…';
      try {
        const u = Sheet.mode === 'register'
          ? await CL.auth.register(email, pass, name)
          : await CL.auth.signInLocal(email, pass);
        closeSheet();
        $('#authForm').reset();
        toast('Welcome, ' + (u.name || u.email) + (u.admin ? ' — admin' : ''));
        onAuth(CL.auth.state());
        if (u.admin) setTimeout(() => toast('You are the admin — open Saved for the admin panel'), 1800);
      } catch (ex) {
        fail(String((ex && ex.message) || ex));
        btn.disabled = false;
        btn.textContent = Sheet.mode === 'register' ? 'Create account' : 'Sign in';
      } finally {
        Sheet.busy = false;
        if (!btn.disabled) return;
        btn.disabled = false;
      }
    });

    $('#googleBtn').addEventListener('click', async () => {
      const btn = $('#googleBtn'), err = $('#authErr');
      err.textContent = '';
      btn.disabled = true;
      try {
        const u = await CL.auth.signInGoogle();
        closeSheet();
        toast('Signed in as ' + (u.name || u.email));
        /* A guest who just signed in gets their local history attached. */
        syncFromCloud();
      } catch (e) {
        const m = String((e && e.message) || e);
        err.textContent = /not set up/i.test(m)
          ? 'Google sign-in is not switched on for this site yet. The email and password form above works right now — use that.'
          : /popup|blocked|cancel/i.test(m)
            ? 'The sign-in window was blocked or closed. Try again.'
            : /unauthor|permission|disabled/i.test(m)
              ? 'Google sign-in is disabled in the Firebase console (Authentication → Sign-in method).'
              : m;
      } finally {
        btn.disabled = false;
      }
    });
  }

  function openSheet(mode) {
    const back = $('#authBack');
    if (!back) return;
    $('#authErr').textContent = '';
    back.classList.add('open');
    setMode(mode || 'signin');
    if (CL.auth.state().user) {
      /* already signed in: the sheet is a profile card instead */
      setMode('signin');
    }
  }
  function closeSheet() { const b = $('#authBack'); if (b) b.classList.remove('open'); }

  /* ------------------------------------------------------------ dashboard */
  function wireDash() {
    const back = $('#dashBack');
    if (!back) return;
    $('#dashClose').addEventListener('click', closeDash);
    back.addEventListener('click', (e) => { if (e.target === back) closeDash(); });
    $('#dashSearch').addEventListener('input', (e) => { S.dashQuery = e.target.value; renderDash(); });
    $('#dashClear').addEventListener('click', () => {
      if (!CL.store.count()) { toast('Nothing saved yet'); return; }
      if (!window.confirm('Delete all ' + CL.store.count() + ' saved circuits on this device? Accounts keep their own copy in the cloud.')) return;
      CL.store.clear();
      paintCount(); renderDash(); toast('Saved circuits cleared');
    });
  }

  function openDash() {
    const back = $('#dashBack');
    if (!back) return;
    renderDash();
    back.classList.add('open');
    document.body.style.overflow = 'hidden';
  }
  function closeDash() {
    const back = $('#dashBack');
    if (!back) return;
    back.classList.remove('open');
    document.body.style.overflow = '';
  }

  function matches(rec, q) {
    if (!q) return true;
    const s = (rec.title + ' ' + rec.topic + ' ' + (rec.source || '') + ' ' +
      ((rec.circuit && rec.circuit.components) || []).map((c) => c.id + ' ' + c.type).join(' ')).toLowerCase();
    return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => s.indexOf(w) >= 0);
  }

  function renderDash() {
    const grid = $('#recentGrid'), stats = $('#dashStats'), empty = $('#dashEmpty');
    if (!grid) return;
    const all = CL.store.list();
    const list = all.filter((r) => matches(r, S.dashQuery));

    stats.textContent = '';
    const mk = (label, val) => { const d = el('div', 'stat'); d.appendChild(el('b', null, String(val))); d.appendChild(document.createTextNode(label)); stats.appendChild(d); };
    mk('saved circuits', all.length);
    mk('opened from library', all.filter((r) => (r.source || '').indexOf('library') >= 0).length);
    mk('from photos or search', all.filter((r) => (r.source || '').indexOf('library') < 0).length);

    const st = S.state || CL.auth.state();
    $('#dashWho').textContent = st.user
      ? (st.user.email || '') + (st.user.admin ? ' · admin' : '')
      : 'guest — saved on this device';

    grid.textContent = '';
    for (const r of list) {
      const card = el('button', 'rcard');
      card.type = 'button';
      if (r.image) {
        const t = el('div', 'thumb');
        t.style.backgroundImage = 'url("' + r.image.replace(/"/g, '%22') + '")';
        card.appendChild(t);
      } else {
        const t = el('div', 'nopart');
        t.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2 12h4l2-4 3 8 2.5-6 2 4H22"/></svg>';
        card.appendChild(t);
      }
      const body = el('div', 'body');
      body.appendChild(el('b', null, r.title || 'Circuit'));
      body.appendChild(el('span', null, ((r.source || '').replace(/from the /g, '')) + ' · ' + fmtAgo(r.updatedAt)));
      card.appendChild(body);
      card.addEventListener('click', () => openSaved(r.id));
      grid.appendChild(card);
    }

    empty.hidden = list.length > 0;
    empty.textContent = all.length && !list.length
      ? 'No saved circuit matches “' + S.dashQuery + '”.'
      : (all.length ? '' : 'Nothing saved yet. Open a library circuit, photograph one, or type a topic — each one lands here on its own.');

    /* Admin panel: visible only to the admin account. It lists the accounts on
       this device and can reset a password; it does not pretend to see other
       devices, because a static page genuinely cannot. */
    const box = $('#adminBox');
    box.hidden = !(st.user && st.user.admin);
    if (!box.hidden) {
      const note = $('#adminNote');
      note.textContent = '';
      const accts = (CL.auth.localAccounts ? CL.auth.localAccounts() : []);
      note.appendChild(document.createTextNode(
        'Signed in as admin (' + (st.user.email || '') + '). ' +
        accts.length + ' account' + (accts.length === 1 ? '' : 's') + ' on this device, ' +
        all.length + ' saved circuit' + (all.length === 1 ? '' : 's') + '.'));

      const list = el('div', 'acct-list');
      for (const a of accts) {
        const row = el('div', 'acct-row');
        const who = el('span', 'acct-who', a.email + (a.admin ? ' · admin' : ''));
        const reset = el('button', 'btn tiny', 'Reset password');
        reset.type = 'button';
        reset.addEventListener('click', async () => {
          const np = window.prompt('New password for ' + a.email + ' (at least 8 characters):');
          if (np == null) return;
          try {
            await CL.auth.changePassword(a.email, np);
            toast('Password changed for ' + a.email);
          } catch (e) { toast(String((e && e.message) || e)); }
        });
        row.appendChild(who);
        row.appendChild(reset);
        list.appendChild(row);
      }
      if (!accts.length) list.appendChild(el('div', 'acct-who muted', 'No local accounts yet.'));
      note.appendChild(list);

      note.appendChild(el('p', 'admin-fine',
        'A static page can only manage accounts created in this browser. ' +
        'To sign in across devices with Google, the site owner has to switch it on once — ' +
        'the same admin email then carries over to the cloud library.'));
    }
  }

  function openSaved(id) {
    const rec = CL.store.touch(id);
    if (!rec) { toast('That circuit is no longer saved'); return; }
    closeDash();
    if (CL.ui && CL.ui.loadSaved) CL.ui.loadSaved(rec);
    toast('Opened “' + (rec.title || 'circuit') + '”');
  }

  /* --------------------------------------------------------------- saving */
  /* The single write path. Called by ui.adoptCircuit for every circuit that
     reaches the screen, so saving is automatic; `opts.silent` keeps library
     clicks out of the toast stream. */
  function saveCircuit(spec, opts) {
    opts = opts || {};
    if (!spec || !spec.circuit) return null;
    let image = spec.image;
    const finish = (thumb) => {
      const rec = CL.store.save({
        title: spec.title, topic: spec.topic, circuit: spec.circuit,
        explanation: spec.explanation, source: spec.source,
        image: thumb !== undefined ? thumb : image,
        touch: true
      });
      if (rec) {
        paintCount();
        if (S.cloud && S.cloud.uid) S.cloud.push(rec);
        if (!opts.silent) toast('Saved to your circuits');
      }
      return rec;
    };
    /* The photo path hands us a full-size data URL; store a thumbnail only. */
    if (image && String(image).length > 40 * 1024 && CL.store.thumb) {
      return CL.store.thumb(image, { max: 240 }).then((t) => finish(t || ''));
    }
    return finish(image);
  }

  function paintCount() {
    const n = CL.store.count();
    const s = $('#savedCount');
    if (s) s.textContent = n ? '(' + n + ')' : '';
  }

  /* Saved circuits join the rail: a "yours" chip per record, ahead of the
     built-in ones, so a returning student sees their own work first. */
  function renderLibraryChips() {
    const host = $('#library');
    if (!host) return;
    $$('[data-saved]', host).forEach((n) => n.remove());
    const mine = CL.store.list().slice(0, 6);
    if (!mine.length) return;
    const frag = document.createDocumentFragment();
    for (const r of mine) {
      const b = el('button', 'lib', null);
      b.dataset.saved = r.id;
      b.style.borderColor = 'rgba(76,201,240,.35)';
      const t = el('span', 'lib-t', r.title || 'Saved circuit');
      const s = el('span', 'lib-s', 'yours · ' + fmtAgo(r.updatedAt));
      b.appendChild(t); b.appendChild(s);
      b.addEventListener('click', () => openSaved(r.id));
      frag.appendChild(b);
    }
    host.insertBefore(frag, host.firstChild);
  }

  /* --------------------------------------------------------------- toast */
  function toast(msg) {
    if (CL.ui && CL.ui.toast) { CL.ui.toast(msg); return; }
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 2600);
  }

  CL.accounts = {
    boot, openSheet, closeSheet, openDash, closeDash, renderDash,
    saveCircuit, renderLibraryChips, paintCount,
    S
  };
})();
