'use strict';
// backend.js with mocked `vice` / `electron`, fake Unity and SteamPipe Uploader (vice.modules.call)
// and a fake Discord transport (nothing leaves the machine).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

process.env.VICE_PIPELINE_POLL_MS = '5';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-backend-'));

// --- no real Discord: https.request is replaced for the whole test file
const https = require('https');
const discordPosts = [];
https.request = (url, opts, cb) => {
  const { EventEmitter } = require('events');
  const req = new EventEmitter();
  req.end = (data) => {
    discordPosts.push({ url: String(url), body: JSON.parse(String(data)) });
    const res = new EventEmitter();
    res.statusCode = 204;
    res.headers = {};
    setImmediate(() => {
      cb(res);
      res.emit('end');
    });
  };
  req.destroy = () => {};
  return req;
};

// --- fake partner modules
const modulesAvail = { unity: true, 'steampipe-uploader': true, 'agent-tools': true };
const calls = [];
const unity = { jobs: new Map(), result: 'succeeded' };
let upload = null;
async function fakeCall(id, name, args = []) {
  calls.push([id, name, args[0]]);
  const a = args[0] || {};
  if (id === 'agent-tools' && name === 'registerTools') return { registered: a.map((t) => 'build-pipeline_' + t.name), rejected: [] };
  if (id === 'unity') {
    if (name === 'projects') return [{ title: 'Food Cart', path: 'C:\\Games\\FoodCart', defaults: { version: '0.9.0' } }];
    if (name === 'build') {
      const job = { jobId: `j${unity.jobs.size + 1}`, status: 'running', project: 'Food Cart', projectPath: 'C:\\Games\\FoodCart', version: a.version, target: 'Win64', outputDir: a.outputDir || 'C:\\Games\\FoodCart\\Builds', n: 0 };
      unity.jobs.set(job.jobId, job);
      return { ...job };
    }
    if (name === 'job') {
      const j = unity.jobs.get(a.jobId);
      if (++j.n >= 2 && j.status === 'running') j.status = unity.result;
      return { ...j, logTail: [`line ${j.n}`] };
    }
    if (name === 'cancel') return { cancelled: true };
  }
  if (id === 'steampipe-uploader') {
    if (name === 'games') return [{ name: 'Food Cart', appId: '1000', depots: [{ id: '1001', path: 'D:\\Depot' }] }];
    if (name === 'suggestVersion') return { suggested: '1.4.0', reason: 'test' };
    if (name === 'upload') {
      upload = { args: a, n: 0 };
      return { entryId: 'e1', status: 'running', game: 'Food Cart' };
    }
    if (name === 'status') {
      upload.n++;
      return { entry: { entryId: 'e1', status: upload.n >= 2 ? 'success' : 'running', buildId: '777' } };
    }
  }
  throw Object.assign(new Error(`no export ${name}`), { code: 'NO_EXPORT' });
}

// --- mocks
const handlers = {};
const sent = [];
const cards = new Map();
const notifications = [];
const exportsMap = {};
const viceListeners = {};
const storage = {};
const opened = [];
const vice = {
  moduleId: 'build-pipeline',
  moduleDir: path.join(__dirname, '..'),
  dataDir: path.join(root, 'data'),
  ui: { send: (ch, payload) => sent.push([ch, payload]), open: async () => opened.push('self'), isOpen: () => false },
  notify: async (title, body, opts) => notifications.push({ title, body, opts }),
  storage: { get: (k, f) => (k in storage ? JSON.parse(JSON.stringify(storage[k])) : f), set: (k, v) => (storage[k] = JSON.parse(JSON.stringify(v))), delete: (k) => delete storage[k] },
  activity: {
    show: async (card) => cards.set(card.id, card),
    update: async (id, patch) => {
      if (!cards.has(id)) return;
      const next = { ...cards.get(id), ...patch };
      for (const k of Object.keys(patch)) if (patch[k] === null) delete next[k];
      cards.set(id, next);
    },
    close: async (id) => cards.delete(id),
  },
  exports: { handle: (name, fn) => (exportsMap[name] = fn), remove: () => {} },
  modules: {
    isAvailable: (id) => !!modulesAvail[id],
    call: (id, name, args, opts) => fakeCall(id, name, args, opts),
    list: () => [
      { id: 'unity', name: 'Unity', version: '0.2.0', uses: [], requires: [] },
      { id: 'steampipe-uploader', name: 'SteamPipe Uploader', version: '1.1.0', uses: [], requires: [] },
    ],
    open: async (id) => opened.push(['module', id]),
  },
  on: (ev, cb) => ((viceListeners[ev] = viceListeners[ev] || []).push(cb), () => {}),
  log: () => {},
};
const electron = {
  ipcMain: { handle: (ch, fn) => (handlers[ch] = fn) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: { openPath: async () => '' },
  clipboard: { writeText: () => {} },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('enc:' + Buffer.from(s).toString('base64')),
    decryptString: (b) => Buffer.from(String(b).slice(4), 'base64').toString(),
  },
  app: { on: () => {} },
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vice') return vice;
  if (request === 'electron') return electron;
  return origLoad.call(this, request, parent, isMain);
};

const backend = require('../backend');
const call = (method, ...args) => handlers.api({}, method, ...args);
const waitFor = async (fn, ms = 5000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timeout');
};
const action = (e) => (viceListeners['activity-action'] || []).forEach((cb) => cb(e));

test('registers three agent tools; exports guarded', async () => {
  await waitFor(() => calls.find((c) => c[1] === 'registerTools'));
  const reg = calls.find((c) => c[1] === 'registerTools')[2];
  assert.deepEqual(reg.map((t) => t.name), ['pipelines', 'run', 'status']);
  assert.ok(JSON.stringify(reg).length < 1500, 'tool specs cost tokens in every agent session');
  await assert.rejects(exportsMap['tool:pipelines']({ from: 'someone' }, {}), /Only for Agent Tools/);
});

test('state, templates, editing and the webhook secret', async () => {
  const st = await call('state');
  assert.deepEqual(st.pipelines, []);
  assert.equal(st.features.unity, true);
  assert.equal(st.features.encryption, true);
  assert.deepEqual(Object.keys(st.stepTypes), ['version', 'unity-build', 'unity-test', 'command', 'patch-notes', 'steam-upload', 'discord', 'notify']);
  const p = await call('createPipeline', 'steam-release');
  assert.deepEqual(p.steps.map((s) => s.type), ['version', 'unity-build', 'patch-notes', 'steam-upload', 'discord', 'notify']);
  assert.equal(p.steps[4].optional, true);
  assert.ok(p.steps[0].label);

  await assert.rejects(call('setWebhook', 'https://example.com/x'), /Not a Discord webhook/);
  const wh = await call('setWebhook', 'https://discord.com/api/webhooks/123456789/secretTOKEN');
  assert.match(wh.ref, /^w-[0-9a-f]{12}$/);
  assert.equal(wh.label, 'Discord webhook …6789');
  assert.ok(!JSON.stringify(storage).includes('secretTOKEN'), 'stored encrypted');
  assert.ok(!JSON.stringify(await call('state')).includes('secretTOKEN'), 'never sent to the UI');

  p.steps[1].project = 'Food Cart';
  p.steps[1].game = 'Food Cart';
  p.steps[2].repo = 'C:\\Games\\FoodCart';
  p.steps[3].game = 'Food Cart';
  p.steps[4].webhook = wh.ref;
  p.game = 'Food Cart';
  p.steps.push({ type: 'bogus' });
  await assert.rejects(call('savePipeline', p), /Unknown step type "bogus"/);
  p.steps.pop();
  const saved = await call('savePipeline', { ...p, steps: p.steps.map((s) => ({ ...s, evil: 'x' })) });
  assert.equal(saved.steps[0].evil, undefined, 'unknown keys dropped');
  assert.equal(saved.steps[4].webhook, wh.ref);
  const pl = await call('unityProjects');
  assert.equal(pl.list[0].title, 'Food Cart');
  const games = await call('steamGames');
  assert.equal(games.list[0].appId, '1000');
});

test('a full run: card with steps, review on the card, BuildID, Discord post, history, notification', async () => {
  const p = (await call('state')).pipelines[0];
  // patch notes come from a fake git: point the step at a folder without git -> use notes override instead
  const snap = await call('run', p.id, { notes: '- Door fixed' });
  assert.equal(snap.status, 'running');
  await assert.rejects(call('run', p.id), /is running/);
  const cardId = `run-${snap.id}`;
  const card = await waitFor(() => {
    const c = cards.get(cardId);
    return c && c.question ? c : null;
  });
  assert.equal(card.title, 'Build Pipeline');
  assert.equal(card.status, 'waiting');
  assert.match(card.question.text, /^Patch notes for v1\.4\.0 \(1 item\): - Door fixed/);
  assert.deepEqual(card.question.options, ['Approve', 'Stop run']);
  assert.deepEqual(card.actions.map((a) => a.id), ['edit', 'stop']);
  assert.ok(notifications.some((n) => /patch notes ready/.test(n.title)));
  assert.deepEqual(
    card.items.map((i) => [i.label.split(' ')[0], i.status]),
    [['Version', 'done'], ['Unity', 'done'], ['Patch', 'waiting']]
  );
  action({ cardId, questionId: 'review', answer: 'Approve' });
  const done = await waitFor(() => notifications.find((n) => n.title.startsWith('Pipeline done')));
  assert.equal(done.title, 'Pipeline done: Steam release v1.4.0');
  assert.match(done.body, /BuildID 777/);
  const final = cards.get(cardId);
  assert.equal(final.status, 'done');
  assert.equal(final.question, undefined);
  assert.deepEqual(final.actions.map((a) => a.id), ['open']);

  const build = calls.find((c) => c[0] === 'unity' && c[1] === 'build')[2];
  assert.equal(build.outputDir, 'D:\\Depot', 'output into the SteamPipe depot folder');
  assert.equal(build.version, '1.4.0');
  assert.deepEqual(upload.args, { game: 'Food Cart', version: '1.4.0', notes: '- Door fixed', preview: false, wait: false });
  assert.equal(discordPosts.length, 1);
  assert.equal(discordPosts[0].url, 'https://discord.com/api/webhooks/123456789/secretTOKEN');
  assert.equal(discordPosts[0].body.content, '**Food Cart v1.4.0** is out!\n\n- Door fixed');

  const st = await call('state');
  assert.equal(st.runs.length, 1);
  assert.equal(st.runs[0].status, 'succeeded');
  assert.equal(st.runs[0].steps[0].log, undefined, 'summaries without logs');
  assert.equal(st.pipelines[0].lastVersion, '1.4.0');
  const full = await call('getRun', snap.id);
  assert.ok(full.steps[1].log.some((l) => /Unity build j1 started/.test(l)));
  // "Open run" on the card focuses the run in our tab
  action({ cardId, actionId: 'open' });
  assert.ok(sent.some(([ch, x]) => ch === 'focus-run' && x.id === snap.id));
  assert.ok(opened.includes('self'));
});

test('failure stops the run and notifies; Stop from the card cancels', async () => {
  unity.result = 'failed';
  const p = (await call('state')).pipelines[0];
  const snap = await call('run', p.id, { version: '1.5.0', notes: 'x' });
  await waitFor(() => notifications.find((n) => n.title.startsWith('Pipeline failed')));
  const r = await call('getRun', snap.id);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /^Unity build/);
  assert.equal(cards.get(`run-${snap.id}`).status, 'error');
  unity.result = 'succeeded';

  const snap2 = await call('run', p.id, { version: '1.6.0', notes: 'x' });
  await waitFor(() => cards.get(`run-${snap2.id}`) && cards.get(`run-${snap2.id}`).question);
  action({ cardId: `run-${snap2.id}`, actionId: 'stop' });
  await waitFor(async () => (await call('getRun', snap2.id)).status === 'cancelled');
  assert.equal(cards.get(`run-${snap2.id}`).status, 'stopped');
  assert.equal((await call('state')).pipelines[0].lastVersion, '1.4.0', 'only successful runs move lastVersion');
});

test('agent tool run: anchored to the session, waits for the result; unknown pipeline is an error', async () => {
  const p = (await call('state')).pipelines[0];
  // no review for agent runs in this pipeline: turn it off
  p.steps[2].review = false;
  await call('savePipeline', p);
  const res = await exportsMap['tool:run']({ from: 'agent-tools' }, { pipeline: 'steam release', version: '1.7.0', notes: '- Agent notes' }, { sessionId: 'sess-1', agent: 'claude', callId: 'c1' });
  assert.equal(res.status, 'succeeded');
  assert.equal(res.buildId, '777');
  assert.equal(res.version, '1.7.0');
  assert.ok(res.steps.some((s) => /Steam upload/.test(s)));
  const card = [...cards.values()].find((c) => c.sessionId === 'sess-1');
  assert.ok(card, 'card next to the agent');
  const hist = (await call('state')).runs[0];
  assert.equal(hist.origin, 'agent');
  assert.equal(hist.by, 'claude');
  await assert.rejects(exportsMap['tool:run']({ from: 'agent-tools' }, { pipeline: 'nope' }, {}), /Unknown pipeline "nope"\. Pipelines: Steam release\./);
  const list = await exportsMap['tool:pipelines']({ from: 'agent-tools' }, {});
  assert.equal(list[0].name, 'Steam release');
  assert.equal(list[0].lastVersion, '1.7.0');
  const st = await exportsMap['tool:status']({ from: 'agent-tools' }, {});
  assert.equal(st.running, null);
  assert.equal(st.recent[0].status, 'succeeded');
});

test('agent Stop ($cancel) cancels the run it started; old partner versions get an update hint', async () => {
  const p = (await call('state')).pipelines[0];
  const pending = exportsMap['tool:run']({ from: 'agent-tools' }, { pipeline: p.id, version: '1.8.0', notes: 'n' }, { callId: 'c2' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(await exportsMap['tool:$cancel']({ from: 'agent-tools' }, { callId: 'c2' }), true);
  const res = await pending;
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /"status":"cancelled"/);

  const fresh = await call('createPipeline', 'build-test');
  fresh.steps[1].project = 'Food Cart';
  fresh.steps.splice(0, 1); // no version step
  await call('savePipeline', fresh);
  const s = await call('run', fresh.id);
  await waitFor(async () => (await call('getRun', s.id)).status !== 'running');
  const r = await call('getRun', s.id);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /Unity is too old for Build Pipeline|Unity 0\.2\.0 is too old/);
});

test('history persists; deleting a pipeline prunes its old webhook secret only after the grace period', async () => {
  const { Store } = require('../lib/store');
  const again = new Store(vice.dataDir);
  assert.ok(again.runs.length >= 4);
  assert.equal(again.pipelines.length, 2);
  const ids = (await call('state')).pipelines.map((p) => p.id);
  await call('deletePipeline', ids[0]);
  assert.ok(Object.keys(storage.secrets).length === 1, 'fresh secret kept (could belong to an unsaved edit)');
  storage.secrets[Object.keys(storage.secrets)[0]].createdAt = 0;
  await call('savePipeline', (await call('state')).pipelines[0]);
  assert.deepEqual(storage.secrets, {});
  await call('clearRuns');
  assert.deepEqual((await call('state')).runs, []);
  assert.ok(backend.TOOLS.length === 3);
});

test.after(() => {
  Module._load = origLoad;
});
