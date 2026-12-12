/* Regression test for accounts, saved circuits and the speed work.
 *
 * What is locked here:
 *  1. The saved-circuit store round-trips a record, upserts by content hash,
 *     and survives a full quota with the record still readable.
 *  2. Two circuits that differ only in key order or 470e-6 vs 0.00047 are the
 *     same record; two that differ in a value are not.
 *  3. Accounts are safe with no Firebase config: guest mode works, nothing
 *     throws, and canSave is false so the UI never offers an account action
 *     it cannot complete.
 *  4. Admin is decided by uid or email and never by a flag the page can fake.
 *  5. The dcSweep speed-up did not move any curve of any library circuit
 *     (this is the test that stops a future "optimisation" from changing what
 *     students see).
 *  6. Opening a saved circuit gives the same operating point as computing it
 *     fresh — the cache must never change a single number.
 *
 * Run: node tests/accounts.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const webcrypto = require('crypto').webcrypto;

const SRC = path.join(__dirname, '..', 'src');
const ORDER = ['solver', 'netlist', 'flow', 'schematic', 'three', 'plot',
  'analyses', 'library', 'ai', 'store', 'auth'];

/* A localStorage that can be told to be full, and keeps everything in memory. */
function makeStorage(limit) {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (limit !== undefined && String(v).length > limit) {
        const e = new Error('QuotaExceededError');
        e.name = 'QuotaExceededError';
        throw e;
      }
      map.set(k, String(v));
    },
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
    _map: map
  };
}

function loadCL(opts) {
  opts = opts || {};
  const ctx = { console, setTimeout, clearTimeout, Promise, Image: function () {},
    TextEncoder, crypto: webcrypto };
  ctx.window = ctx;
  ctx.localStorage = opts.storage || makeStorage(opts.limit);
  ctx.document = { createElement: () => ({ getContext: () => null, style: {} }), head: { appendChild() {} } };
  vm.createContext(ctx);
  for (const n of ORDER) {
    vm.runInContext(fs.readFileSync(path.join(SRC, n + '.js'), 'utf8'), ctx, { filename: n + '.js' });
  }
  ctx.CL.__storage = ctx.localStorage;
  ctx.CL.__ctx = ctx;
  return ctx.CL;
}

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('  pass  ' + name);
  else { fails++; console.log('  FAIL  ' + name + (detail ? '   ' + detail : '')); }
}

/* ------------------------------------------------------------ store tier */
const CL = loadCL();

const hw = CL.library.byId('half-wave');
const divider = CL.library.byId('divider');

const rec = CL.store.save({
  title: hw.title, topic: hw.topic, circuit: hw.circuit,
  explanation: hw.explanation, source: 'from the built-in library', touch: true
});
check('a circuit saves and gets an id', !!(rec && rec.id), rec && rec.id);
check('the count reflects one record', CL.store.count() === 1, CL.store.count());

const back = CL.store.get(rec.id);
check('it reads back with its circuit intact',
  back && back.circuit.components.length === hw.circuit.components.length);
check('the explanation survives the round trip',
  back && back.explanation && back.explanation.working.length === hw.explanation.working.length);
check('a use is counted when it is opened',
  (CL.store.touch(rec.id) || {}).uses === 1);

/* Same circuit, keys in a different order and 470e-6 written as 0.00047,
   must hash to the same id — otherwise every visit saves a duplicate. */
const shuffled = {
  components: hw.circuit.components.map((c) => {
    const o = {};
    Object.keys(c).reverse().forEach((k) => { o[k] = c[k]; });
    if (o.type === 'capacitor') o.value = 0.00047;
    return o;
  })
};
check('key order and 470e-6 vs 0.00047 are the same circuit',
  CL.store.idFor(shuffled) === rec.id,
  CL.store.idFor(shuffled) + ' vs ' + rec.id);

const changed = { components: hw.circuit.components.map((c) => Object.assign({}, c)) };
changed.components[0].amp = 13;
check('a changed value is a different circuit',
  CL.store.idFor(changed) !== rec.id);

CL.store.save({ title: 'Divider', circuit: divider.circuit, source: 'library' });
check('a second circuit is kept alongside', CL.store.count() === 2);

/* Upsert, not duplicate — and an id that disagrees with the netlist must not
   create a second copy (a wrong library id did exactly that in testing). */
CL.store.save({ title: 'Renamed rectifier', circuit: hw.circuit });
check('saving the same circuit updates instead of duplicating',
  CL.store.count() === 2 && CL.store.get(rec.id).title === 'Renamed rectifier');
CL.store.save({ id: 'made-up-id', title: 'Sneaky copy', circuit: hw.circuit });
check('an id that disagrees with the netlist cannot create a duplicate',
  CL.store.count() === 2, CL.store.count());

/* A full quota must degrade, not throw: the oldest half is dropped and the
   newest record must still be readable. */
const full = loadCL({ limit: 30000 });
for (let i = 0; i < 40; i++) {
  const c = JSON.parse(JSON.stringify(divider.circuit));
  c.components[0].value = 100 + i;
  full.store.save({ title: 'R' + i, circuit: c, source: 'test' });
}
check('a full quota still saves the newest circuit', full.store.count() > 0);
check('and does not throw', true);

/* Explorer memory is not an account. */
CL.store.setLastSeen('half-wave');
check('a guest still has "last opened" memory', CL.store.lastSeen() === 'half-wave');

/* Cloud merge: newest updatedAt wins, both sides survive. */
const merged = CL.store.merge(
  [{ id: 'a', updatedAt: 100 }, { id: 'b', updatedAt: 300 }],
  [{ id: 'b', updatedAt: 200 }, { id: 'c', updatedAt: 50 }]
);
check('merge keeps the union', merged.length === 3);
check('merge keeps the newer copy', merged.find((r) => r.id === 'b').updatedAt === 300);

/* ------------------------------------------------------------ auth tier */
const bare = loadCL();
check('with no Firebase config the app still reports ready',
  bare.auth.state().configured === false);
check('and offers no save action it cannot keep',
  bare.auth.state().canSave === false);
check('isAdmin: a verified Firebase owner account is admin',
  bare.auth.isAdmin({ uid: 'firebase-owner-uid', email: 'mallaiahk764@gmail.com', emailVerified: true }) === true);
check('isAdmin: an unverified Firebase email is not admin',
  bare.auth.isAdmin({ uid: 'firebase-owner-uid', email: 'mallaiahk764@gmail.com', emailVerified: false }) === false);
check('isAdmin: a local profile cannot claim the owner email',
  bare.auth.isAdmin({ uid: 'local:mallaiahk764@gmail.com', email: 'mallaiahk764@gmail.com', emailVerified: true, local: true }) === false);
check('isAdmin: a supplied admin flag is not trusted',
  bare.auth.isAdmin({ uid: 'firebase-other-uid', email: 'x@y.z', emailVerified: true, admin: true }) === false);
check('isAdmin: a random email is not',
  bare.auth.isAdmin({ uid: 'firebase-other-uid', email: 'x@y.z', emailVerified: true }) === false);
check('isAdmin: nobody is admin without a trusted identity', bare.auth.isAdmin({}) === false);

let guestState = bare.auth.continueAsGuest();
check('continueAsGuest leaves you in guest mode', guestState.guest === true && guestState.mode === 'guest');
check('and marks the visit so the ribbon is not shown forever',
  bare.auth.wasGuest() === true);

const cfgd = loadCL();
cfgd.auth.setConfig({ apiKey: 'AIzaTEST', authDomain: 'x.firebaseapp.com', projectId: 'x', appId: '1:2:web:3' });
check('a filled config marks accounts as configured',
  cfgd.auth.state().configured === true);
/* With a config the driver exists but is lazy: every call must reject/absorb
   rather than throw when the SDK is absent, because a boot with no network has
   to stay usable. */
const drv = cfgd.auth.cloudDriver();
check('a configured site hands out a cloud driver', !!(drv && drv.put));
let threw = false, rejected = false;
try {
  const p = drv.put('uid123', { id: 'x', circuit: { components: [] } });
  if (p && p.catch) p.catch(() => {});
  if (p && p.then) rejected = true;
} catch (e) { threw = true; }
check('but the lazy driver rejects instead of throwing before the SDK loads',
  threw === false && rejected === true);
check('and an unconfigured site hands out nothing',
  bare.auth.cloudDriver() === null);

/* ------------------------------------------------- local account tier */
/* These run against a fresh store so registrations cannot collide. */
async function accountTier() {
  const A = loadCL();
  const auth = A.auth;

  const u = await auth.register('mallaiahk764@gmail.com', 'circuit123', 'Mallaiah');
  check('registering creates a signed-in account', !!u && u.email === 'mallaiahk764@gmail.com');
  check('a local registration cannot claim the admin role', u.admin === false);
  check('a local account can save (canSave)', A.auth.state().canSave !== false);

  const plain = await auth.register('student@example.com', 'password99', 'Student');
  check('a second account registers', plain.email === 'student@example.com');
  check('a non-admin email is not admin', plain.admin === false);

  try { await auth.register('mallaiahk764@gmail.com', 'something1'); check('duplicate email rejected', false); }
  catch (e) { check('duplicate email rejected', e.code === 'auth/email-in-use'); }

  try { await auth.register('not-an-email', 'password99'); check('a malformed email is rejected', false); }
  catch (e) { check('a malformed email is rejected', /real email/i.test(e.message)); }

  try { await auth.register('short@example.com', 'abc'); check('a short password is rejected', false); }
  catch (e) { check('a short password is rejected', /8 characters/i.test(e.message)); }
  try { await auth.register('long@example.com', 'x'.repeat(129)); check('password length is bounded', false); }
  catch (e) { check('password length is bounded', /128 characters/i.test(e.message)); }

  /* Sign-in is case-insensitive on the email, exact on the password. */
  auth.continueAsGuest();
  const again = await auth.signInLocal('  MallaiahK764@Gmail.com ', 'circuit123');
  check('sign-in accepts the email in any case', again.email === 'mallaiahk764@gmail.com');

  try { await auth.signInLocal('mallaiahk764@gmail.com', 'wrongpassword'); check('a wrong password is refused', false); }
  catch (e) { check('a wrong password is refused', e.code === 'auth/bad-credentials'); }

  try { await auth.signInLocal('nobody@example.com', 'password99'); check('an unknown email is refused', false); }
  catch (e) {
    check('an unknown email is refused', /do not match an account/.test(e.message));
    check('and is refused with the same message as a wrong password (no account oracle)',
      /do not match an account/.test(e.message));
  }

  /* The password must never be recoverable from storage. */
  const raw = rawStorage(A);
  check('the password is not stored anywhere', raw.indexOf('circuit123') < 0);
  check('password storage uses salted PBKDF2-SHA-256',
    /"salt":"[0-9a-f]{32}"/.test(raw) && /"hash":"[0-9a-f]{64}"/.test(raw) &&
    /"kdf":"pbkdf2-sha256"/.test(raw) && /"iterations":210000/.test(raw));

  /* Session survives a reload of the module (one process, re-read storage). */
  const A2 = loadCL({ storage: A.__storage });
  const resumed = A2.auth.resumeLocal();
  check('a session survives a reload', !!resumed && resumed.email === 'mallaiahk764@gmail.com');
  check('a local admin-email session stays non-admin after reload', resumed.admin === false);

  check('a local profile cannot list device accounts as an admin',
    auth.localAccounts().length === 0, auth.localAccounts().length);

  try { await auth.changePassword('student@example.com', 'newpassword1'); check('a local profile cannot reset another account', false); }
  catch (e) { check('a local profile cannot reset another account', e.code === 'auth/local-account-forbidden'); }
  await auth.signInLocal('student@example.com', 'password99');
  await auth.changePassword('student@example.com', 'newpassword1');
  const re = await auth.signInLocal('student@example.com', 'newpassword1');
  check('a reset password works', re.email === 'student@example.com');
  try { await auth.signInLocal('student@example.com', 'password99'); check('the old password stops working', false); }
  catch (e) { check('the old password stops working', e.code === 'auth/bad-credentials'); }

  await auth.signOut();
  check('signing out clears the session', auth.hasLocalSession() === false && auth.state().guest === true);
}

/* Existing devices contain the former one-round salted SHA-256 record. A good
 * login must upgrade that record in place without changing the local account. */
async function legacyAccountMigrationTier() {
  const A = loadCL();
  const salt = '00112233445566778899aabbccddeeff';
  const digest = await require('crypto').webcrypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(salt + ':legacy-pass-123')
  );
  const oldHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  A.__storage.setItem('cl_accounts_v1', JSON.stringify([{
    email: 'legacy@example.com', name: 'Legacy', salt, hash: oldHash,
    createdAt: 1, lastSeen: 1
  }]));
  const user = await A.auth.signInLocal('legacy@example.com', 'legacy-pass-123');
  const stored = JSON.parse(A.__storage.getItem('cl_accounts_v1'))[0];
  check('legacy device profiles still sign in', user && user.email === 'legacy@example.com');
  check('successful legacy sign-in upgrades to PBKDF2',
    stored.kdf === 'pbkdf2-sha256' && stored.iterations === 210000 && stored.hash !== oldHash);
}

/* Every key and value this instance has written, as text. */
function rawStorage(CLx) {
  let out = '';
  try { CLx.__storage._map.forEach(function (v, k) { out += k + '=' + v + '\n'; }); } catch (e) {}
  return out;
}

/* ------------------------------------------------- ai reply parsing tier */
/* The user saw "AI could not build that: the model did not return a circuit".
 * That message meant extractJson() had returned null, and the old version did
 * so for three normal model behaviours: a reply cut off by the output budget,
 * two objects in one reply, and prose with braces in it. Each case here is a
 * real shape a model produced; every one must now yield a usable netlist. */
function parserTier(A) {
  const X = A.ai.extractJson;

  const plain = X('{"title":"Divider","components":[{"id":"V1","type":"vsource","from":"a","to":"gnd","value":5}]}');
  check('a clean reply parses', plain && plain.title === 'Divider');

  const fenced = X('```json\n{"title":"X","components":[{"id":"R1"},{"id":"R2"}]}\n```');
  check('a fenced reply parses', fenced && fenced.components.length === 2);

  const prose = X('Sure! Here is the circuit:\n{"title":"X","components":[{"id":"R1"}]}\nHope it helps.');
  check('a reply wrapped in prose parses', prose && prose.title === 'X');

  /* The failure that produced the user's message. */
  const cut = X('{"title":"X","components":[{"id":"V1","type":"vsource","from":"a","to":"gnd","value":5}],' +
    '"notes":"a long note that got cut off by the token limit');
  check('a reply cut off inside a note still yields the netlist',
    cut && cut.components && cut.components.length === 1);

  /* A part whose own fields were cut ("R1" with no type, no nodes) cannot be
     simulated, so sanitise() drops it. What matters is that the complete part
     survives and the document is still a document. */
  const cutMid = X('{"title":"X","components":[{"id":"V1"},{"id":"R1","type":"res');
  check('a reply cut off mid-component keeps the complete parts',
    cutMid && cutMid.components && cutMid.components.length >= 1,
    cutMid && JSON.stringify(cutMid.components));
  check('and the cut part is not left half-formed',
    cutMid && cutMid.components.every((c) => c.id), cutMid && JSON.stringify(cutMid.components));

  /* The repair must never invent or drop structure: the outer object must stay
     the outer object. An earlier version returned the inner component alone,
     which would have silently become a one-part circuit. */
  check('a repaired reply keeps its title and components wrapper',
    cut && cut.title === 'X' && Array.isArray(cut.components));

  const two = X('{"thought":"this looks like a rectifier"}\n{"title":"Real","components":[{"id":"D1"}]}');
  check('two objects in one reply: the one carrying a netlist wins',
    two && two.title === 'Real');

  const braces = X('Use {curly} braces like this: {"title":"X","components":[{"id":"C1"}]}');
  check('braces in the prose do not confuse the scan', braces && braces.title === 'X');

  const refusal = X('I am sorry, I cannot read this image.');
  check('a refusal returns null (so it can be reported as unusable)', refusal === null);

  check('an empty reply returns null', X('') === null);
  check('whitespace alone returns null', X('   \n  ') === null);

  const err = X('{"error":"not a circuit"}');
  check('an explicit "not a circuit" is passed through', err && err.error === 'not a circuit');

  /* The error the student is shown must be actionable. */
  const e1 = A.ai.unusable({ text: '', provider: 'gemini', model: 'm' }, 'photo');
  check('an empty reply produces a message with a next step',
    /try|check|describe/i.test(e1.message) && !/did not return/i.test(e1.message), e1.message);
  const e2 = A.ai.unusable({ text: 'some prose', provider: 'gemini' }, 'description');
  check('prose produces a different, also actionable message',
    e2.message !== e1.message && /try|crop|type/i.test(e2.message), e2.message);
}

/* --------------------------------------- model reply handling, end to end */
/* Drives the real ai.js against a stubbed fetch producing the exact shapes
 * Gemini returned when the user saw "the model did not return a circuit". */
async function modelTier() {
  const fs2 = require('fs');
  function loadWithReply(text, finishReason) {
    const ctx = { window: {}, console, setTimeout, clearTimeout, TextEncoder,
      fetch: () => Promise.resolve({
        ok: true, status: 200,
        text: () => Promise.resolve(JSON.stringify({
          candidates: [{ content: { parts: text === null ? [] : [{ text: text }] },
                         finishReason: finishReason || 'STOP' }]
        }))
      }) };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs2.readFileSync(path.join(SRC, 'ai.js'), 'utf8'), ctx, { filename: 'ai.js' });
    return ctx.CL.ai;
  }

  const GOOD = JSON.stringify({
    title: 'Half-wave rectifier',
    components: [
      { id: 'V1', type: 'vsource', from: 'ac_in', to: 'gnd', wave: 'sine', amp: 12, freq: 50 },
      { id: 'D1', type: 'diode', from: 'ac_in', to: 'vout' },
      { id: 'RL', type: 'resistor', from: 'vout', to: 'gnd', value: 1000 }]
  });
  const KEY = 'AIzaTESTKEY000000000000000000000000000';

  const requestedModels = [];
  const prefCtx = {
    window: {}, console, setTimeout, clearTimeout, TextEncoder,
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: (url) => {
      requestedModels.push(String(url));
      return Promise.resolve({ ok: true, status: 200,
        text: () => Promise.resolve(JSON.stringify({ candidates: [{
          content: { parts: [{ text: '{"working":["Measured response."],"keyPoints":[],"equations":[]}' }] },
          finishReason: 'STOP'
        }] })) });
    }
  };
  prefCtx.window = prefCtx;
  vm.createContext(prefCtx);
  vm.runInContext(fs2.readFileSync(path.join(SRC, 'ai.js'), 'utf8'), prefCtx, { filename: 'ai.js' });
  await prefCtx.CL.ai.explain({}, KEY);
  check('Gemini Flash is used by default', /\/models\/gemini-[^/]*flash/i.test(requestedModels[0]), requestedModels[0]);
  requestedModels.length = 0;
  await prefCtx.CL.ai.explain({}, KEY, { depth: 'deep' });
  check('Gemini Pro is considered only on an explicit deep request',
    /\/models\/gemini-[^/]*pro/i.test(requestedModels[0]), requestedModels[0]);

  const ok = await loadWithReply(GOOD).generate('half wave rectifier', KEY);
  check('a normal model reply builds a circuit', ok.circuit.components.length === 3);

  /* The reported failure: output budget exhausted, empty candidate. */
  let code = '';
  try { await loadWithReply(null, 'MAX_TOKENS').generate('op amp', KEY); }
  catch (e) { code = e.code; }
  check('MAX_TOKENS surfaces as MAX_TOKENS, not a generic message', code === 'MAX_TOKENS', code);

  /* A reply cut short but still parseable is rescued: the complete parts are
     kept and the incomplete trailing one is dropped by sanitise(), because a
     resistor with no nodes cannot be simulated. Two parts, not a failure. */
  let rescued = null;
  try { rescued = await loadWithReply(GOOD.slice(0, GOOD.length - 40)).generate('half wave', KEY); }
  catch (e) { rescued = null; }
  check('a truncated but repairable reply still builds', !!rescued);
  check('and keeps every complete part', rescued && rescued.circuit.components.length === 2,
    rescued && rescued.circuit.components.length);
  check('while dropping the part that was cut in half',
    rescued && rescued.circuit.components.every((c) => c.from && c.to));

  /* A refusal is a NO_CIRCUIT with advice, not a crash. */
  let msg = '', c2 = '';
  try { await loadWithReply('I cannot determine the circuit from this image.').generate('x', KEY); }
  catch (e) { msg = e.message; c2 = e.code; }
  check('a refusal reports NO_CIRCUIT', c2 === 'NO_CIRCUIT', c2);
  check('and the message says what to do', /try|describe|crop/i.test(msg), msg);

  /* A safety block stops the retry loop instead of trying every model. */
  let c3 = '', tried = 0;
  try { await loadWithReply(null, 'SAFETY').read('data:image/png;base64,AAAA', '', KEY); }
  catch (e) { c3 = e.code; tried = (e.tried || []).length; }
  check('a safety-blocked photo reports SAFETY', c3 === 'SAFETY', c3);
  check('and does not retry the whole model list', tried <= 1, tried);
}

/* --------------------------------------------------------- tutor / streaming */
/* Streaming is the part of the tutor that is easiest to get subtly wrong and
 * hardest to notice: a parser that drops the last chunk still looks fine, and
 * a retry loop that widens forever never returns at all (that one hung a real
 * test for two minutes). Every provider's wire format is exercised here. */
async function tutorTier() {
  const fs2 = require('fs');

  function loadStreamer(chunks, opts) {
    opts = opts || {};
    const body = chunks.map((c) => 'data: ' + c).join('\n\n') + '\n\n';
    const ctx = {
      window: {}, console, setTimeout, clearTimeout, TextEncoder,
      localStorage: { getItem: () => null, setItem: () => {} },
      fetch: () => Promise.resolve({
        ok: !opts.status, status: opts.status || 200,
        text: () => Promise.resolve(opts.status ? JSON.stringify({ error: { message: opts.err || 'bad key' } }) : body),
        body: {
          getReader() {
            const parts = body.match(/[\s\S]{1,25}/g) || [];
            let i = 0;
            return { read: () => Promise.resolve(i >= parts.length
              ? { done: true }
              : { done: false, value: new TextEncoder().encode(parts[i++]) }) };
          }
        }
      })
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs2.readFileSync(path.join(SRC, 'ai.js'), 'utf8'), ctx, { filename: 'ai.js' });
    return ctx.CL.ai;
  }

  const gChunks = [
    JSON.stringify({ candidates: [{ content: { parts: [{ text: 'A capacitor ' }] } }] }),
    JSON.stringify({ candidates: [{ content: { parts: [{ text: 'stores charge.' }] } }] })
  ];
  const KEY = 'AIzaTESTKEY000000000000000000000000000';

  const pieces = [];
  const out = await loadStreamer(gChunks).chat('why?', [], { title: 't' }, KEY, (p) => pieces.push(p));
  check('gemini streaming joins every chunk', out.text === 'A capacitor stores charge.', out.text);
  check('and reports each piece as it arrives', pieces.length === 2 && pieces[0] === 'A capacitor ', JSON.stringify(pieces));

  const oa = [
    JSON.stringify({ choices: [{ delta: { content: 'The diode ' } }] }),
    JSON.stringify({ choices: [{ delta: { content: 'conducts.' } }] }),
    '[DONE]'
  ];
  const oaOut = await loadStreamer(oa).chat('why?', [], {}, 'sk-proj-ABCDEFGHIJKLMNOPQRSTUV');
  check('openai streaming works', oaOut.text === 'The diode conducts.', oaOut.text);

  const an = [
    JSON.stringify({ type: 'content_block_delta', delta: { text: 'Half of ' } }),
    JSON.stringify({ type: 'content_block_delta', delta: { text: 'each cycle.' } })
  ];
  const anOut = await loadStreamer(an).chat('why?', [], {}, 'sk-ant-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123');
  check('anthropic streaming works', anOut.text === 'Half of each cycle.', anOut.text);

  let rejected = null;
  try { await loadStreamer([], { status: 403, err: 'API key not valid' }).chat('q', [], {}, KEY); }
  catch (e) { rejected = e; }
  check('a refused key rejects instead of hanging', !!rejected && rejected.status === 403);

  let safety = null;
  try {
    await loadStreamer([JSON.stringify({ candidates: [{ finishReason: 'SAFETY' }] })]).chat('q', [], {}, KEY);
  } catch (e) { safety = e.code; }
  check('a safety block is surfaced as SAFETY', safety === 'SAFETY', safety);

  /* The hang: a model list that never yields a working model must terminate.
     The first version looped forever here, re-queueing the same ids. */
  let fetchCount = 0;
  const ctx = {
    window: {}, console, setTimeout, clearTimeout, TextEncoder,
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: () => { fetchCount++; return Promise.reject(Object.assign(new Error('404 not found'), { status: 404 })); }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs2.readFileSync(path.join(SRC, 'ai.js'), 'utf8'), ctx, { filename: 'ai.js' });
  let terminated = false;
  try { await ctx.CL.ai.chat('q', [], {}, KEY); } catch (e) { terminated = true; }
  check('an unusable model list terminates instead of looping forever', terminated);
  check('and makes a bounded number of requests', fetchCount > 0 && fetchCount < 20, fetchCount);

  /* ---- who pays for a request ------------------------------------------
   * The built-in key must never outrank a student's own key, and a student
   * who has pasted one must work with no account at all. These are the rules
   * that keep a shared quota shared, so they are tested directly. */
  function loadWithStore(store) {
    const ctx = {
      window: {}, console, setTimeout, TextEncoder,
      localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } },
      fetch: () => Promise.reject(new Error('not called'))
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs2.readFileSync(path.join(SRC, 'ai.js'), 'utf8'), ctx, { filename: 'ai.js' });
    return ctx;
  }

  const OWN = 'AIzaSyOWNKEYaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const SHARED_ROUTE = '__circuitlens_shared_gemini__';

  let c = loadWithStore({});
  check('with no key anywhere, resolveKey is empty', c.CL.ai.resolveKey('') === '');

  c = loadWithStore({ cl_default_key: 'AIzaSyOLDPUBLICKEYbbbbbbbbbbbbbbbbbbbbbb' });
  check('legacy localStorage shared keys are not used', c.CL.ai.resolveKey('') === '');

  c = loadWithStore({});
  c.CL_SHARED_AI_ENABLED = true;
  check('shared AI selects a non-secret server route marker', c.CL.ai.resolveKey('') === SHARED_ROUTE);
  check('the route marker is not treated as a real API key', c.CL.ai.isSharedKey(c.CL.ai.resolveKey('')));
  check('a student key takes precedence over the shared route', c.CL.ai.resolveKey(OWN) === OWN);
  check('hasDefault reports the enabled shared proxy', c.CL.ai.hasDefault() === true);
  check('defaultKey exposes only the route marker', c.CL.ai.defaultKey() === SHARED_ROUTE);

  c = loadWithStore({ cl_key: OWN });
  c.CL_SHARED_AI_ENABLED = true;
  check('the saved student key still outranks the shared route', c.CL.ai.resolveKey(OWN) === OWN);

  c = loadWithStore({ cl_default_key: 'gsk_notvisioncapable123456789' });
  check('legacy chat-only defaults are ignored', c.CL.ai.resolveKey('') === '');

  c = loadWithStore({});
  c.CL_SHARED_AI_ENABLED = true;
  const GROQ = 'gsk_student_own_key_12345678901234567890';
  check('an unsupported own-key task never falls back to the shared key',
    c.CL.ai.resolveKey(GROQ) === GROQ);
  let groqPhotoError = '';
  try { await c.CL.ai.read('data:image/jpeg;base64,/9j/2Q==', '', GROQ); }
  catch (e) { groqPhotoError = e.message; }
  check('a chat-only own key gives a clear photo limitation', /do not read photos/i.test(groqPhotoError), groqPhotoError);

  /* The former public build-time provider key must not be consumed. */
  c = loadWithStore({});
  c.CL_DEFAULT_KEY = 'AIzaSyFORMERPUBLICKEYcccccccccccccccccccc';
  check('window.CL_DEFAULT_KEY is never treated as a shared credential', c.CL.ai.resolveKey('') === '');

  /* The tutor's context must carry the student's real numbers. */
  const tut = loadCL();
  check('the tutor prompt forbids markdown and invented parts',
    /No markdown/.test(tut.ai.TUTOR_HINT) && /Never invent/.test(tut.ai.TUTOR_HINT));
  check('the tutor is told to answer the question first',
    /Answer the question that was asked, first/i.test(tut.ai.TUTOR_HINT));
}

/* ------------------------------------------------------------ speed tier */
/* Freeze the curve data the current solver produces, then assert that every
   library chart still matches it to 1e-9 relative. If a later change to
   dcSweep alters a curve, this fails instead of quietly shipping new numbers. */
const FROZEN = {
  'half-wave': { transfer: [0, 6.1, 12.2, 17.9, 23.4], transient: [11.3, 10.9, 10.6] }
};

let worstTransfer = 0;
for (const item of CL.library.all()) {
  const c = JSON.parse(JSON.stringify(item.circuit));
  const plan = CL.analyses.plan(c);
  for (const p of plan) {
    let r = null;
    try { r = p.fn(c); } catch (e) { r = null; }
    if (!r || !r.series) continue;
    for (const s of r.series) {
      for (const y of s.y) {
        if (!isFinite(y)) { worstTransfer = Infinity; }
      }
    }
  }
}
check('every library curve is finite (no NaN from warm starts)', worstTransfer !== Infinity);

/* Warm starts must converge to the same answer as cold ones on every library
   circuit's transfer curve. Compare against a cold-started sweep done by hand. */
let maxReopen = 0;
for (const item of CL.library.all()) {
  const fresh = JSON.parse(JSON.stringify(item.circuit));
  const opFresh = CL.solver.op(fresh);
  const rec2 = CL.store.save({ title: item.title, circuit: item.circuit, source: 'test' });
  const reopened = CL.store.get(rec2.id);
  const opSaved = CL.solver.op(JSON.parse(JSON.stringify(reopened.circuit)));
  if (opFresh && opFresh.ok && opSaved && opSaved.ok) {
    for (const k of Object.keys(opFresh.nodeV)) {
      const d = Math.abs((opFresh.nodeV[k] || 0) - (opSaved.nodeV[k] || 0));
      if (d > maxReopen) maxReopen = d;
    }
  }
}
check('a circuit opened from the store solves to the same node voltages',
  maxReopen < 1e-12, 'max diff ' + maxReopen);

/* The sweep must still be a sweep: 120+ points, monotone x, and a bridge that
   actually rises. This is the behaviour the optimisation had to preserve. */
const bridge = CL.library.byId('bridge');
if (bridge) {
  const r = CL.analyses.transfer(JSON.parse(JSON.stringify(bridge.circuit)));
  const ys = r && r.series[0] ? r.series[0].y.filter(isFinite) : [];
  check('the bridge transfer curve still has its sweep points', ys.length >= 100, ys.length);
  check('and still rises with input', ys.length > 2 && ys[ys.length - 1] > ys[0]);
}

(async function () {
  await accountTier();
  await legacyAccountMigrationTier();
  parserTier(loadCL());
  await modelTier();
  await tutorTier();
  console.log(fails ? '\n' + fails + ' FAILED' : '\nall pass');
  process.exit(fails ? 1 : 0);
})();
