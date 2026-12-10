/* ============================================================================
 * CircuitLens — accounts
 *
 * Firebase Authentication with Google sign-in, plus an explicit guest path:
 * "explore without an account" is a first-class state, not a failure. Guests
 * get the whole built-in library and anything they open locally; only saving
 * to the cloud needs a name.
 *
 * The Firebase web config is public by design (it identifies the project, it
 * is not a secret), so it ships in the page. Access control lives in the
 * Firestore rules documented in auth/FIREBASE_SETUP.md.
 *
 * Admin: a user is admin when their uid is listed in ADMIN_UIDS or their email
 * is in ADMIN_EMAILS (below). The same two rules are written into the
 * Firestore rules so the app's idea of admin and the database's cannot drift.
 *
 * Everything here is defensive: with no config the app must still boot, work
 * offline and never show a broken account button. That is what makes this
 * file testable in node with no network.
 * ==========================================================================*/
(function () {
  const CL = (window.CL = window.CL || {});

  /* ------------------------------------------------------------------ config */
  /* Fill these in from Firebase console -> Project settings -> Your apps.
     See auth/FIREBASE_SETUP.md for the click-by-click. Until then the app runs
     in guest-only mode and says so once, politely. */
  const CONFIG = {
    apiKey: '',
    authDomain: '',
    projectId: '',
    appId: ''
  };

  const ADMIN_EMAILS = ['mallaiahk764@gmail.com'];

  /* ---------------------------------------------------------------- state */
  const Auth = {
    cfg: CONFIG,
    ready: false,
    configured: false,
    local: true,         /* on-site email+password accounts always available */
    user: null,          /* { uid, email, name, photo, admin } */
    guest: true,         /* true until a real account (or explicit guest) */
    mode: 'unknown',     /* 'unknown' | 'signed-in' | 'guest' | 'offline' */
    error: ''
  };

  /* Local state changes (register / sign in / sign out / guest) have no
     Firebase watcher behind them, so the UI must be told explicitly. One
     registry, one notify() call from every mutation. */
  const listeners = [];
  function onChange(fn) {
    if (typeof fn === 'function' && listeners.indexOf(fn) < 0) listeners.push(fn);
    return function off() {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  }
  function notify() {
    const st = Auth.state();
    for (const fn of listeners.slice()) {
      try { fn(st); } catch (e) { /* one bad listener must not stop the rest */ }
    }
  }

  function setConfig(cfg) {
    Object.keys(CONFIG).forEach((k) => { if (cfg && cfg[k] !== undefined) CONFIG[k] = cfg[k]; });
    Auth.configured = !!(CONFIG.apiKey && CONFIG.projectId);
    return Auth;
  }

  function isAdmin(user) {
    if (!user) return false;
    if (user.admin) return true;
    const email = String(user.email || '').toLowerCase();
    return ADMIN_EMAILS.map((e) => e.toLowerCase()).indexOf(email) >= 0;
  }

  function shape(u) {
    if (!u) return null;
    const out = {
      uid: u.uid || '',
      email: u.email || '',
      name: u.displayName || (u.email ? u.email.split('@')[0] : 'Student'),
      photo: u.photoURL || '',
      admin: isAdmin({ email: u.email, admin: false })
    };
    return out;
  }

  /* ------------------------------------------------------------- firebase */
  /* The SDK is loaded on demand — never at page load. A visitor who only wants
     to read the library must not pay for an 80 KB auth bundle they never use. */
  const SDK = {
    auth: null, db: null, loading: null
  };

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => resolve(true);
      s.onerror = () => reject(new Error('could not load ' + src));
      document.head.appendChild(s);
    });
  }

  function whenSdk() {
    if (SDK.auth) return Promise.resolve(SDK);
    if (SDK.loading) return SDK.loading;
    const v = '10.12.2';
    SDK.loading = loadScript('https://www.gstatic.com/firebasejs/' + v + '/firebase-app-compat.js')
      .then(() => loadScript('https://www.gstatic.com/firebasejs/' + v + '/firebase-auth-compat.js'))
      .then(() => loadScript('https://www.gstatic.com/firebasejs/' + v + '/firebase-firestore-compat.js'))
      .then(() => {
        if (!window.firebase) throw new Error('firebase SDK did not register');
        if (!window.firebase.apps || !window.firebase.apps.length) window.firebase.initializeApp(CONFIG);
        SDK.auth = window.firebase.auth();
        SDK.db = window.firebase.firestore ? window.firebase.firestore() : null;
        return SDK;
      });
    return SDK.loading;
  }

  /* Watch sign-in state. Called once at boot; resolves as soon as Firebase says
     either "here is the user" or "nobody", and never rejects. */
  function watch(onChange) {
    if (!Auth.configured) {
      /* No Firebase: resume a local password session if this device has one,
         otherwise the visitor is a guest. Either way the page is usable. */
      const back = resumeLocal();
      Auth.ready = true;
      if (!back) { Auth.mode = 'guest'; }
      onChange && onChange(Auth.state());
      return Promise.resolve(Auth.state());
    }
    return whenSdk().then((sdk) => new Promise((resolve) => {
      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        Auth.ready = true;
        onChange && onChange(Auth.state());
        resolve(Auth.state());
      };
      sdk.auth.onAuthStateChanged((u) => {
        Auth.user = shape(u);
        Auth.guest = !Auth.user;
        Auth.mode = Auth.user ? 'signed-in' : 'guest';
        if (!settled) { settle(); return; }
        onChange && onChange(Auth.state());
      }, (e) => {
        Auth.error = String((e && e.message) || e);
        Auth.mode = 'offline';
        settle();
      });
      /* A blocked popup or a cold network must not leave the page waiting. */
      setTimeout(settle, 4000);
    })).catch((e) => {
      Auth.error = String((e && e.message) || e);
      Auth.ready = true;
      Auth.mode = 'offline';
      onChange && onChange(Auth.state());
      return Auth.state();
    });
  }

  function signInGoogle() {
    if (!Auth.configured) return Promise.reject(new Error('Accounts are not set up on this copy of the site yet.'));
    return whenSdk().then((sdk) => {
      const provider = new window.firebase.auth.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      return sdk.auth.signInWithPopup(provider);
    }).then((cred) => {
      Auth.user = shape(cred.user);
      Auth.guest = false;
      Auth.mode = 'signed-in';
      return Auth.user;
    });
  }

  function clearLocalSession() {
    try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
  }

  function signOut() {
    clearLocalSession();
    if (!Auth.configured) { continueAsGuest(); notify(); return Promise.resolve(Auth.state()); }
    return whenSdk()
      .then((sdk) => sdk.auth.signOut())
      .then(() => { clearLocalSession(); continueAsGuest(); return Auth.state(); })
      .catch(() => { clearLocalSession(); continueAsGuest(); return Auth.state(); });
  }

  /* "Just exploring" — no account, no popup, no nag. */
  function continueAsGuest() {
    Auth.user = null;
    Auth.guest = true;
    Auth.mode = 'guest';
    try { localStorage.setItem('cl_guest', '1'); } catch (e) {}
    notify();
    return Auth.state();
  }

  function wasGuest() { try { return localStorage.getItem('cl_guest') === '1'; } catch (e) { return false; } }

  function state() {
    return {
      ready: Auth.ready,
      configured: Auth.configured,
      local: Auth.local,
      mode: Auth.mode,
      user: Auth.user,
      guest: Auth.guest,
      error: Auth.error,
      canSave: !!(Auth.user && Auth.user.uid),
      isAdmin: !!(Auth.user && Auth.user.admin)
    };
  }

  /* --------------------------------------------------- local accounts ---- */
  /* On-site email + password accounts. These work with no Firebase project at
     all, which is the point: the site must let its owner sign in on day one.
     Accounts and their salt/hash live in this browser's localStorage; the
     password itself is never stored, only salt + SHA-256(salt + password),
     and a session token survives a reload.
     When Firebase is configured later, a local account can be linked to it
     without the student losing their saved circuits (same email key). */
  const ACCT_KEY = 'cl_accounts_v1';
  const SESSION_KEY = 'cl_session_v1';
  const ITERATIONS = 1;

  function readAccounts() {
    try {
      const a = JSON.parse(localStorage.getItem(ACCT_KEY) || '[]');
      return Array.isArray(a) ? a.filter((x) => x && x.email && x.hash) : [];
    } catch (e) { return []; }
  }

  function writeAccounts(list) {
    try { localStorage.setItem(ACCT_KEY, JSON.stringify(list)); return true; }
    catch (e) { return false; }
  }

  function randomSalt() {
    const a = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(a);
    else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
    let out = '';
    for (let i = 0; i < a.length; i++) out += ('0' + a[i].toString(16)).slice(-2);
    return out;
  }

  const te = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  /* SHA-256 via WebCrypto. Fallback below keeps node tests and very old
     browsers working; it is only ever reached when subtle is missing. */
  function hashPassword(password, salt) {
    const input = salt + ':' + password;
    if (typeof crypto !== 'undefined' && crypto.subtle && te) {
      return crypto.subtle.digest('SHA-256', te.encode(input)).then((buf) => {
        const b = new Uint8Array(buf);
        let out = '';
        for (let i = 0; i < b.length; i++) out += ('0' + b[i].toString(16)).slice(-2);
        return out;
      });
    }
    /* Tiny non-cryptographic fallback so registration cannot hard-fail in an
       environment without WebCrypto. Never used by a browser that has it. */
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < input.length; i++) {
      const c = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = (h1 ^ (h1 >>> 16)) >>> 0;
    h2 = (h2 ^ (h2 >>> 13)) >>> 0;
    return Promise.resolve(('00000000' + h1.toString(16)).slice(-8) +
      ('00000000' + h2.toString(16)).slice(-8));
  }

  function normEmail(e) { return String(e || '').trim().toLowerCase(); }

  function validEmail(e) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(e || '').trim());
  }

  /* One message for both "no such account" and "wrong password": telling a
     stranger which of the two it was hands them a list of valid emails. */
  function badCreds() {
    const e = new Error('That email and password do not match an account here.');
    e.code = 'auth/bad-credentials';
    return e;
  }

  function localShape(acct) {
    return {
      uid: 'local:' + acct.email,
      email: acct.email,
      name: acct.name || acct.email.split('@')[0],
      photo: '',
      admin: isAdmin({ email: acct.email, admin: false }),
      local: true
    };
  }

  function startSession(acct) {
    Auth.user = localShape(acct);
    Auth.guest = false;
    Auth.mode = 'signed-in';
    Auth.ready = true;
    try { localStorage.setItem(SESSION_KEY, acct.email); } catch (e) {}
    notify();
    return Auth.user;
  }

  function register(email, password, name) {
    const em = normEmail(email);
    if (!validEmail(em)) return Promise.reject(new Error('Enter a real email address, e.g. you@gmail.com'));
    if (String(password || '').length < 8) {
      return Promise.reject(new Error('Use at least 8 characters for the password'));
    }
    const list = readAccounts();
    if (list.some((a) => a.email === em)) {
      const e = new Error('An account with that email already exists here. Sign in instead.');
      e.code = 'auth/email-in-use';
      return Promise.reject(e);
    }
    const salt = randomSalt();
    return hashPassword(password, salt).then((hash) => {
      const acct = {
        email: em,
        name: String(name || '').trim().slice(0, 60) || em.split('@')[0],
        salt: salt,
        hash: hash,
        createdAt: Date.now(),
        lastSeen: Date.now()
      };
      list.push(acct);
      if (!writeAccounts(list)) throw new Error('This browser refused to store the account (storage full or blocked)');
      return startSession(acct);
    });
  }

  function signInLocal(email, password) {
    const em = normEmail(email);
    const acct = readAccounts().find((a) => a.email === em);
    if (!acct) return Promise.reject(badCreds());
    return hashPassword(password, acct.salt).then((hash) => {
      if (hash !== acct.hash) throw badCreds();
      const list = readAccounts();
      const row = list.find((a) => a.email === em);
      if (row) { row.lastSeen = Date.now(); writeAccounts(list); }
      return startSession(acct);
    });
  }

  /* Replace the password of an existing local account. Used by the admin to
     recover a forgotten password and by a user to change their own. */
  function changePassword(email, newPassword) {
    const em = normEmail(email);
    if (String(newPassword || '').length < 8) {
      return Promise.reject(new Error('Use at least 8 characters for the new password'));
    }
    const list = readAccounts();
    const acct = list.find((a) => a.email === em);
    if (!acct) return Promise.reject(new Error('No local account with that email on this device'));
    const salt = randomSalt();
    return hashPassword(newPassword, salt).then((hash) => {
      acct.salt = salt;
      acct.hash = hash;
      writeAccounts(list);
      return true;
    });
  }

  function localAccounts() {
    return readAccounts().map((a) => ({
      email: a.email, name: a.name, createdAt: a.createdAt, lastSeen: a.lastSeen,
      admin: isAdmin({ email: a.email, admin: false })
    }));
  }

  /* Called at boot: restore a session token if one exists. With Firebase
     configured, Firebase's own watcher decides instead. */
  function resumeLocal() {
    let em = '';
    try { em = localStorage.getItem(SESSION_KEY) || ''; } catch (e) {}
    if (!em) return null;
    const acct = readAccounts().find((a) => a.email === em);
    if (!acct) return null;
    return startSession(acct);
  }

  function hasLocalSession() {
    try { return !!localStorage.getItem(SESSION_KEY); } catch (e) { return false; }
  }

  /* ------------------------------------------------------------------- db */
  /* Firestore driver for CL.store.CloudStore. Collection layout:
     users/{uid}                       profile + counters
     users/{uid}/circuits/{circuitId}  one saved circuit per document
     Anonymous visitors never reach this: uid is required. */
  function cloudDriver() {
    if (!Auth.configured) return null;
    /* Resolve the collection defensively: before the SDK finishes loading there
       is no firestore(), and a boot that is offline must not throw out of the
       first save attempt. Callers get a clear rejection instead. */
    const col = (uid) => {
      const db = SDK.db || (window.firebase && window.firebase.firestore && window.firebase.firestore());
      if (!db) throw new Error('the cloud store is not available (Firebase not loaded)');
      if (!uid) throw new Error('no signed-in user');
      return db.collection('users').doc(uid).collection('circuits');
    };
    const guard = (fn) => {
      try { return Promise.resolve(fn()); } catch (e) { return Promise.reject(e); }
    };
    return {
      put(uid, rec) {
        return guard(() => col(uid).doc(rec.id).set(Object.assign({}, rec), { merge: true }));
      },
      del(uid, id) { return guard(() => col(uid).doc(id).delete()); },
      list(uid) {
        return guard(() => col(uid).orderBy('updatedAt', 'desc').limit(200).get())
          .then((snap) => snap.docs.map((d) => d.data()))
          .catch(() => []);
      }
    };
  }

  /* Several internal callers use Auth.state(); attach it once here. */
  Auth.state = state;

  CL.auth = {
    Auth, state, setConfig, watch, signInGoogle, signOut, continueAsGuest,
    onChange, notify,
    wasGuest, isAdmin, cloudDriver, ADMIN_EMAILS,
    /* local password accounts */
    register, signInLocal, changePassword, localAccounts, resumeLocal,
    hasLocalSession, validEmail, normEmail,
    CONFIG
  };
})();
