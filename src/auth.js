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
 * Firestore rules documented in docs/google-sign-in.md.
 *
 * The admin badge is a presentation-only role for a verified Firebase
 * account whose email is in ADMIN_EMAILS. Local profiles never qualify.
 * Firestore rules and server endpoints remain the actual authorization layer.
 *
 * Everything here is defensive: with no config the app must still boot, work
 * offline and never show a broken account button. That is what makes this
 * file testable in node with no network.
 * ==========================================================================*/
(function () {
  const CL = (window.CL = window.CL || {});

  /* ------------------------------------------------------------------ config */
  /* Fill these in from Firebase console -> Project settings -> Your apps.
     See docs/google-sign-in.md for the click-by-click. Until then the app runs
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
    /* A local profile can claim any email and is not an identity. Only a
       verified Firebase account may receive the presentation-only admin role;
       server and Firestore authorization must still be enforced separately. */
    if (!user || user.local || !user.uid || String(user.uid).startsWith('local:') || user.emailVerified !== true) {
      return false;
    }
    const email = String(user.email || '').trim().toLowerCase();
    return ADMIN_EMAILS.some((e) => e.toLowerCase() === email);
  }

  function shape(u) {
    if (!u) return null;
    const out = {
      uid: u.uid || '',
      email: u.email || '',
      emailVerified: u.emailVerified === true,
      name: u.displayName || (u.email ? u.email.split('@')[0] : 'Student'),
      photo: u.photoURL || ''
    };
    out.admin = isAdmin(out);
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

  function getIdToken() {
    if (!Auth.configured) return Promise.reject(new Error('Sign in with Google before using shared AI.'));
    return whenSdk().then((sdk) => {
      const user = sdk.auth && sdk.auth.currentUser;
      if (!user || !Auth.user || Auth.user.local || !Auth.user.uid) {
        throw new Error('Sign in with Google before using shared AI.');
      }
      return user.getIdToken();
    }).then((token) => {
      if (!token) throw new Error('Could not verify the signed-in account. Sign in again.');
      return token;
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
     Accounts and their salted PBKDF2 hash live in this browser's localStorage;
     the password itself is never stored, and a local session survives reloads.
     These device-local accounts are convenience profiles, not cloud identities.
     Configuring Firebase does not automatically link local profiles; it only
     enables Google identity and cloud storage for accounts signed in there. */
  const ACCT_KEY = 'cl_accounts_v1';
  const SESSION_KEY = 'cl_session_v1';
  const ITERATIONS = 210000;
  const MAX_PASSWORD_LENGTH = 128;
  const LEGACY_KDF = 'sha256-v1';
  const CURRENT_KDF = 'pbkdf2-sha256';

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
    if (typeof crypto === 'undefined' || !crypto.getRandomValues) {
      throw new Error('Secure random generation is unavailable in this browser');
    }
    const a = new Uint8Array(16);
    crypto.getRandomValues(a);
    let out = '';
    for (let i = 0; i < a.length; i++) out += ('0' + a[i].toString(16)).slice(-2);
    return out;
  }

  const te = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  function hex(buf) {
    const b = new Uint8Array(buf);
    let out = '';
    for (let i = 0; i < b.length; i++) out += ('0' + b[i].toString(16)).slice(-2);
    return out;
  }
  function requireWebCrypto() {
    if (typeof crypto === 'undefined' || !crypto.subtle || !te) {
      return Promise.reject(new Error('Secure password hashing is unavailable; use a modern browser over HTTPS'));
    }
    return Promise.resolve();
  }

  /* New local passwords use a deliberately slow PBKDF2-SHA-256 derivation.
     The old single-round digest remains only for one-time migration after a
     successful login. Never fall back to a homemade/non-cryptographic hash. */
  function hashPassword(password, salt, rounds) {
    const iterations = Math.max(10000, Math.min(500000, Number(rounds) || ITERATIONS));
    return requireWebCrypto().then(() => crypto.subtle.importKey(
      'raw', te.encode(String(password)), 'PBKDF2', false, ['deriveBits']
    )).then((key) => crypto.subtle.deriveBits({
      name: 'PBKDF2', hash: 'SHA-256', salt: te.encode(String(salt)), iterations
    }, key, 256)).then(hex);
  }
  function legacyHashPassword(password, salt) {
    return requireWebCrypto().then(() => crypto.subtle.digest(
      'SHA-256', te.encode(String(salt) + ':' + String(password))
    )).then(hex);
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
    if (String(password || '').length > MAX_PASSWORD_LENGTH) {
      return Promise.reject(new Error('Use 128 characters or fewer for the password'));
    }
    const list = readAccounts();
    if (list.some((a) => a.email === em)) {
      const e = new Error('An account with that email already exists here. Sign in instead.');
      e.code = 'auth/email-in-use';
      return Promise.reject(e);
    }
    let salt;
    try { salt = randomSalt(); } catch (e) { return Promise.reject(e); }
    return hashPassword(password, salt, ITERATIONS).then((hash) => {
      const acct = {
        email: em,
        name: String(name || '').trim().slice(0, 60) || em.split('@')[0],
        salt: salt,
        hash: hash,
        kdf: CURRENT_KDF,
        iterations: ITERATIONS,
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
    const list = readAccounts();
    const acct = list.find((a) => a.email === em);
    if (!acct) {
      /* Keep unknown-account timing closer to a real password check so the
         local store does not become an easy email-enumeration oracle. */
      return hashPassword(password, 'circuitlens-dummy-salt', ITERATIONS)
        .then(() => { throw badCreds(); });
    }
    const legacy = !acct.kdf || acct.kdf === LEGACY_KDF;
    const check = legacy
      ? legacyHashPassword(password, acct.salt)
      : hashPassword(password, acct.salt, acct.iterations);
    return check.then((candidate) => {
      if (candidate !== acct.hash) throw badCreds();
      const row = list.find((a) => a.email === em);
      if (!row) throw badCreds();
      row.lastSeen = Date.now();
      if (legacy) {
        /* Upgrade existing device profiles on the first successful sign-in. */
        row.salt = randomSalt();
        return hashPassword(password, row.salt, ITERATIONS).then((upgraded) => {
          row.hash = upgraded;
          row.kdf = CURRENT_KDF;
          row.iterations = ITERATIONS;
          if (!writeAccounts(list)) throw new Error('Could not update the local account in browser storage');
          return startSession(row);
        });
      }
      if (!writeAccounts(list)) throw new Error('Could not update the local account in browser storage');
      return startSession(row);
    });
  }

  /* Replace the password of an existing local account. Used by the admin to
     recover a forgotten password and by a user to change their own. */
  function changePassword(email, newPassword) {
    const em = normEmail(email);
    const current = Auth.user;
    const mayManage = !!(current && (
      (current.local && normEmail(current.email) === em) || isAdmin(current)
    ));
    if (!mayManage) {
      const e = new Error('Sign in to that local account, or use the verified admin account to reset it.');
      e.code = 'auth/local-account-forbidden';
      return Promise.reject(e);
    }
    if (String(newPassword || '').length < 8) {
      return Promise.reject(new Error('Use at least 8 characters for the new password'));
    }
    if (String(newPassword || '').length > MAX_PASSWORD_LENGTH) {
      return Promise.reject(new Error('Use 128 characters or fewer for the new password'));
    }
    const list = readAccounts();
    const acct = list.find((a) => a.email === em);
    if (!acct) return Promise.reject(new Error('No local account with that email on this device'));
    let salt;
    try { salt = randomSalt(); } catch (e) { return Promise.reject(e); }
    return hashPassword(newPassword, salt, ITERATIONS).then((hash) => {
      acct.salt = salt;
      acct.hash = hash;
      acct.kdf = CURRENT_KDF;
      acct.iterations = ITERATIONS;
      if (!writeAccounts(list)) throw new Error('Could not update the local account in browser storage');
      return true;
    });
  }

  function localAccounts() {
    if (!Auth.user || !isAdmin(Auth.user)) return [];
    return readAccounts().map((a) => ({
      email: a.email, name: a.name, createdAt: a.createdAt, lastSeen: a.lastSeen,
      admin: false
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
    Auth, state, setConfig, watch, signInGoogle, getIdToken, signOut, continueAsGuest,
    onChange, notify,
    wasGuest, isAdmin, cloudDriver, ADMIN_EMAILS,
    /* local password accounts */
    register, signInLocal, changePassword, localAccounts, resumeLocal,
    hasLocalSession, validEmail, normEmail,
    CONFIG
  };
})();
