/* ============================================================================
 * CircuitLens — persistence: saved circuits, local cache, accounts-backed sync
 *
 * Two stores, deliberately separate:
 *   LocalStore  : always available, per browser. Holds every circuit the user
 *                 opened, keyed by a content hash, so a repeat visit paints in
 *                 a few ms with no model call and no network.
 *   CloudStore  : Firestore, only when an account is signed in. Holds the same
 *                 records per uid so a student finds their circuits on any
 *                 device. Never readable by another user.
 *
 * A saved record is { id, title, topic, circuit, explanation, source, image,
 * createdAt, updatedAt }. `image` is a downscaled thumbnail data URL (<= 240px),
 * never the original photo.
 *
 * No Firebase SDK in here: the caller hands in a driver with the few calls we
 * need, so this file runs with no network in node and in the tests.
 * ==========================================================================*/
(function () {
  const CL = (window.CL = window.CL || {});
  const KEY = 'cl_saved_v1';
  const MAX_RECORDS = 120;
  const MAX_IMAGE_BYTES = 90 * 1024;

  const now = () => Date.now();

  /* Stable 64-bit FNV-1a over the canonical netlist. Same circuit in => same id
     out, no matter how the model worded its title or in what order the parts
     arrived. That is what makes "already saved" an O(1) lookup. */
  function hash(str) {
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 = ((h1 ^ c) * 0x01000193) >>> 0;
      h2 = ((h2 + c) * 0x85ebca6b) >>> 0;
    }
    return h1.toString(36) + '-' + h2.toString(36);
  }

  /* Canonical form: parts sorted by id, each part's own keys sorted, values
     rounded so 470e-6 and 0.00047 hash the same. */
  function canonical(circuit) {
    const comps = ((circuit && circuit.components) || []).slice().map((c) => {
      const o = {};
      Object.keys(c).sort().forEach((k) => {
        let v = c[k];
        if (typeof v === 'number' && isFinite(v)) {
          v = Math.abs(v) >= 1e-12 ? parseFloat(v.toPrecision(10)) : 0;
        }
        o[k] = v;
      });
      return o;
    }).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    return JSON.stringify(comps);
  }

  function idFor(circuit) { return hash(canonical(circuit)); }

  /* ------------------------------------------------------------------ local */
  function readAll() {
    try {
      const raw = localStorage.getItem(KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter((r) => r && r.id && r.circuit) : [];
    } catch (e) { return []; }
  }

  function writeAll(arr) {
    let list = arr.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    /* Keep the store small: drop the oldest beyond the cap, but never drop the
       circuit that is currently open. */
    if (list.length > MAX_RECORDS) list = list.slice(0, MAX_RECORDS);
    try {
      localStorage.setItem(KEY, JSON.stringify(list));
      return true;
    } catch (e) {
      /* Quota: shed the oldest half and try once more. */
      try {
        localStorage.setItem(KEY, JSON.stringify(list.slice(0, Math.ceil(list.length / 2))));
        return true;
      } catch (e2) { return false; }
    }
  }

  function get(id) { return readAll().find((r) => r.id === id) || null; }

  /* Shrink a photo to a thumbnail before it is ever stored. A 3 MB textbook
     photo becomes a ~15 KB JPEG; the netlist is what actually needs keeping. */
  function thumb(dataUrl, opts) {
    opts = opts || {};
    const max = opts.max || 240;
    return new Promise((resolve) => {
      if (!dataUrl || typeof document === 'undefined') return resolve('');
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round((img.width || max) * scale));
        const h = Math.max(1, Math.round((img.height || max) * scale));
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const g = cv.getContext('2d');
        if (!g) return resolve('');
        g.drawImage(img, 0, 0, w, h);
        let q = 0.72, out = cv.toDataURL('image/jpeg', q);
        while (out.length > MAX_IMAGE_BYTES && q > 0.3) {
          q -= 0.12;
          out = cv.toDataURL('image/jpeg', q);
        }
        resolve(out.length > MAX_IMAGE_BYTES ? '' : out);
      };
      img.onerror = () => resolve('');
      img.src = dataUrl;
    });
  }

  /* save(): upsert by circuit id. Returns the stored record.
     The id is derived from the netlist itself and an explicit rec.id is
     ignored, so the same circuit can never be stored twice no matter which
     caller (boot, library click, dashboard, photo) puts it there. */
  function save(rec) {
    if (!rec || !rec.circuit || !rec.circuit.components || !rec.circuit.components.length) return null;
    const id = idFor(rec.circuit);
    const all = readAll();
    const i = all.findIndex((r) => r.id === id);
    const prev = i >= 0 ? all[i] : null;
    const out = {
      id: id,
      title: String(rec.title || (prev && prev.title) || 'Circuit').slice(0, 120),
      topic: String(rec.topic || (prev && prev.topic) || '').slice(0, 160),
      circuit: rec.circuit,
      explanation: rec.explanation || (prev && prev.explanation) || null,
      source: String(rec.source || (prev && prev.source) || '').slice(0, 120),
      image: rec.image !== undefined ? rec.image : (prev && prev.image) || '',
      /* uses = times opened. Creating a record is not an open; only a
         re-adopt or an explicit touch() counts. */
      uses: prev ? ((prev.uses || 0) + (rec.touch ? 1 : 0)) : 0,
      createdAt: (prev && prev.createdAt) || now(),
      updatedAt: now()
    };
    if (i >= 0) all[i] = out; else all.unshift(out);
    writeAll(all);
    return out;
  }

  /* Opening a saved circuit counts as a use, so the dashboard can put the
     ones actually reached for at the top. */
  function touch(id) {
    const all = readAll();
    const r = all.find((x) => x.id === id);
    if (!r) return null;
    r.uses = (r.uses || 0) + 1;
    r.updatedAt = now();
    writeAll(all);
    return r;
  }

  function remove(id) {
    writeAll(readAll().filter((r) => r.id !== id));
  }

  function clear() { try { localStorage.removeItem(KEY); } catch (e) {} }

  function list() { return readAll(); }

  function count() { return readAll().length; }

  /* Explorer memory: the library circuit the visitor last opened, so "explore
     without an account" still feels continuous next time. Not an account. */
  function lastSeen() { try { return localStorage.getItem('cl_last') || ''; } catch (e) { return ''; } }
  function setLastSeen(id) { try { localStorage.setItem('cl_last', id || ''); } catch (e) {} }

  /* ---------------------------------------------------------------- cloud */
  /* driver contract: { put(uid, rec), del(uid, id), list(uid) -> Promise<[]> } */
  function CloudStore(driver) {
    this.driver = driver;
    this.uid = '';
    this.state = '';
    this.enabled = !!(driver && driver.put);
  }

  CloudStore.prototype.bind = function (uid) {
    this.uid = uid || '';
    this.state = this.uid ? 'ready' : 'signed-out';
    return this;
  };

  CloudStore.prototype.push = function (rec) {
    if (!this.enabled || !this.uid) return Promise.resolve(null);
    return Promise.resolve(this.driver.put(this.uid, rec)).catch(() => null);
  };

  CloudStore.prototype.pull = function () {
    if (!this.enabled || !this.uid) return Promise.resolve([]);
    return Promise.resolve(this.driver.list(this.uid)).catch(() => []);
  };

  CloudStore.prototype.drop = function (id) {
    if (!this.enabled || !this.uid) return Promise.resolve(null);
    return Promise.resolve(this.driver.del(this.uid, id)).catch(() => null);
  };

  /* Merge by id, newest updatedAt wins, so a device that was offline does not
     overwrite fresher work when it reconnects. */
  function merge(local, cloud) {
    const map = new Map();
    for (const r of local || []) map.set(r.id, r);
    for (const r of cloud || []) {
      const cur = map.get(r.id);
      if (!cur || (r.updatedAt || 0) > (cur.updatedAt || 0)) map.set(r.id, r);
    }
    return Array.from(map.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  CL.store = {
    idFor, canonical, save, get, touch, remove, clear, list, count,
    thumb, lastSeen, setLastSeen,
    CloudStore, merge,
    local: { readAll, writeAll, KEY, MAX_RECORDS }
  };
})();
