'use strict';
// Discord webhook posts: URL validation, payload, 429 (rate limit) retries.

const https = require('https');

const HOSTS = new Set(['discord.com', 'discordapp.com', 'ptb.discord.com', 'canary.discord.com']);
const MAX_CONTENT = 2000;

/** Only Discord webhook URLs: https://discord.com/api/webhooks/<id>/<token> (also ptb / canary / discordapp). */
function validateWebhookUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    throw new Error('That is not a URL. Copy the webhook URL from Discord: channel → Edit Channel → Integrations → Webhooks.');
  }
  if (u.protocol !== 'https:' || !HOSTS.has(u.hostname.toLowerCase()) || !/^\/api(\/v\d+)?\/webhooks\/\d+\/[\w-]+\/?$/.test(u.pathname)) {
    throw new Error('Not a Discord webhook URL (https://discord.com/api/webhooks/…).');
  }
  u.search = '';
  u.hash = '';
  return u.toString().replace(/\/$/, '');
}

/** A short, safe label for the UI ("discord.com/…/1234…5678"). */
function maskWebhookUrl(url) {
  const m = /webhooks\/(\d+)\//.exec(url || '');
  if (!m) return 'Discord webhook';
  const id = m[1];
  return `Discord webhook …${id.slice(-4)}`;
}

/** Payload with pings disabled unless asked: a release note must never @everyone by accident. */
function buildPayload({ content, username, allowMentions = false }) {
  const body = { content: String(content || '').slice(0, MAX_CONTENT) };
  if (username) body.username = String(username).slice(0, 80);
  body.allowed_mentions = allowMentions ? { parse: ['roles', 'users'] } : { parse: [] };
  return body;
}

/** Default transport: POST JSON with https; resolves { status, headers, body }. */
function httpsPost(url, json, { timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(json));
    const req = https.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, 'User-Agent': 'ViceBuildPipeline (vice-module, 0.1)' }, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('Discord did not answer in time.')));
    req.on('error', reject);
    req.end(data);
  });
}

function retryAfterMs(res) {
  try {
    const j = JSON.parse(res.body || '{}');
    if (j && Number(j.retry_after) >= 0) return Math.ceil(Number(j.retry_after) * 1000);
  } catch {
    /* not JSON */
  }
  const h = res.headers && (res.headers['retry-after'] || res.headers['x-ratelimit-reset-after']);
  if (h != null && !Number.isNaN(Number(h))) return Math.ceil(Number(h) * 1000);
  return 2000;
}

/**
 * Posts and retries on 429 (waiting what Discord asks, up to `maxWaitMs` each) and once on 5xx.
 * Resolves { ok: true, attempts }; rejects with a readable message.
 */
async function postWebhook(url, payload, { post = httpsPost, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxAttempts = 4, maxWaitMs = 60000, signal } = {}) {
  const target = validateWebhookUrl(url);
  let lastErr = null;
  let serverErrors = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal && signal.aborted) throw new Error('Cancelled.');
    let res;
    try {
      res = await post(target, payload);
    } catch (err) {
      lastErr = new Error(`Couldn't reach Discord: ${err.message}`);
      if (attempt < maxAttempts) {
        await sleep(1000 * attempt);
        continue;
      }
      throw lastErr;
    }
    if (res.status >= 200 && res.status < 300) return { ok: true, attempts: attempt };
    if (res.status === 429) {
      const wait = retryAfterMs(res);
      if (wait > maxWaitMs) throw new Error(`Discord rate limit: asked to wait ${Math.round(wait / 1000)} s. Try again later.`);
      lastErr = new Error('Discord rate limit (429) — gave up after retrying.');
      if (attempt < maxAttempts) await sleep(wait + 100);
      continue;
    }
    if (res.status >= 500 && serverErrors < 1) {
      serverErrors++;
      lastErr = new Error(`Discord error ${res.status}.`);
      await sleep(1500);
      continue;
    }
    let detail = '';
    try {
      const j = JSON.parse(res.body || '{}');
      detail = j.message ? `: ${j.message}` : '';
    } catch {
      detail = '';
    }
    if (res.status === 401 || res.status === 404) throw new Error(`Discord rejected the webhook (${res.status}${detail}). It may have been deleted — set it again.`);
    throw new Error(`Discord answered ${res.status}${detail}.`);
  }
  throw lastErr || new Error('Discord post failed.');
}

module.exports = { HOSTS, MAX_CONTENT, validateWebhookUrl, maskWebhookUrl, buildPayload, httpsPost, postWebhook, retryAfterMs };
