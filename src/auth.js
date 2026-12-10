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
    user: null,          /* { uid, email, name, photo, admin } */
    guest: true,         /* true until a real account (or explicit guest) */
    mode: 'unknown',     /* 'unknown' | 'signed-in' | 'guest' | 'offline' */
    error: ''
  };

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
      Auth.ready = true;
      Auth.mode = 'offline';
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

  function signOut() {
    if (!Auth.configured) { continueAsGuest(); return Promise.resolve(Auth.state()); }
    return whenSdk()
      .then((sdk) => sdk.auth.signOut())
      .then(() => { continueAsGuest(); return Auth.state(); })
      .catch(() => { continueAsGuest(); return Auth.state(); });
  }

  /* "Just exploring" — no account, no popup, no nag. */
  function continueAsGuest() {
    Auth.user = null;
    Auth.guest = true;
    Auth.mode = 'guest';
    try { localStorage.setItem('cl_guest', '1'); } catch (e) {}
    return Auth.state();
  }

  function wasGuest() { try { return localStorage.getItem('cl_guest') === '1'; } catch (e) { return false; } }

  function state() {
    return {
      ready: Auth.ready,
      configured: Auth.configured,
      mode: Auth.mode,
      user: Auth.user,
      guest: Auth.guest,
      error: Auth.error,
      canSave: !!(Auth.user && Auth.user.uid),
      isAdmin: !!(Auth.user && Auth.user.admin)
    };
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
    wasGuest, isAdmin, cloudDriver, ADMIN_EMAILS,
    CONFIG
  };
})();
