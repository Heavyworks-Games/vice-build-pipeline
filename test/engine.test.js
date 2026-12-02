'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Run, CancelledError } = require('../lib/engine');

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

function fakeExecutors(log) {
  return {
    ok: { label: (s) => `OK ${s.id}`, run: async (s, io) => (log.push(s.id), io.log(`ran ${s.id}`), io.set(s.id, true), { detail: `did ${s.id}` }) },
    fail: { label: () => 'Fails', run: async () => (log.push('fail'), Promise.reject(new Error('boom'))) },
    slow: {
      label: () => 'Slow',
      run: (s, io) =>
        new Promise((resolve, reject) => {
          log.push('slow-start');
          const t = setTimeout(resolve, 5000);
          io.signal.addEventListener('abort', () => {
            clearTimeout(t);
            log.push('slow-aborted');
            reject(new CancelledError());
          });
        }),
    },
    stuck: { label: () => 'Ignores Stop', run: () => new Promise(() => {}) },
    review: { label: () => 'Review', run: async (s, io) => ({ detail: (await io.review('- a\n- b')).notes }) },
    version: { label: () => 'Version', run: async (s, io) => (io.set('version', io.overrides.version || '1.0.0'), {}) },
  };
}

const pipe = (steps) => ({ id: 'p1', name: 'Test', steps: steps.map((s, i) => (typeof s === 'string' ? { id: `${s}${i}`, type: s, enabled: true } : { id: `${s.type}${i}`, enabled: true, ...s })) });

test('runs enabled steps in order, records status/detail/log, skips disabled ones', async () => {
  const log = [];
  const updates = [];
  const run = new Run({ pipeline: pipe(['ok', { type: 'ok', enabled: false }, 'ok']), executors: fakeExecutors(log) });
  run.on('update', (s) => updates.push(s.status));
  const snap = await run.start();
  assert.equal(snap.status, 'succeeded');
  assert.deepEqual(log, ['ok0', 'ok2']);
  assert.deepEqual(snap.steps.map((s) => s.status), ['done', 'skipped', 'done']);
  assert.equal(snap.steps[0].detail, 'did ok0');
  assert.equal(snap.steps[0].label, 'OK ok0');
  assert.equal(snap.ctx.ok0, true);
  assert.equal(snap.error, '');
  assert.ok(updates.includes('running'));
  const full = run.snapshot(true);
  assert.deepEqual(full.steps[0].log, ['ran ok0']);
  await assert.rejects(run.start(), /already started/);
});

test('a failing step stops the run; later steps are "not-run"; optional failures only warn', async () => {
  const log = [];
  const snap = await new Run({ pipeline: pipe(['ok', 'fail', 'ok']), executors: fakeExecutors(log) }).start();
  assert.equal(snap.status, 'failed');
  assert.equal(snap.error, 'Fails: boom');
  assert.deepEqual(snap.steps.map((s) => s.status), ['done', 'failed', 'not-run']);
  assert.deepEqual(log, ['ok0', 'fail']);

  const log2 = [];
  const snap2 = await new Run({ pipeline: pipe(['ok', { type: 'fail', optional: true }, 'ok']), executors: fakeExecutors(log2) }).start();
  assert.equal(snap2.status, 'succeeded');
  assert.deepEqual(snap2.warnings, ['Fails: boom']);
  assert.deepEqual(snap2.steps.map((s) => s.status), ['done', 'failed', 'done']);

  const snap3 = await new Run({ pipeline: pipe(['nope']), executors: fakeExecutors([]) }).start();
  assert.equal(snap3.status, 'failed');
  assert.match(snap3.error, /Unknown step type "nope"/);
});

test('Stop aborts the running step (signal) and cancels the rest', async () => {
  const log = [];
  const run = new Run({ pipeline: pipe(['ok', 'slow', 'ok']), executors: fakeExecutors(log) });
  const p = run.start();
  await tick(20);
  assert.equal(run.cancel(), true);
  const snap = await p;
  assert.equal(snap.status, 'cancelled');
  assert.equal(snap.error, 'Stopped by you.');
  assert.deepEqual(snap.steps.map((s) => s.status), ['done', 'cancelled', 'cancelled']);
  assert.deepEqual(log, ['ok0', 'slow-start', 'slow-aborted']);
  assert.equal(run.cancel(), false, 'already finished');
});

test('Stop also ends a step that ignores the signal', async () => {
  const run = new Run({ pipeline: pipe(['stuck', 'ok']), executors: fakeExecutors([]) });
  const p = run.start();
  await tick(10);
  run.cancel('Vice closed.');
  const snap = await p;
  assert.equal(snap.status, 'cancelled');
  assert.equal(snap.error, 'Vice closed.');
  assert.deepEqual(snap.steps.map((s) => s.status), ['cancelled', 'cancelled']);
});

test('review: waits, approve with edited notes continues; reject stops', async () => {
  const run = new Run({ pipeline: pipe(['review', 'ok']), executors: fakeExecutors([]) });
  const reviews = [];
  run.on('review', (r) => reviews.push(r));
  const p = run.start();
  await tick(10);
  const waiting = run.snapshot();
  assert.deepEqual(waiting.waiting, { stepId: 'review0', kind: 'review', notes: '- a\n- b' });
  assert.equal(waiting.steps[0].status, 'waiting');
  assert.equal(reviews.length, 1);
  assert.equal(run.resolveReview({ approve: true, notes: '- edited' }), true);
  const snap = await p;
  assert.equal(snap.status, 'succeeded');
  assert.equal(snap.ctx.notes, '- edited');
  assert.equal(snap.steps[0].detail, '- edited');
  assert.equal(snap.waiting, null);
  assert.equal(run.resolveReview({ approve: true }), false, 'nothing to review');

  const run2 = new Run({ pipeline: pipe(['review', 'ok']), executors: fakeExecutors([]) });
  const p2 = run2.start();
  await tick(10);
  run2.resolveReview({ approve: false });
  const s2 = await p2;
  assert.equal(s2.status, 'cancelled');
  assert.equal(s2.error, 'Patch notes not approved.');

  const run3 = new Run({ pipeline: pipe(['review']), executors: fakeExecutors([]) });
  const p3 = run3.start();
  await tick(10);
  run3.cancel();
  assert.equal((await p3).status, 'cancelled');
});

test('overrides and initial context', async () => {
  const run = new Run({ pipeline: pipe(['version']), executors: fakeExecutors([]), overrides: { version: '2.0.0', notes: 'given' }, ctx: { lastVersion: '1.9.9' } });
  assert.equal(run.ctx.notes, 'given');
  const snap = await run.start();
  assert.equal(snap.ctx.version, '2.0.0');
  assert.equal(snap.ctx.lastVersion, '1.9.9');
  assert.ok(snap.ctx.startedAt > 0);
  assert.match(run.id, /^\d{8}-\d{6}-[a-z0-9]+$/);
});

test('logs are capped per step', async () => {
  const ex = { spam: { label: () => 'Spam', run: async (s, io) => io.log(Array.from({ length: 2500 }, (_, i) => `line ${i}`).join('\n')) } };
  const run = new Run({ pipeline: pipe(['spam']), executors: ex });
  await run.start();
  const full = run.snapshot(true);
  assert.equal(full.steps[0].log.length, 2000);
  assert.equal(full.steps[0].log[0], 'line 500');
  assert.equal(full.steps[0].logDropped, 500);
  assert.equal(full.steps[0].logLines, 2500);
});
