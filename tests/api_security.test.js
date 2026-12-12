'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const security = require('../api/_lib/security');
const sharedAI = require('../api/_lib/ai');
const handler = require('../api/ai');

const PROJECT = 'circuitlens-test';
const ORIGIN = 'https://circuitlens.example';
const GEMINI_KEY = 'test-server-only-google-ai-studio-key';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = Object.assign({}, publicKey.export({ format: 'jwk' }), {
  kid: 'circuitlens-test-key', alg: 'RS256', use: 'sig'
});
const serviceAccount = {
  type: 'service_account',
  project_id: PROJECT,
  client_email: 'circuitlens-api@circuitlens-test.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' })
};

function base64url(value) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function makeToken(overrides) {
  const now = Math.floor(Date.now() / 1000);
  const claims = Object.assign({
    aud: PROJECT,
    iss: 'https://securetoken.google.com/' + PROJECT,
    sub: 'firebase-user-123',
    email: 'student@example.com',
    email_verified: true,
    iat: now,
    exp: now + 3600,
    auth_time: now - 30
  }, overrides || {});
  const unsigned = base64url({ alg: 'RS256', typ: 'JWT', kid: publicJwk.kid }) + '.' + base64url(claims);
  return unsigned + '.' + crypto.sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url');
}

function response(status, body, cacheControl) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => name.toLowerCase() === 'cache-control' ? (cacheControl || 'public, max-age=300') : null },
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

class MockResponse {
  constructor() { this.headers = {}; this.statusCode = 200; this.body = null; this.ended = false; }
  setHeader(name, value) { this.headers[name] = value; }
  status(code) { this.statusCode = code; return this; }
  json(body) { this.body = body; return this; }
  end() { this.ended = true; return this; }
}

test('legacy shared-AI routes reuse the guarded handler and bounded body parser', () => {
  assert.strictEqual(require('../api/explain'), handler);
  assert.strictEqual(require('../api/read-circuit'), handler);
  assert.equal(handler.config.api.bodyParser.sizeLimit, '8mb');
});

function setServerEnv() {
  process.env.FIREBASE_PROJECT_ID = PROJECT;
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify(serviceAccount);
  process.env.GOOGLE_AI_STUDIO_API_KEY = GEMINI_KEY;
  process.env.GEMINI_API_KEY = 'legacy-paid-key-must-not-be-used';
  process.env.CIRCUITLENS_ALLOWED_ORIGINS = ORIGIN;
  // These must never be selected as fallback shared providers.
  process.env.OPENAI_API_KEY = 'must-not-be-used';
  process.env.ANTHROPIC_API_KEY = 'must-not-be-used';
  process.env.GROQ_API_KEY = 'must-not-be-used';
}

function request(body, token, origin) {
  return {
    method: 'POST',
    headers: {
      origin: origin === undefined ? ORIGIN : origin,
      authorization: token ? 'Bearer ' + token : ''
    },
    body
  };
}

async function invoke(req) {
  const res = new MockResponse();
  await handler(req, res);
  return res;
}

test('shared API is origin-bound, authenticated, and uses the server-side quota', async () => {
  const envNames = ['FIREBASE_PROJECT_ID', 'FIREBASE_SERVICE_ACCOUNT_JSON', 'GOOGLE_AI_STUDIO_API_KEY',
    'GEMINI_API_KEY', 'CIRCUITLENS_ALLOWED_ORIGINS', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GROQ_API_KEY'];
  const savedEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  for (const name of envNames) delete process.env[name];
  assert.throws(() => security.loadConfig(), (error) => error.status === 503 && error.code === 'shared-ai-not-configured');
  setServerEnv();
  assert.equal(security.loadConfig().geminiKey, GEMINI_KEY,
    'the API must prefer only the AI Studio-specific server variable');
  const priorFetch = global.fetch;
  const calls = { models: 0, generate: 0, commits: 0, rollbacks: 0, quotaMode: 'fresh', modelsUsed: [] };
  const token = makeToken();

  global.fetch = async (input, options) => {
    const url = String(input);
    if (url.includes('securetoken@system.gserviceaccount.com')) {
      return response(200, { keys: [publicJwk] });
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return response(200, { access_token: 'mock-firestore-access-token', expires_in: 3600 });
    }
    if (url.includes(':beginTransaction')) {
      return response(200, { transaction: 'transaction-' + (calls.commits + calls.rollbacks + 1) });
    }
    if (url.includes('/' + 'circuitlensAiQuotas/')) {
      if (calls.quotaMode === 'daily' || calls.quotaMode === 'minute') {
        return response(200, { updateTime: new Date().toISOString(), fields: {
          day: { stringValue: new Date().toISOString().slice(0, 10) },
          dailyCount: { integerValue: calls.quotaMode === 'daily' ? '40' : '4' },
          minute: { integerValue: String(Math.floor(Date.now() / 60000)) },
          minuteCount: { integerValue: calls.quotaMode === 'minute' ? '8' : '1' }
        } });
      }
      return response(404, { error: { status: 'NOT_FOUND' } });
    }
    if (url.includes(':rollback')) {
      calls.rollbacks++;
      return response(200, {});
    }
    if (url.includes(':commit')) {
      calls.commits++;
      const payload = JSON.parse(options.body);
      const fields = payload.writes[0].update.fields;
      assert.equal(fields.dailyCount.integerValue, '1');
      assert.equal(options.headers.Authorization, 'Bearer mock-firestore-access-token');
      return response(200, { writeResults: [{}] });
    }
    if (url.includes('generativelanguage.googleapis.com/v1beta/models?pageSize=200')) {
      calls.models++;
      assert.equal(options.headers['x-goog-api-key'], GEMINI_KEY);
      assert.equal(url.includes(GEMINI_KEY), false, 'provider key must not be placed in the URL');
      return response(200, { models: [
        { name: 'models/gemini-5.0-pro', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-4.0-flash-lite', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3.0-flash', supportedGenerationMethods: ['generateContent'] }
      ] });
    }
    if (url.includes(':generateContent')) {
      calls.generate++;
      calls.modelsUsed.push(decodeURIComponent(url.split('/models/')[1].split(':')[0]));
      assert.equal(options.headers['x-goog-api-key'], GEMINI_KEY);
      const input = JSON.parse(options.body);
      assert.equal(input.generationConfig.responseMimeType, 'application/json');
      return response(200, { candidates: [{
        finishReason: 'STOP',
        content: { parts: [{ text: '{"working":["A tested answer."],"keyPoints":["Flash stays the default."]}' }] }
      }] });
    }
    throw new Error('unexpected network request: ' + url);
  };

  try {
    const badOrigin = await invoke(request({ task: 'complete', prompt: 'explain' }, token, 'https://attacker.example'));
    assert.equal(badOrigin.statusCode, 403);
    assert.equal(badOrigin.headers['Access-Control-Allow-Origin'], undefined);
    assert.equal(calls.models, 0);

    const noToken = await invoke(request({ task: 'complete', prompt: 'explain' }, '', ORIGIN));
    assert.equal(noToken.statusCode, 401);
    assert.equal(noToken.body.error, 'sign-in-required');
    assert.equal(calls.models, 0);

    const flash = await invoke(request({
      task: 'complete', prompt: 'Explain the circuit.', json: true,
      key: 'AIzaSyUSER-SUPPLIED-KEY-that-must-not-be-used'
    }, token));
    assert.equal(flash.statusCode, 200, JSON.stringify(flash.body));
    assert.equal(flash.body.provider, 'gemini');
    assert.equal(flash.body.quota.dailyRemaining, 39);
    assert.match(flash.body.model, /flash/i);
    assert.doesNotMatch(flash.body.model, /pro/i);
    assert.equal(flash.headers['Access-Control-Allow-Origin'], ORIGIN);
    assert.equal(flash.headers['Cache-Control'], 'no-store');

    const pro = await invoke(request({ task: 'complete', prompt: 'Give a deeper explanation.', depth: 'deep' }, token));
    assert.equal(pro.statusCode, 200, JSON.stringify(pro.body));
    assert.match(pro.body.model, /pro/i);
    assert.equal(calls.generate, 2);
    assert.deepEqual(calls.modelsUsed.map((x) => /pro/i.test(x)), [false, true]);

    calls.quotaMode = 'daily';
    const exhausted = await invoke(request({ task: 'complete', prompt: 'one more request' }, token));
    assert.equal(exhausted.statusCode, 429);
    assert.equal(exhausted.body.error, 'daily-limit');
    assert.equal(calls.generate, 2, 'quota rejection must happen before contacting Google AI');
    assert.equal(calls.rollbacks, 1);

    calls.quotaMode = 'minute';
    const burst = await invoke(request({ task: 'complete', prompt: 'too fast' }, token));
    assert.equal(burst.statusCode, 429);
    assert.equal(burst.body.error, 'minute-limit');
    assert.equal(calls.generate, 2);
    assert.equal(calls.rollbacks, 2);

    const invalid = await invoke(request({ task: 'complete', prompt: 'read photo', image: 'data:image/svg+xml;base64,PHN2Zz4=' }, token));
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.body.error, 'invalid-image');

    const unverified = await invoke(request({ task: 'complete', prompt: 'no call' }, makeToken({ email_verified: false })));
    assert.equal(unverified.statusCode, 401);
    assert.equal(unverified.body.error, 'invalid-token');

    const expiredToken = makeToken({ exp: Math.floor(Date.now() / 1000) - 600 });
    const expired = await invoke(request({ task: 'complete', prompt: 'no call' }, expiredToken));
    assert.equal(expired.statusCode, 401);
    assert.equal(expired.body.error, 'invalid-token');

    assert.equal(calls.models, 2);
    assert.equal(calls.commits, 2);
  } finally {
    global.fetch = priorFetch;
    for (const name of envNames) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  }
});

test('shared quota and model-selection guards reject unsafe inputs', () => {
  assert.throws(() => sharedAI.validateBody({ task: 'complete', prompt: '' }),
    (error) => error.status === 400 && error.code === 'invalid-request');
  assert.throws(() => sharedAI.validateBody({ task: 'chat', prompt: 'system', question: 'ask', messages: [] , depth: 'reasoning' }),
    (error) => error.status === 400 && error.code === 'invalid-request');
  assert.throws(() => sharedAI.validateBody({ task: 'complete', prompt: 'read', image: 'data:image/svg+xml;base64,PHN2Zz4=' }),
    (error) => error.status === 400 && error.code === 'invalid-image');

  const models = [
    { name: 'models/gemini-5.0-pro', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-4.0-flash-lite', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.0-flash', supportedGenerationMethods: ['generateContent'] }
  ];
  assert.equal(sharedAI.chooseModel(models, 'flash'), 'gemini-3.0-flash');
  assert.equal(sharedAI.chooseModel(models, 'deep'), 'gemini-5.0-pro');
  assert.throws(() => sharedAI.chooseModel([models[0]], 'flash'),
    (error) => error.status === 503 && error.code === 'flash-unavailable');
});
