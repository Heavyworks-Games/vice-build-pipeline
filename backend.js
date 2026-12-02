'use strict';
// Build Pipeline - a Vice module: Version -> Unity build -> tests / commands -> patch notes ->
// Steam upload -> Discord post -> notify, as one cancellable run with one activity card.
// Unity and SteamPipe Uploader are optional partners ("uses"): their steps need them installed.

const fs = require('fs');
const path = require('path');
const vice = require('vice');
const { ipcMain, dialog, shell, clipboard, safeStorage } = require('electron');

const { Run } = require('./lib/engine');
const { Store } = require('./lib/store');
const { Secrets } = require('./lib/secrets');
const { STEP_TYPES, createExecutors, label: stepLabel, DEFAULT_DISCORD } = require('./lib/steps');
const { runCommand } = require('./lib/command');
const gitlog = require('./lib/gitlog');
const discord = require('./lib/discord');
const { formatDuration } = require('./lib/template');

const UNITY = 'unity';
const STEAM = 'steampipe-uploader';
const PARTNERS = { [UNITY]: { name: 'Unity', minVersion: '0.2.0' }, [STEAM]: { name: 'SteamPipe Uploader', minVersion: '1.1.0' } };

const store = new Store(vice.dataDir);
const secrets = new Secrets(vice.storage, safeStorage);

// ------------------------------------------------------------------------------ settings

const DEFAULT_SETTINGS = { notifyOnFinish: true, notifyPhone: false, showActivity: true };
function getSettings() {
  return { ...DEFAULT_SETTINGS, ...(vice.storage.get('settings', {}) || {}) };
}

// ------------------------------------------------------------------------------ partners

function available(id) {
  try {
    return !!(vice.modules && vice.modules.isAvailable(id));
  } catch {
    return false;
  }
}

function installedVersion(id) {
  try {
    const m = (vice.modules.list() || []).find((x) => x.id === id);
    return m ? m.version : null;
  } catch {
    return null;
  }
}

/** vice.modules.call with errors a person can act on. */
async function callModule(id, name, args, opts) {
  try {
    return await vice.modules.call(id, name, args, opts);
  } catch (err) {
    const p = PARTNERS[id];
    if (err && err.code === 'NO_EXPORT' && p) {
      throw Object.assign(new Error(`${p.name} ${installedVersion(id) || ''} is too old for Build Pipeline: update it in the Module Library (needs ${p.minVersion} or newer).`.replace(/\s+/g, ' ')), { code: 'NEEDS_UPDATE' });
    }
    if (err && err.code === 'MODULE_UNAVAILABLE' && p) {
      throw Object.assign(new Error(`The ${p.name} module is not installed or turned off.`), { code: err.code });
    }
    throw err;
  }
}

function features() {
  return {
    unity: available(UNITY),
    steam: available(STEAM),
    agentTools: available('agent-tools'),
    activity: !!(vice.activity && typeof vice.activity.show === 'function'),
    encryption: secrets.available(),
    versions: { unity: installedVersion(UNITY), steam: installedVersion(STEAM) },
  };
}

// ------------------------------------------------------------------------------ runs

const notesDir = path.join(vice.dataDir, 'notes');
function writeNotesFile(runId, text) {
  fs.mkdirSync(notesDir, { recursive: true });
  const file = path.join(notesDir, `${runId}.txt`);
  fs.writeFileSync(file, String(text || ''), 'utf8');
  return file;
}

const executors = createExecutors({
  call: callModule,
  isAvailable: available,
  notify: (title, body, opts) => (typeof vice.notify === 'function' ? vice.notify(title, body, opts) : Promise.resolve()),
  getSecret: (ref) => secrets.get(ref),
  postWebhook: (url, payload, opts) => discord.postWebhook(url, payload, opts),
  collectNotes: (opts) => gitlog.collect(opts),
  runCommand: (opts) => runCommand(opts),
  writeNotesFile,
  pollMs: Number(process.env.VICE_PIPELINE_POLL_MS) || 2000,
});

let current = null; // the Run that is going (one at a time: builds and uploads share machines and Steam)
const waiters = new Map(); // runId -> [resolve]

function startRun(pipelineRef, { origin = 'ui', by = '', sessionId = null, overrides = {} } = {}) {
  const p = store.findPipeline(pipelineRef);
  if (!p) {
    const names = store.pipelines.map((x) => x.name).join(', ');
    throw Object.assign(new Error(`Unknown pipeline "${pipelineRef}".${names ? ' Pipelines: ' + names + '.' : ' No pipelines yet.'}`), { code: 'UNKNOWN_PIPELINE' });
  }
  if (current && current.running) throw Object.assign(new Error(`"${current.pipeline.name}" is running. Wait for it or stop it first.`), { code: 'BUSY' });
  if (!p.steps.some((s) => s.enabled !== false)) throw new Error('This pipeline has no steps turned on.');
  const clean = {};
  if (overrides.version != null && String(overrides.version).trim()) clean.version = String(overrides.version).trim().slice(0, 40);
  if (overrides.notes != null && String(overrides.notes).trim()) clean.notes = String(overrides.notes).slice(0, 20000);
  const run = new Run({ pipeline: p, executors, origin, by, sessionId, overrides: clean, ctx: { lastVersion: p.lastVersion || '', lastCommit: p.lastCommit || '' } });
  current = run;
  // Throttled (log lines can arrive fast), but the last update always goes out (trailing edge).
  let lastSent = 0;
  let trailing = null;
  const push = () => {
    trailing = null;
    lastSent = Date.now();
    vice.ui.send('run', run.snapshot());
    updateCard(run);
  };
  run.on('update', (snap) => {
    const wait = 150 - (Date.now() - lastSent);
    if (snap.status !== 'running' || wait <= 0) {
      if (trailing) clearTimeout(trailing);
      push();
    } else if (!trailing) {
      trailing = setTimeout(push, wait);
    }
  });
  run.on('review', () => {
    updateCard(run);
    if (typeof vice.notify === 'function' && getSettings().notifyOnFinish) {
      vice.notify('Build Pipeline: patch notes ready', `${p.name} · v${run.ctx.version || '?'} — approve them on the card or in the tab.`).catch(() => {});
    }
  });
  run.on('finished', (snap) => {
    const full = run.snapshot(true);
    try {
      store.recordRun(full);
    } catch (err) {
      vice.log('could not save the run:', err && err.message);
    }
    vice.ui.send('run', snap);
    vice.ui.send('changed', { runs: true, pipelines: true });
    updateCard(run);
    notifyFinished(snap);
    for (const w of waiters.get(run.id) || []) w(snap);
    waiters.delete(run.id);
  });
  showCard(run);
  run.start().catch((err) => vice.log('run crashed:', err && err.stack));
  vice.ui.send('changed', { runs: true });
  return run.snapshot();
}

function waitForRun(runId, ms) {
  if (!current || current.id !== runId || !current.running) return Promise.resolve(store.run(runId));
  return new Promise((resolve) => {
    const list = waiters.get(runId) || [];
    list.push(resolve);
    waiters.set(runId, list);
    setTimeout(() => resolve(null), ms).unref?.();
  });
}

function notifyFinished(snap) {
  const s = getSettings();
  if (!s.notifyOnFinish || snap.status === 'cancelled' || typeof vice.notify !== 'function') return;
  const ok = snap.status === 'succeeded';
  const v = snap.ctx.version ? ` v${snap.ctx.version}` : '';
  const title = ok ? `Pipeline done: ${snap.pipelineName}${v}` : `Pipeline failed: ${snap.pipelineName}${v}`;
  const body = ok ? [formatDuration(snap.durationMs), snap.ctx.buildId ? `BuildID ${snap.ctx.buildId}` : '', snap.warnings.length ? `${snap.warnings.length} warning(s)` : ''].filter(Boolean).join(' · ') : snap.error;
  Promise.resolve(vice.notify(title, body, { webhook: !!s.notifyPhone })).catch((err) => vice.log('notify failed:', err && err.message));
}

// ------------------------------------------------------------------------------ activity card

const cardRuns = new Map(); // cardId -> runId

function activityOn() {
  return !!(vice.activity && typeof vice.activity.show === 'function') && getSettings().showActivity !== false;
}

function safeActivity(fn) {
  if (!activityOn()) return;
  try {
    const r = fn();
    if (r && typeof r.catch === 'function') r.catch((err) => vice.log('activity failed:', err && err.message));
  } catch (err) {
    vice.log('activity failed:', err && err.message);
  }
}

const ITEM_STATUS = { running: 'running', waiting: 'waiting', done: 'done', failed: 'error', cancelled: 'stopped' };

function cardModel(run) {
  const snap = run.snapshot();
  const items = snap.steps
    .filter((s) => ITEM_STATUS[s.status])
    .map((s) => {
      const it = { id: s.id, label: s.label, status: ITEM_STATUS[s.status] };
      const detail = s.error || s.detail;
      if (detail) it.detail = detail;
      if (s.startedAt) it.startedAt = s.startedAt;
      if (s.endedAt && s.durationMs != null) it.durationMs = s.durationMs;
      return it;
    });
  const status = snap.status === 'running' || snap.status === 'pending' ? (snap.waiting ? 'waiting' : 'running') : snap.status === 'succeeded' ? 'done' : snap.status === 'cancelled' ? 'stopped' : snap.status === 'failed' ? 'error' : 'idle';
  const card = {
    title: 'Build Pipeline',
    subtitle: `${snap.pipelineName}${snap.ctx.version ? ' · v' + snap.ctx.version : ''}`,
    status,
    items,
    actions: snap.status === 'running' ? [{ id: 'stop', label: 'Stop', kind: 'danger' }, { id: 'open', label: 'Open' }] : [{ id: 'open', label: 'Open run', kind: 'primary' }],
    question: null,
  };
  if (snap.waiting && snap.waiting.kind === 'review') {
    const n = String(snap.waiting.notes || '').split('\n').filter((l) => /^\s*-/.test(l)).length;
    const preview = String(snap.waiting.notes || '').replace(/\s+/g, ' ').slice(0, 160);
    card.question = { id: 'review', text: `Patch notes for v${snap.ctx.version || '?'} (${n} item${n === 1 ? '' : 's'}): ${preview}${preview.length >= 160 ? '…' : ''}`, options: ['Approve', 'Stop run'] };
    card.actions = [{ id: 'edit', label: 'Edit notes', kind: 'primary' }, { id: 'stop', label: 'Stop', kind: 'danger' }];
  }
  return card;
}

function showCard(run) {
  const id = `run-${run.id}`;
  cardRuns.set(id, run.id);
  const m = cardModel(run);
  safeActivity(() => vice.activity.show({ id, ...(run.sessionId ? { sessionId: run.sessionId } : {}), iconModuleId: vice.moduleId, autoCollapseMs: 15000, ...m, question: m.question || undefined }));
}

function updateCard(run) {
  const id = `run-${run.id}`;
  if (!cardRuns.has(id)) return;
  safeActivity(() => vice.activity.update(id, cardModel(run)));
}

function focusRun(runId) {
  vice.ui.send('focus-run', { id: runId });
  pendingFocus = vice.ui.isOpen() ? null : runId;
  Promise.resolve(vice.ui.open()).catch(() => {});
}
let pendingFocus = null;

vice.on('activity-action', ({ cardId, actionId, questionId, answer }) => {
  const runId = cardRuns.get(cardId);
  if (!runId) return;
  if (actionId === 'vice:dismiss') {
    cardRuns.delete(cardId);
    return;
  }
  const run = current && current.id === runId ? current : null;
  if (questionId === 'review' && run) run.resolveReview({ approve: answer === 'Approve' });
  else if (actionId === 'stop' && run) run.cancel('Stopped by you.');
  else if (actionId === 'open' || actionId === 'edit') focusRun(runId);
});

// ------------------------------------------------------------------------------ templates

const sid = () => `s-${Math.random().toString(36).slice(2, 10)}`;
const step = (type, over = {}) => ({ id: sid(), type, enabled: true, optional: false, ...STEP_TYPES[type].defaults, ...over });

const TEMPLATES = {
  'steam-release': () => ({
    name: 'Steam release',
    steps: [step('version', { mode: 'steam' }), step('unity-build', { output: 'depot' }), step('patch-notes', { review: true }), step('steam-upload'), step('discord', { optional: true }), step('notify')],
  }),
  'build-test': () => ({ name: 'Build & test', steps: [step('version', { mode: 'unity' }), step('unity-test'), step('unity-build'), step('notify')] }),
  'release-notes': () => ({ name: 'Release notes', steps: [step('version', { mode: 'manual' }), step('patch-notes', { review: true }), step('discord')] }),
  empty: () => ({ name: 'New pipeline', steps: [] }),
};

// ------------------------------------------------------------------------------ UI api

function usedSecretRefs() {
  const refs = [];
  for (const p of store.pipelines) for (const s of p.steps) if (s.type === 'discord' && s.webhook) refs.push(s.webhook);
  return refs;
}

function withLabels(p) {
  return { ...p, steps: p.steps.map((s) => ({ ...s, label: stepLabel(s) })) };
}

function stepTypes() {
  const out = {};
  for (const [type, t] of Object.entries(STEP_TYPES)) out[type] = { title: t.title, module: t.module, defaults: t.defaults };
  return out;
}

const api = {
  state() {
    const focus = pendingFocus;
    pendingFocus = null;
    return {
      pipelines: store.pipelines.map(withLabels),
      runs: store.runs,
      current: current ? current.snapshot() : null,
      features: features(),
      settings: getSettings(),
      stepTypes: stepTypes(),
      webhooks: secrets.labels(),
      defaultDiscord: DEFAULT_DISCORD,
      focusRun: focus,
    };
  },
  async unityProjects() {
    if (!available(UNITY)) return { error: 'The Unity module is not installed or turned off.', list: [] };
    try {
      return { list: await callModule(UNITY, 'projects', [{}]) };
    } catch (err) {
      return { error: err.message, list: [] };
    }
  },
  async steamGames() {
    if (!available(STEAM)) return { error: 'SteamPipe Uploader is not installed or turned off.', list: [] };
    try {
      return { list: await callModule(STEAM, 'games', [{}]) };
    } catch (err) {
      return { error: err.message, list: [] };
    }
  },
  createPipeline(template) {
    const make = TEMPLATES[template] || TEMPLATES.empty;
    const p = store.savePipeline(make());
    return withLabels(p);
  },
  savePipeline(p) {
    const saved = store.savePipeline(p);
    secrets.prune(usedSecretRefs());
    return withLabels(saved);
  },
  deletePipeline(id) {
    if (current && current.running && current.pipeline.id === id) throw new Error('Stop the run of this pipeline first.');
    const ok = store.deletePipeline(id);
    secrets.prune(usedSecretRefs());
    return ok;
  },
  duplicatePipeline: (id) => withLabels(store.duplicatePipeline(id)),
  reorder: (ids) => (store.reorder(Array.isArray(ids) ? ids.map(String) : []), true),
  run: (id, overrides) => startRun(id, { origin: 'ui', overrides: overrides || {} }),
  cancel() {
    if (!current || !current.running) return false;
    return current.cancel('Stopped by you.');
  },
  review(runId, answer) {
    if (!current || current.id !== runId) throw new Error('That run is not waiting for a review.');
    return current.resolveReview(answer || {});
  },
  getRun(id) {
    if (current && current.id === id) return current.snapshot(true);
    const r = store.run(id);
    if (!r) throw new Error('Run not found.');
    return r;
  },
  clearRuns: (pipelineId) => (store.clearRuns(pipelineId || null), true),
  setWebhook(url) {
    const clean = discord.validateWebhookUrl(url);
    const label = discord.maskWebhookUrl(clean);
    return { ref: secrets.set(clean, label), label };
  },
  async testWebhook(ref, username) {
    const url = secrets.get(ref);
    if (!url) throw new Error('Set the webhook URL first.');
    await discord.postWebhook(url, discord.buildPayload({ content: 'Build Pipeline test message: this channel will get your release posts.', username }));
    return true;
  },
  async pickFolder(title, start) {
    const r = await dialog.showOpenDialog({ title: title || 'Choose a folder', defaultPath: start || undefined, properties: ['openDirectory'] });
    return r && !r.canceled && r.filePaths && r.filePaths[0] ? r.filePaths[0] : null;
  },
  async openPath(p) {
    if (!p || !path.isAbsolute(p) || /^\\\\/.test(p) || !fs.existsSync(p)) throw new Error('Not found: ' + p);
    const err = await shell.openPath(p);
    if (err) throw new Error(err);
    return true;
  },
  openModule: (id) => vice.modules.open(id),
  copy(text) {
    clipboard.writeText(String(text || ''));
    return true;
  },
  setSettings(patch) {
    const next = getSettings();
    for (const k of Object.keys(DEFAULT_SETTINGS)) if (patch && k in patch) next[k] = !!patch[k];
    vice.storage.set('settings', next);
    return next;
  },
};

ipcMain.handle('api', async (_event, method, ...args) => {
  const fn = Object.prototype.hasOwnProperty.call(api, method) ? api[method] : null;
  if (!fn) throw new Error('Unknown method: ' + method);
  return fn(...args);
});

vice.on('modules-change', () => vice.ui.send('features', features()));

// ------------------------------------------------------------------------------ Agent Tools (optional)

const TOOLS = [
  { name: 'pipelines', description: 'List build pipelines (name, steps, last run).', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'run',
    description: 'Run a build pipeline (e.g. Unity build, Steam upload, Discord post) and wait for the result. Patch-note reviews are approved by the user in Vice.',
    inputSchema: {
      type: 'object',
      properties: {
        pipeline: { type: 'string', description: 'Pipeline name or id' },
        version: { type: 'string', description: 'Version to use (overrides the Version step)' },
        notes: { type: 'string', description: 'Patch notes to use instead of the git log' },
      },
      required: ['pipeline'],
    },
    timeoutMs: 30 * 60 * 1000,
    openUi: true,
  },
  { name: 'status', description: 'The running pipeline (steps, progress) and the last 5 runs.', inputSchema: { type: 'object', properties: {} } },
];

function runSummary(r) {
  if (!r) return null;
  const out = {
    runId: r.id,
    pipeline: r.pipelineName,
    status: r.status,
    version: r.ctx && r.ctx.version ? r.ctx.version : null,
    durationSec: Math.round((r.durationMs || 0) / 1000),
    steps: r.steps.filter((s) => s.status !== 'skipped').map((s) => `${s.label}: ${s.status}${s.error ? ' — ' + s.error : s.detail ? ' (' + s.detail + ')' : ''}`),
  };
  if (r.ctx && r.ctx.buildId) out.buildId = r.ctx.buildId;
  if (r.ctx && r.ctx.outputDir) out.outputDir = r.ctx.outputDir;
  if (r.error) out.error = r.error;
  if (r.warnings && r.warnings.length) out.warnings = r.warnings;
  if (r.waiting) out.waiting = 'The user is reviewing the patch notes in Vice.';
  return out;
}

const fromAgentTools = (ctx) => {
  if (!ctx || ctx.from !== 'agent-tools') throw new Error('Only for Agent Tools.');
};
const toolCalls = new Map(); // callId -> runId

const toolHandlers = {
  pipelines: () =>
    store.pipelines.map((p) => {
      const last = store.lastRun(p.id);
      return { name: p.name, id: p.id, steps: p.steps.filter((s) => s.enabled !== false).map(stepLabel), lastVersion: p.lastVersion || null, lastRun: last ? { status: last.status, version: (last.ctx && last.ctx.version) || null, at: new Date(last.startedAt || 0).toISOString() } : null };
    }),
  async run(args = {}, meta = {}) {
    if (typeof args.pipeline !== 'string' || !args.pipeline.trim()) throw new Error('pipeline is required (name or id).');
    const snap = startRun(args.pipeline, { origin: 'agent', by: meta.agent || 'AI agent', sessionId: meta.sessionId || null, overrides: { version: args.version, notes: args.notes } });
    if (meta.callId) toolCalls.set(meta.callId, snap.id);
    try {
      const done = await waitForRun(snap.id, 29 * 60 * 1000);
      if (!done) return { ...runSummary(current && current.id === snap.id ? current.snapshot() : snap), note: 'Still running; check it with status. The user can follow it in Build Pipeline.' };
      const out = runSummary(done);
      return done.status === 'succeeded' ? out : { content: [{ type: 'text', text: JSON.stringify(out) }], isError: true };
    } finally {
      if (meta.callId) toolCalls.delete(meta.callId);
    }
  },
  status: () => ({ running: current && current.running ? runSummary(current.snapshot()) : null, recent: store.runs.slice(0, 5).map(runSummary) }),
};

for (const t of TOOLS) {
  vice.exports.handle(`tool:${t.name}`, async (ctx, args, meta) => {
    fromAgentTools(ctx);
    return toolHandlers[t.name](args && typeof args === 'object' ? args : {}, meta && typeof meta === 'object' ? meta : {});
  });
}
vice.exports.handle('tool:$cancel', (ctx, info) => {
  fromAgentTools(ctx);
  const runId = toolCalls.get(info && info.callId);
  if (runId && current && current.id === runId && current.running) return current.cancel('Stopped in Agent Tools.');
  return false;
});

async function registerTools() {
  if (!available('agent-tools')) return;
  try {
    const r = await vice.modules.call('agent-tools', 'registerTools', [TOOLS]);
    if (r && r.rejected && r.rejected.length) vice.log('agent-tools rejected tools:', JSON.stringify(r.rejected));
  } catch (err) {
    vice.log('agent-tools registration skipped:', err && (err.code || err.message));
  }
}
registerTools();
vice.on('modules-change', registerTools);

// ------------------------------------------------------------------------------ lifecycle

const { app } = require('electron');
app.on('before-quit', () => {
  if (current && current.running) current.cancel('Vice closed.');
});

module.exports = { api, TOOLS, toolHandlers, store, startRun }; // for tests
