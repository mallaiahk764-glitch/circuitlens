'use strict';

const crypto = require('node:crypto');

const CERTS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const QUOTA_COLLECTION = 'circuitlensAiQuotas';
const DAILY_LIMIT = 40;
const MINUTE_LIMIT = 8;

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new ApiError(status, code, message);
}

let certCache = { keys: null, expiresAt: 0 };
let certsFlight = null;
let oauthCache = { token: '', expiresAt: 0 };
let oauthFlight = null;
let serviceAccountCache = null;

function loadConfig() {
  const projectId = String(process.env.FIREBASE_PROJECT_ID || '').trim();
  const geminiKey = String(process.env.GOOGLE_AI_STUDIO_API_KEY || '').trim();
  const rawServiceAccount = String(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  const allowedOrigins = String(process.env.CIRCUITLENS_ALLOWED_ORIGINS || '')
    .split(',').map((x) => x.trim()).filter(Boolean);

  if (!projectId || !geminiKey || !rawServiceAccount || !allowedOrigins.length) {
    fail(503, 'shared-ai-not-configured', 'Shared AI is not configured on this deployment.');
  }
  if (allowedOrigins.includes('*')) {
    fail(503, 'invalid-origin-config', 'Shared AI requires an explicit origin allowlist.');
  }

  const validOrigins = [];
  for (const origin of allowedOrigins) {
    let parsed;
    try { parsed = new URL(origin); } catch (e) {
      fail(503, 'invalid-origin-config', 'The shared AI origin allowlist is invalid.');
    }
    const localDevelopment = process.env.NODE_ENV === 'development' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (parsed.origin !== origin || (parsed.protocol !== 'https:' && !localDevelopment)) {
      fail(503, 'invalid-origin-config', 'The shared AI origin allowlist must contain exact HTTPS origins.');
    }
    validOrigins.push(parsed.origin);
  }

  let serviceAccount;
  if (serviceAccountCache && serviceAccountCache.raw === rawServiceAccount) {
    serviceAccount = serviceAccountCache.value;
  } else {
    try { serviceAccount = JSON.parse(rawServiceAccount); } catch (e) {
      fail(503, 'invalid-server-credentials', 'The shared AI server credentials are invalid.');
    }
    if (!serviceAccount || typeof serviceAccount !== 'object' ||
        !serviceAccount.client_email || !serviceAccount.private_key ||
        (serviceAccount.project_id && serviceAccount.project_id !== projectId)) {
      fail(503, 'invalid-server-credentials', 'The shared AI server credentials are invalid.');
    }
    serviceAccountCache = { raw: rawServiceAccount, value: serviceAccount };
  }

  return { projectId, geminiKey, serviceAccount, allowedOrigins: validOrigins };
}

function applyCors(req, res, config) {
  const origin = String((req.headers && req.headers.origin) || '');
  if (!origin || !config.allowedOrigins.includes(origin)) {
    fail(403, 'origin-not-allowed', 'This origin is not allowed to use shared AI.');
  }
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '600');
  res.setHeader('Vary', 'Origin');
  res.setHeader('Cache-Control', 'no-store');
}

function decodePart(part) {
  try { return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')); }
  catch (e) { return null; }
}

function parseMaxAge(headers, fallback) {
  const value = headers && headers.get ? headers.get('cache-control') || '' : '';
  const match = value.match(/(?:^|,)\s*max-age=(\d+)/i);
  return match ? Math.max(30, Math.min(21600, Number(match[1]))) : fallback;
}

async function fetchWithTimeout(url, options, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms || 8000);
  try { return await fetch(url, Object.assign({}, options || {}, { signal: controller.signal })); }
  finally { clearTimeout(timer); }
}

async function fetchCerts(force) {
  if (!force && certCache.keys && certCache.expiresAt > Date.now()) return certCache.keys;
  if (!force && certsFlight) return certsFlight;
  certsFlight = (async () => {
    let response;
    try { response = await fetchWithTimeout(CERTS_URL, { headers: { Accept: 'application/json' } }, 8000); }
    catch (e) { fail(503, 'auth-verification-unavailable', 'Account verification is temporarily unavailable.'); }
    if (!response.ok) fail(503, 'auth-verification-unavailable', 'Account verification is temporarily unavailable.');
    let body;
    try { body = await response.json(); } catch (e) { fail(503, 'auth-verification-unavailable', 'Account verification is temporarily unavailable.'); }
    const keys = Object.create(null);
    for (const key of (body && Array.isArray(body.keys) ? body.keys : [])) {
      if (key && key.kid && key.kty === 'RSA' && key.n && key.e) keys[key.kid] = key;
    }
    if (!Object.keys(keys).length) fail(503, 'auth-verification-unavailable', 'Account verification is temporarily unavailable.');
    certCache = { keys, expiresAt: Date.now() + parseMaxAge(response.headers, 3600) * 1000 };
    return keys;
  })();
  try { return await certsFlight; }
  finally { certsFlight = null; }
}

async function verifyFirebaseIdToken(req, projectId) {
  const authorization = String((req.headers && req.headers.authorization) || '');
  const match = authorization.match(/^Bearer\s+([^\s]+)$/i);
  if (!match || match[1].length > 8192) fail(401, 'sign-in-required', 'Sign in with a verified Google account to use shared AI.');

  const token = match[1];
  const parts = token.split('.');
  if (parts.length !== 3) fail(401, 'invalid-token', 'The sign-in token is invalid. Sign in again.');
  const header = decodePart(parts[0]);
  const claims = decodePart(parts[1]);
  if (!header || !claims || header.alg !== 'RS256' || typeof header.kid !== 'string') {
    fail(401, 'invalid-token', 'The sign-in token is invalid. Sign in again.');
  }

  let keys = await fetchCerts(false);
  if (!keys[header.kid]) keys = await fetchCerts(true);
  const jwk = keys[header.kid];
  if (!jwk) fail(401, 'invalid-token', 'The sign-in token is invalid. Sign in again.');

  let signatureValid = false;
  try {
    const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    signatureValid = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]),
      publicKey, Buffer.from(parts[2], 'base64url'));
  } catch (e) { signatureValid = false; }
  if (!signatureValid) fail(401, 'invalid-token', 'The sign-in token is invalid. Sign in again.');

  const now = Math.floor(Date.now() / 1000);
  const issuer = 'https://securetoken.google.com/' + projectId;
  const verifiedEmail = claims.email_verified === true || claims.email_verified === 'true';
  if (claims.aud !== projectId || claims.iss !== issuer || typeof claims.sub !== 'string' ||
      !claims.sub || claims.sub.length > 128 || !Number.isFinite(claims.exp) || claims.exp <= now - 30 ||
      !Number.isFinite(claims.iat) || claims.iat > now + 60 || now - claims.iat > 3900 || !verifiedEmail) {
    fail(401, 'invalid-token', 'Use a current, verified Google sign-in to access shared AI.');
  }
  return { uid: claims.sub, email: String(claims.email || '').slice(0, 254) };
}

function serviceAccountAssertion(serviceAccount) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: OAUTH_TOKEN_URL,
    iat: now,
    exp: now + 3600
  })).toString('base64url');
  const unsigned = header + '.' + claims;
  let signature;
  try {
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(unsigned);
    signer.end();
    signature = signer.sign(serviceAccount.private_key, 'base64url');
  } catch (e) {
    fail(503, 'quota-store-unavailable', 'The shared AI quota store is not available.');
  }
  return unsigned + '.' + signature;
}

async function firestoreAccessToken(serviceAccount) {
  if (oauthCache.token && oauthCache.expiresAt > Date.now() + 30000) return oauthCache.token;
  if (oauthFlight) return oauthFlight;
  oauthFlight = (async () => {
    const assertion = serviceAccountAssertion(serviceAccount);
    let response;
    try {
      response = await fetchWithTimeout(OAUTH_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion
        }).toString()
      }, 8000);
    } catch (e) { fail(503, 'quota-store-unavailable', 'The shared AI quota store is not available.'); }
    if (!response.ok) fail(503, 'quota-store-unavailable', 'The shared AI quota store is not available.');
    let body;
    try { body = await response.json(); } catch (e) { fail(503, 'quota-store-unavailable', 'The shared AI quota store is not available.'); }
    if (!body || typeof body.access_token !== 'string' || !body.access_token) {
      fail(503, 'quota-store-unavailable', 'The shared AI quota store is not available.');
    }
    const ttl = Math.max(60, Number(body.expires_in) || 3600);
    oauthCache = { token: body.access_token, expiresAt: Date.now() + Math.min(ttl, 3600) * 1000 };
    return oauthCache.token;
  })();
  try { return await oauthFlight; }
  finally { oauthFlight = null; }
}

async function firestoreRequest(url, accessToken, body) {
  let response;
  try {
    response = await fetchWithTimeout(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: Object.assign({ Authorization: 'Bearer ' + accessToken },
        body === undefined ? {} : { 'Content-Type': 'application/json' }),
      body: body === undefined ? undefined : JSON.stringify(body)
    }, 8000);
  } catch (e) { fail(503, 'quota-store-unavailable', 'The shared AI quota store is not available.'); }
  let parsed = null;
  try { parsed = await response.json(); } catch (e) {}
  return { response, body: parsed };
}

function firestoreInt(fields, name) {
  const raw = fields && fields[name] && fields[name].integerValue;
  const value = Number(raw || 0);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

async function rollbackTransaction(base, accessToken, transaction) {
  try {
    await firestoreRequest(base + ':rollback', accessToken, { transaction });
  } catch (e) { /* Expired/aborted transactions need no further cleanup. */ }
}

async function consumeQuota(projectId, serviceAccount, uid) {
  const accessToken = await firestoreAccessToken(serviceAccount);
  const project = encodeURIComponent(projectId);
  const base = 'https://firestore.googleapis.com/v1/projects/' + project + '/databases/(default)/documents';
  const documentName = 'projects/' + project + '/databases/(default)/documents/' +
    QUOTA_COLLECTION + '/' + encodeURIComponent(uid);
  const today = new Date().toISOString().slice(0, 10);
  const minute = Math.floor(Date.now() / 60000);

  for (let attempt = 0; attempt < 4; attempt++) {
    const begun = await firestoreRequest(base + ':beginTransaction', accessToken,
      { options: { readWrite: {} } });
    if (!begun.response.ok || !begun.body || typeof begun.body.transaction !== 'string') {
      fail(503, 'quota-store-unavailable', 'The shared AI quota store is not available.');
    }
    const transaction = begun.body.transaction;
    const url = base + '/' + QUOTA_COLLECTION + '/' + encodeURIComponent(uid) +
      '?transaction=' + encodeURIComponent(transaction);
    const read = await firestoreRequest(url, accessToken);
    if (!read.response.ok && read.response.status !== 404) {
      await rollbackTransaction(base, accessToken, transaction);
      fail(503, 'quota-store-unavailable', 'The shared AI quota store is not available.');
    }

    if (read.response.ok && (!read.body || !read.body.updateTime)) {
      await rollbackTransaction(base, accessToken, transaction);
      fail(503, 'quota-store-unavailable', 'The shared AI quota store is not available.');
    }
    const fields = (read.body && read.body.fields) || {};
    const sameDay = fields.day && fields.day.stringValue === today;
    const sameMinute = sameDay && firestoreInt(fields, 'minute') === minute;
    const dailyCount = sameDay ? firestoreInt(fields, 'dailyCount') : 0;
    const minuteCount = sameMinute ? firestoreInt(fields, 'minuteCount') : 0;
    if (dailyCount >= DAILY_LIMIT) {
      await rollbackTransaction(base, accessToken, transaction);
      fail(429, 'daily-limit', 'The shared AI daily allowance is used. Add your own Gemini key or try again tomorrow.');
    }
    if (minuteCount >= MINUTE_LIMIT) {
      await rollbackTransaction(base, accessToken, transaction);
      fail(429, 'minute-limit', 'Too many shared AI requests at once. Wait a minute and try again.');
    }

    const write = {
      update: {
        name: documentName,
        fields: {
          day: { stringValue: today },
          dailyCount: { integerValue: String(dailyCount + 1) },
          minute: { integerValue: String(minute) },
          minuteCount: { integerValue: String(minuteCount + 1) },
          updatedAt: { timestampValue: new Date().toISOString() }
        }
      },
      updateMask: { fieldPaths: ['day', 'dailyCount', 'minute', 'minuteCount', 'updatedAt'] },
      currentDocument: read.response.status === 404
        ? { exists: false }
        : { updateTime: read.body.updateTime }
    };
    const committed = await firestoreRequest(base + ':commit', accessToken, { writes: [write], transaction });
    if (committed.response.ok) {
      return { dailyRemaining: Math.max(0, DAILY_LIMIT - dailyCount - 1) };
    }

    const status = committed.body && committed.body.error && committed.body.error.status;
    if (committed.response.status === 409 || status === 'ABORTED' || status === 'FAILED_PRECONDITION') continue;
    await rollbackTransaction(base, accessToken, transaction);
    fail(503, 'quota-store-unavailable', 'The shared AI quota store is not available.');
  }
  fail(503, 'quota-store-busy', 'Shared AI is busy. Please try again in a moment.');
}

async function authorizeAndConsume(req, config) {
  const identity = await verifyFirebaseIdToken(req, config.projectId);
  const quota = await consumeQuota(config.projectId, config.serviceAccount, identity.uid);
  return { identity, quota };
}

module.exports = {
  ApiError,
  fail,
  loadConfig,
  applyCors,
  verifyFirebaseIdToken,
  consumeQuota,
  authorizeAndConsume,
  DAILY_LIMIT,
  MINUTE_LIMIT
};
