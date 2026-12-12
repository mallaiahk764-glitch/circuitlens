'use strict';

const security = require('./security');

const GEMINI_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200';
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models/';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PROMPT_CHARS = 40000;
const MAX_CHAT_CONTEXT_CHARS = 64000;

function apiError(res, error) {
  const status = Number(error && error.status) || 500;
  const known = status >= 400 && status <= 599 && error && error.code;
  const code = known ? error.code : 'server-error';
  const message = known ? error.message : 'Shared AI is temporarily unavailable.';
  return res.status(status).json({ ok: false, error: code, message });
}

function validateBody(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    security.fail(400, 'invalid-request', 'Send a JSON object.');
  }
  const task = raw.task === 'chat' ? 'chat' : raw.task === 'complete' ? 'complete' : '';
  if (!task) security.fail(400, 'invalid-request', 'The AI request type is not supported.');
  if (raw.depth !== undefined && raw.depth !== 'flash' && raw.depth !== 'deep') {
    security.fail(400, 'invalid-request', 'The requested model depth is not supported.');
  }
  const depth = raw.depth === 'deep' ? 'deep' : 'flash';

  if (task === 'complete') {
    if (typeof raw.prompt !== 'string' || !raw.prompt.trim() || raw.prompt.length > MAX_PROMPT_CHARS) {
      security.fail(400, 'invalid-request', 'The AI prompt is empty or too long.');
    }
    let image = null;
    if (raw.image !== undefined && raw.image !== null && raw.image !== '') {
      if (typeof raw.image !== 'string') security.fail(400, 'invalid-image', 'The image format is not supported.');
      const match = raw.image.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
      if (!match || match[2].length % 4 !== 0) security.fail(400, 'invalid-image', 'Use a JPEG, PNG, or WebP image.');
      const padding = match[2].endsWith('==') ? 2 : match[2].endsWith('=') ? 1 : 0;
      const imageBytes = Math.floor(match[2].length * 3 / 4) - padding;
      if (imageBytes > MAX_IMAGE_BYTES) security.fail(413, 'image-too-large', 'Keep the image under 5 MB.');
      image = { mime: 'image/' + match[1], base64: match[2] };
    }
    return { task, depth, prompt: raw.prompt, image, json: raw.json !== false };
  }

  if (typeof raw.prompt !== 'string' || !raw.prompt.trim() || raw.prompt.length > 24000 ||
      typeof raw.question !== 'string' || !raw.question.trim() || raw.question.length > 2000 ||
      !Array.isArray(raw.messages) || raw.messages.length > 12) {
    security.fail(400, 'invalid-request', 'The tutor request is empty or too long.');
  }
  const messages = [];
  let chars = raw.prompt.length + raw.question.length;
  for (const row of raw.messages) {
    if (!row || (row.role !== 'user' && row.role !== 'assistant') || typeof row.content !== 'string') continue;
    const content = row.content.slice(0, 4000);
    chars += content.length;
    messages.push({ role: row.role, content });
  }
  if (chars > MAX_CHAT_CONTEXT_CHARS) security.fail(400, 'invalid-request', 'The tutor context is too long.');
  return { task, depth, prompt: raw.prompt, question: raw.question, messages };
}

function modelVersion(name) {
  const match = name.match(/^gemini-(\d+(?:\.\d+)?)/i);
  return match ? Number(match[1]) : 0;
}

function chooseModel(models, depth) {
  const mode = depth === 'deep' ? 'pro' : 'flash';
  const candidates = (models || []).filter((model) => {
    const name = String(model && model.name || '').replace(/^models\//, '');
    const methods = model && model.supportedGenerationMethods || [];
    return /^[A-Za-z0-9._-]+$/.test(name) && methods.includes('generateContent') &&
      new RegExp(mode, 'i').test(name) && !/(embedding|imagen|veo|tts|audio|live|native|aqa|gemma)/i.test(name);
  });
  candidates.sort((a, b) => {
    const an = String(a.name || '').replace(/^models\//, '');
    const bn = String(b.name || '').replace(/^models\//, '');
    const stableA = /preview|experimental|\bexp\b/i.test(an) ? 0 : 1;
    const stableB = /preview|experimental|\bexp\b/i.test(bn) ? 0 : 1;
    const liteA = /flash-lite/i.test(an) ? 0 : 1;
    const liteB = /flash-lite/i.test(bn) ? 0 : 1;
    return stableB - stableA || liteB - liteA || modelVersion(bn) - modelVersion(an) || an.localeCompare(bn);
  });
  if (!candidates.length) {
    security.fail(503, mode === 'pro' ? 'pro-unavailable' : 'flash-unavailable',
      mode === 'pro'
        ? 'No Pro model is available for this key. Try Flash or add your own key.'
        : 'No Flash model is available for the shared key right now.');
  }
  return String(candidates[0].name).replace(/^models\//, '');
}

async function fetchWithTimeout(url, options, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms || 22000);
  try { return await fetch(url, Object.assign({}, options || {}, { signal: controller.signal })); }
  finally { clearTimeout(timer); }
}

async function googleJson(url, key, options) {
  let response;
  try {
    response = await fetchWithTimeout(url, Object.assign({}, options || {}, {
      headers: Object.assign({ 'Content-Type': 'application/json', 'x-goog-api-key': key }, options && options.headers || {})
    }), 22000);
  } catch (e) {
    security.fail(502, 'google-ai-unavailable', 'Google AI could not be reached. Try again in a moment.');
  }
  let body = null;
  try { body = await response.json(); } catch (e) {}
  if (!response.ok) {
    if (response.status === 429) {
      security.fail(429, 'google-ai-quota', 'The Google AI free-tier limit is busy. Wait a moment or use your own key.');
    }
    security.fail(502, 'google-ai-unavailable', 'Google AI could not complete this request.');
  }
  return body || {};
}

async function listModels(key) {
  const result = await googleJson(GEMINI_MODELS_URL, key, { method: 'GET', headers: { Accept: 'application/json' } });
  return Array.isArray(result.models) ? result.models : [];
}

function geminiRequestBody(input) {
  if (input.task === 'chat') {
    const contents = input.messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }]
    }));
    contents.push({ role: 'user', parts: [{ text: input.question }] });
    return {
      systemInstruction: { parts: [{ text: input.prompt }] },
      contents,
      generationConfig: {
        temperature: input.depth === 'deep' ? 0.3 : 0.4,
        maxOutputTokens: input.depth === 'deep' ? 4096 : 2048
      }
    };
  }
  const parts = [{ text: input.prompt }];
  if (input.image) parts.push({ inline_data: { mime_type: input.image.mime, data: input.image.base64 } });
  const generationConfig = {
    temperature: 0.15,
    maxOutputTokens: 8192
  };
  if (input.json) generationConfig.responseMimeType = 'application/json';
  return { contents: [{ parts }], generationConfig };
}

async function callGoogleAI(input, key) {
  const model = chooseModel(await listModels(key), input.depth);
  const url = GEMINI_BASE_URL + encodeURIComponent(model) + ':generateContent';
  const result = await googleJson(url, key, {
    method: 'POST',
    body: JSON.stringify(geminiRequestBody(input))
  });
  const candidate = result.candidates && result.candidates[0] || {};
  const text = (candidate.content && candidate.content.parts || [])
    .map((part) => typeof part.text === 'string' ? part.text : '').join('');
  const finish = String(candidate.finishReason || '');
  if (finish === 'MAX_TOKENS') {
    security.fail(502, 'output-truncated', 'Google AI reached the response limit. Try a simpler image or question.');
  }
  if (!text || finish === 'SAFETY' || finish === 'RECITATION' || finish === 'PROHIBITED_CONTENT') {
    security.fail(502, finish === 'SAFETY' ? 'safety-block' : 'empty-response',
      finish === 'SAFETY' ? 'Google AI declined this request. Try a different question or image.' : 'Google AI returned no usable answer. Try again.');
  }
  return { ok: true, text, provider: 'gemini', model };
}

async function handler(req, res) {
  let config;
  try {
    config = security.loadConfig();
    security.applyCors(req, res, config);
  } catch (e) { return apiError(res, e); }

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'method-not-allowed', message: 'POST only.' });
  }
  const length = Number(req.headers && req.headers['content-length'] || 0);
  if (Number.isFinite(length) && length > 7.5 * 1024 * 1024) {
    return res.status(413).json({ ok: false, error: 'request-too-large', message: 'Keep the request under 7.5 MB.' });
  }

  try {
    const input = validateBody(req.body);
    const authorization = await security.authorizeAndConsume(req, config);
    const result = await callGoogleAI(input, config.geminiKey);
    result.quota = authorization.quota;
    return res.status(200).json(result);
  } catch (e) { return apiError(res, e); }
}

module.exports = { handler, validateBody, chooseModel, geminiRequestBody, callGoogleAI };
