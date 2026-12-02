'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateWebhookUrl, maskWebhookUrl, buildPayload, postWebhook, retryAfterMs } = require('../lib/discord');

const URL_OK = 'https://discord.com/api/webhooks/123456789012345678/abcDEF_-xyz';

test('validateWebhookUrl: only Discord webhook URLs, query/hash dropped', () => {
  assert.equal(validateWebhookUrl(`  ${URL_OK}?wait=true#x `), URL_OK);
  assert.equal(validateWebhookUrl('https://canary.discord.com/api/v10/webhooks/1/tok'), 'https://canary.discord.com/api/v10/webhooks/1/tok');
  assert.equal(validateWebhookUrl('https://discordapp.com/api/webhooks/1/tok/'), 'https://discordapp.com/api/webhooks/1/tok');
  for (const bad of ['http://discord.com/api/webhooks/1/t', 'https://evil.com/api/webhooks/1/t', 'https://discord.com.evil.com/api/webhooks/1/t', 'https://discord.com/api/channels/1', 'not a url', '']) {
    assert.throws(() => validateWebhookUrl(bad), /Discord webhook|not a URL/, bad);
  }
});

test('maskWebhookUrl never shows the token', () => {
  const m = maskWebhookUrl(URL_OK);
  assert.equal(m, 'Discord webhook …5678');
  assert.ok(!m.includes('abcDEF'));
});

test('buildPayload: pings off by default, content capped at 2000', () => {
  assert.deepEqual(buildPayload({ content: 'hi @everyone' }), { content: 'hi @everyone', allowed_mentions: { parse: [] } });
  assert.deepEqual(buildPayload({ content: 'x', username: 'Bot', allowMentions: true }), { content: 'x', username: 'Bot', allowed_mentions: { parse: ['roles', 'users'] } });
  assert.equal(buildPayload({ content: 'y'.repeat(2500) }).content.length, 2000);
});

test('postWebhook: 204 ok, posts the payload to the clean URL', async () => {
  const posts = [];
  const r = await postWebhook(URL_OK + '?x=1', { content: 'a' }, { post: async (u, p) => (posts.push([u, p]), { status: 204, headers: {}, body: '' }) });
  assert.deepEqual(r, { ok: true, attempts: 1 });
  assert.deepEqual(posts, [[URL_OK, { content: 'a' }]]);
});

test('postWebhook: 429 waits retry_after (body or header) and retries', async () => {
  const waits = [];
  const answers = [
    { status: 429, headers: {}, body: JSON.stringify({ message: 'You are being rate limited.', retry_after: 1.5, global: false }) },
    { status: 429, headers: { 'retry-after': '2' }, body: 'nope' },
    { status: 200, headers: {}, body: '{}' },
  ];
  const r = await postWebhook(URL_OK, { content: 'a' }, { post: async () => answers.shift(), sleep: async (ms) => waits.push(ms) });
  assert.deepEqual(r, { ok: true, attempts: 3 });
  assert.deepEqual(waits, [1600, 2100]);
  assert.equal(retryAfterMs({ headers: {}, body: '' }), 2000);
});

test('postWebhook: gives up on endless 429, refuses huge waits, readable 4xx/5xx errors', async () => {
  await assert.rejects(postWebhook(URL_OK, {}, { post: async () => ({ status: 429, headers: {}, body: '{"retry_after":0.1}' }), sleep: async () => {} }), /rate limit \(429\)/);
  await assert.rejects(postWebhook(URL_OK, {}, { post: async () => ({ status: 429, headers: {}, body: '{"retry_after":600}' }), sleep: async () => {} }), /asked to wait 600 s/);
  await assert.rejects(postWebhook(URL_OK, {}, { post: async () => ({ status: 404, headers: {}, body: '{"message":"Unknown Webhook","code":10015}' }) }), /rejected the webhook \(404: Unknown Webhook\)/);
  await assert.rejects(postWebhook(URL_OK, {}, { post: async () => ({ status: 400, headers: {}, body: '{"message":"Cannot send an empty message"}' }) }), /answered 400: Cannot send an empty message/);
  let n = 0;
  const r = await postWebhook(URL_OK, {}, { post: async () => (++n === 1 ? { status: 502, headers: {}, body: '' } : { status: 204, headers: {}, body: '' }), sleep: async () => {} });
  assert.equal(r.attempts, 2);
  let m = 0;
  await assert.rejects(postWebhook(URL_OK, {}, { post: async () => (m++, Promise.reject(new Error('ECONNRESET'))), sleep: async () => {} }), /Couldn't reach Discord: ECONNRESET/);
  assert.equal(m, 4);
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(postWebhook(URL_OK, {}, { post: async () => ({ status: 204 }), signal: ac.signal }), /Cancelled/);
  await assert.rejects(postWebhook('https://example.com/hook', {}, { post: async () => ({ status: 204 }) }), /Not a Discord webhook/);
});
