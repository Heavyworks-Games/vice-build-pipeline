'use strict';
// Step executors with fake Unity / SteamPipe modules, Discord transport and git.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const { Run } = require('../lib/engine');
const { createExecutors, bumpVersion, newTailLines, label, STEP_TYPES } = require('../lib/steps');
const { runCommand } = require('../lib/command');

function fakeModules(over = {}) {
  const m = {
    calls: [],
    available: { unity: true, 'steampipe-uploader': true },
    unityJobs: new Map(),
    buildResult: 'succeeded',
    uploadResult: 'success',
    polls: 0,
    ...over,
  };
  m.call = async (id, name, [args], opts) => {
    m.calls.push([id, name, args, opts]);
    if (id === 'unity') {
      if (name === 'projects') return [{ title: 'Food Cart', path: 'C:\\Games\\FoodCart', defaults: { version: '0.9.0', target: 'Win64' } }];
      if (name === 'build' || name === 'test') {
        const job = { jobId: `j${m.unityJobs.size + 1}`, kind: name === 'test' ? 'test' : 'build', status: 'running', project: 'Food Cart', projectPath: 'C:\\Games\\FoodCart', target: args.target || 'Win64', version: args.version || '', outputDir: args.outputDir || 'C:\\Games\\FoodCart\\Builds\\Win64\\' + (args.version || ''), polls: 0 };
        m.unityJobs.set(job.jobId, job);
        return { ...job };
      }
      if (name === 'job') {
        const j = m.unityJobs.get(args.jobId);
        j.polls++;
        m.polls++;
        if (j.status === 'running' && j.polls >= 3) {
          j.status = j.kind === 'test' ? (m.testResult || 'succeeded') : m.buildResult;
          j.sizeText = '512 MB';
          j.durationSec = 61;
          if (j.status === 'failed') Object.assign(j, { message: 'Build failed.', errors: ["Assets/A.cs:3: CS0103 The name 'x' does not exist"], errorCount: 1 });
          if (j.kind === 'test') j.tests = { total: 10, passed: j.status === 'succeeded' ? 10 : 9, failed: j.status === 'succeeded' ? 0 : 1 };
        }
        const tail = Array.from({ length: j.polls * 2 }, (_, i) => `log ${i}`).slice(-40);
        return { ...j, phase: 'Compiling', detail: `step ${j.polls}`, logTail: tail };
      }
      if (name === 'cancel') {
        const j = m.unityJobs.get(args.jobId);
        j.status = 'cancelled';
        return { cancelled: true };
      }
    }
    if (id === 'steampipe-uploader') {
      if (name === 'games') return [{ name: 'Food Cart', appId: '1000', depots: [{ id: '1001', path: 'D:\\Depots\\FoodCart' }] }];
      if (name === 'suggestVersion') return { suggested: '1.4.0', reason: 'minor: 3 new features', lastVersion: '1.3.2' };
      if (name === 'upload') {
        m.upload = { entryId: 'e1', status: 'running', polls: 0, args };
        return { entryId: 'e1', status: 'running', game: 'Food Cart', version: args.version };
      }
      if (name === 'status') {
        const u = m.upload;
        u.polls++;
        if (u.status === 'running' && u.polls >= 2) u.status = m.uploadResult;
        const entry = { entryId: 'e1', status: u.status, version: u.args.version, buildId: u.status === 'success' ? '15234567' : null, changes: '127 files', error: u.status === 'failed' ? 'Steam login expired' : undefined };
        if (u.status === 'running') entry.progress = { progressPercent: 42, etaSec: 30 };
        return { uploading: u.status === 'running', entry };
      }
      if (name === 'cancel') {
        m.upload.status = 'cancelled';
        return { cancelled: true };
      }
    }
    throw Object.assign(new Error('no export'), { code: 'NO_EXPORT' });
  };
  return m;
}

function setup(over = {}) {
  const mods = fakeModules(over.modules);
  const posts = [];
  const notes = [];
  const deps = {
    call: mods.call,
    isAvailable: (id) => !!mods.available[id],
    notify: async (t, b, o) => notes.push([t, b, o]),
    getSecret: (ref) => (ref === 'w-1' ? 'https://discord.com/api/webhooks/1/tok' : null),
    postWebhook: async (url, payload) => (posts.push([url, payload]), { ok: true, attempts: 1 }),
    collectNotes: async (o) => ({ head: 'abc123def456', base: { kind: 'tag', ref: 'v1.3.2' }, commits: [{ short: 'abc123', subject: 'fix: door' }], notes: '- Door', opts: o }),
    runCommand: over.runCommand || (async () => ({ code: 0 })),
    writeNotesFile: () => 'C:\\tmp\\notes.txt',
    pollMs: 5,
    ...(over.deps || {}),
  };
  return { mods, posts, notes, deps, executors: createExecutors(deps) };
}

const pipeline = (steps, extra = {}) => ({ id: 'p', name: 'Release', ...extra, steps: steps.map((s, i) => ({ id: `s${i}`, enabled: true, ...STEP_TYPES[s.type].defaults, ...s })) });

test('helpers: bumpVersion, newTailLines, labels', () => {
  assert.equal(bumpVersion('1.2.3'), '1.2.4');
  assert.equal(bumpVersion('v1.2.3', 'minor'), '1.3.0');
  assert.equal(bumpVersion('1.2', 'major'), '2.0.0');
  assert.equal(bumpVersion('garbage'), '0.1.0');
  assert.deepEqual(newTailLines([], ['a', 'b']), ['a', 'b']);
  assert.deepEqual(newTailLines(['a', 'b', 'c'], ['b', 'c', 'd', 'e']), ['d', 'e']);
  assert.deepEqual(newTailLines(['a', 'b'], ['a', 'b']), []);
  assert.deepEqual(newTailLines(['x'], ['y', 'z']), ['y', 'z']);
  assert.equal(label({ type: 'version', mode: 'manual', value: '1.0.0' }), 'Version 1.0.0');
  assert.equal(label({ type: 'unity-build', project: 'C:\\Games\\Food Cart', target: 'Win64' }), 'Unity build · Food Cart Win64');
  assert.equal(label({ type: 'steam-upload', preview: true, game: 'X' }), 'Steam check (preview) · X');
  assert.equal(label({ type: 'command', name: 'Zip it' }), 'Zip it');
});

test('version step: bump from the last run, Steam suggestion, Unity version, manual, override, validation', async () => {
  const { executors, mods } = setup();
  const run1 = await new Run({ pipeline: pipeline([{ type: 'version', mode: 'bump', bump: 'minor' }]), executors, ctx: { lastVersion: '1.2.9' } }).start();
  assert.equal(run1.ctx.version, '1.3.0');
  const first = await new Run({ pipeline: pipeline([{ type: 'version', mode: 'bump' }]), executors }).start();
  assert.equal(first.ctx.version, '0.1.0');
  const steam = await new Run({ pipeline: pipeline([{ type: 'version', mode: 'steam', game: 'Food Cart' }]), executors }).start();
  assert.equal(steam.ctx.version, '1.4.0');
  assert.deepEqual(mods.calls.at(-1).slice(0, 3), ['steampipe-uploader', 'suggestVersion', { game: 'Food Cart' }]);
  const unity = await new Run({ pipeline: pipeline([{ type: 'version', mode: 'unity', project: 'food cart' }]), executors }).start();
  assert.equal(unity.ctx.version, '0.9.0');
  const manual = await new Run({ pipeline: pipeline([{ type: 'version', mode: 'manual', value: 'v2.0.0' }]), executors }).start();
  assert.equal(manual.ctx.version, '2.0.0');
  const over = await new Run({ pipeline: pipeline([{ type: 'version', mode: 'manual', value: '2.0.0' }]), executors, overrides: { version: '3.1.4' } }).start();
  assert.equal(over.ctx.version, '3.1.4');
  const empty = await new Run({ pipeline: pipeline([{ type: 'version', mode: 'manual', value: '' }]), executors }).start();
  assert.match(empty.error, /Enter the version/);
  const bad = await new Run({ pipeline: pipeline([{ type: 'version', mode: 'manual', value: 'not a version' }]), executors }).start();
  assert.match(bad.error, /is not a version number/);
});

test('missing partner module: a clear error', async () => {
  const { executors } = setup({ modules: { available: {} } });
  const s = await new Run({ pipeline: pipeline([{ type: 'unity-build', project: 'Food Cart' }]), executors }).start();
  assert.match(s.error, /The Unity module is not installed or turned off/);
  const s2 = await new Run({ pipeline: pipeline([{ type: 'steam-upload', game: 'Food Cart' }]), executors, overrides: { version: '1.0.0' } }).start();
  assert.match(s2.error, /SteamPipe Uploader module is not installed/);
});

test('unity build: starts without waiting, polls the job, streams new log lines, sets the output', async () => {
  const { executors, mods } = setup();
  const run = new Run({ pipeline: pipeline([{ type: 'unity-build', project: 'Food Cart', output: 'depot', game: 'Food Cart', development: true }]), executors, overrides: { version: '1.4.0' }, sessionId: 'sess-9' });
  const s = await run.start();
  assert.equal(s.status, 'succeeded', s.error);
  const build = mods.calls.find((c) => c[1] === 'build');
  assert.deepEqual(build[2], { project: 'Food Cart', target: undefined, version: '1.4.0', development: true, outputDir: 'D:\\Depots\\FoodCart', wait: false, sessionId: 'sess-9' });
  assert.equal(build[3].timeoutMs, 180000);
  assert.equal(s.ctx.outputDir, 'D:\\Depots\\FoodCart');
  assert.equal(s.ctx.project, 'Food Cart');
  assert.equal(s.ctx.game, 'Food Cart');
  assert.equal(s.ctx.projectPath, 'C:\\Games\\FoodCart');
  assert.equal(s.steps[0].detail, '512 MB · 1m 01s');
  const logs = run.snapshot(true).steps[0].log;
  const logLines = logs.filter((l) => /^log \d+$/.test(l));
  assert.deepEqual(logLines, ['log 0', 'log 1', 'log 2', 'log 3', 'log 4', 'log 5'], 'no duplicates from overlapping tails');
});

test('unity build failure reports the compiler errors; custom output folder uses {version}', async () => {
  const { executors, mods } = setup({ modules: { buildResult: 'failed' } });
  const s = await new Run({ pipeline: pipeline([{ type: 'unity-build', project: 'Food Cart', output: 'custom', outputDir: 'D:\\Builds\\{version}' }]), executors, overrides: { version: '1.0.1' } }).start();
  assert.equal(s.status, 'failed');
  assert.match(s.error, /Build failed\. Assets\/A\.cs:3: CS0103/);
  assert.equal(mods.calls.find((c) => c[1] === 'build')[2].outputDir, 'D:\\Builds\\1.0.1');
  const rel = await new Run({ pipeline: pipeline([{ type: 'unity-build', project: 'Food Cart', output: 'custom', outputDir: 'rel\\{version}' }]), executors }).start();
  assert.match(rel.error, /absolute output folder/);
});

test('Stop during a Unity build cancels the Unity job', async () => {
  const { executors, mods } = setup();
  mods.unityJobs.clear();
  const run = new Run({ pipeline: pipeline([{ type: 'unity-build', project: 'Food Cart' }, { type: 'notify' }]), executors });
  const p = run.start();
  await new Promise((r) => setTimeout(r, 8));
  run.cancel();
  const s = await p;
  assert.equal(s.status, 'cancelled');
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(mods.calls.some((c) => c[1] === 'cancel' && c[2].jobId === 'j1'));
});

test('unity tests: pass and fail', async () => {
  const ok = setup();
  const s = await new Run({ pipeline: pipeline([{ type: 'unity-test', project: 'Food Cart' }]), executors: ok.executors }).start();
  assert.equal(s.status, 'succeeded');
  assert.equal(s.steps[0].detail, '10/10 passed');
  const bad = setup({ modules: { testResult: 'failed' } });
  const s2 = await new Run({ pipeline: pipeline([{ type: 'unity-test', project: 'Food Cart', platform: 'PlayMode' }]), executors: bad.executors }).start();
  assert.equal(s2.status, 'failed');
  assert.match(s2.error, /9\/10 passed, 1 failed/);
  assert.equal(bad.mods.calls[0][2].platform, 'PlayMode');
});

test('patch notes: from git, review pauses; overrides skip git', async () => {
  const { executors } = setup();
  const run = new Run({ pipeline: pipeline([{ type: 'patch-notes', repo: 'C:\\Games\\FoodCart', review: true }]), executors, ctx: { lastCommit: 'old123' } });
  const p = run.start();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(run.snapshot().waiting.notes, '- Door');
  run.resolveReview({ approve: true, notes: '- Door fixed for real' });
  const s = await p;
  assert.equal(s.status, 'succeeded');
  assert.equal(s.ctx.notes, '- Door fixed for real');
  assert.equal(s.ctx.commit, 'abc123def456');
  assert.ok(run.snapshot(true).steps[0].log.some((l) => /1 commit since tag v1\.3\.2/.test(l)));

  const given = await new Run({ pipeline: pipeline([{ type: 'patch-notes', repo: '', review: false }]), executors, overrides: { notes: '- Hand written' } }).start();
  assert.equal(given.ctx.notes, '- Hand written');
  const norepo = await new Run({ pipeline: pipeline([{ type: 'patch-notes', repo: '', review: false }]), executors }).start();
  assert.match(norepo.error, /Choose the git repository/);
});

test('steam upload: polls status with progress, sets the BuildID; failure and missing version', async () => {
  const { executors, mods } = setup();
  const s = await new Run({ pipeline: pipeline([{ type: 'steam-upload', game: 'Food Cart' }]), executors, overrides: { version: '1.4.0', notes: '- Door' } }).start();
  assert.equal(s.status, 'succeeded', s.error);
  assert.equal(s.ctx.buildId, '15234567');
  assert.deepEqual(mods.calls.find((c) => c[1] === 'upload')[2], { game: 'Food Cart', version: '1.4.0', notes: '- Door', preview: false, wait: false });
  assert.equal(s.steps[0].detail, 'BuildID 15234567');

  const nover = await new Run({ pipeline: pipeline([{ type: 'steam-upload', game: 'Food Cart' }]), executors }).start();
  assert.match(nover.error, /No version yet/);

  const bad = setup({ modules: { uploadResult: 'failed' } });
  const f = await new Run({ pipeline: pipeline([{ type: 'steam-upload', game: 'Food Cart', preview: true }]), executors: bad.executors, overrides: { version: '1.4.0' } }).start();
  assert.equal(f.status, 'failed');
  assert.match(f.error, /Steam login expired/);
});

test('discord: renders the template within 2000 chars, pings off; missing webhook fails', async () => {
  const { executors, posts } = setup();
  const notes = Array.from({ length: 300 }, (_, i) => `- item ${i}`).join('\n');
  const s = await new Run({ pipeline: pipeline([{ type: 'discord', webhook: 'w-1' }], { game: 'Food Cart' }), executors, overrides: { version: '1.4.0', notes } }).start();
  assert.equal(s.status, 'succeeded', s.error);
  const [url, payload] = posts[0];
  assert.equal(url, 'https://discord.com/api/webhooks/1/tok');
  assert.ok(payload.content.startsWith('**Food Cart v1.4.0** is out!'));
  assert.ok(payload.content.length <= 2000);
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  const none = await new Run({ pipeline: pipeline([{ type: 'discord', webhook: '' }]), executors }).start();
  assert.match(none.error, /Set the Discord webhook URL/);
});

test('notify step and command step (env, templating, exit codes)', async () => {
  const seen = [];
  const { executors, notes } = setup({ runCommand: async (o) => (seen.push(o), { code: o.command.includes('fail') ? 3 : 0 }) });
  const s = await new Run({ pipeline: pipeline([{ type: 'command', command: 'zip "{outputDir}" v{version} {notes}', cwd: 'C:\\Games' }, { type: 'notify', phone: true }], { game: 'Food Cart' }), executors, overrides: { version: '1.4.0', notes: 'a & b' }, ctx: { outputDir: 'D:\\Out' } }).start();
  assert.equal(s.status, 'succeeded', s.error);
  assert.equal(seen[0].command, 'zip "D:\\Out" v1.4.0 {notes}', 'notes are never templated into commands');
  assert.equal(seen[0].env.PIPELINE_VERSION, '1.4.0');
  assert.equal(seen[0].env.PIPELINE_NOTES_FILE, 'C:\\tmp\\notes.txt');
  assert.equal(seen[0].cwd, 'C:\\Games');
  assert.equal(seen[0].timeoutMs, 30 * 60 * 1000);
  assert.deepEqual(notes[0], ['Release: Food Cart v1.4.0 done', notes[0][1], { webhook: true }]);
  assert.match(notes[0][1], /^succeeded in \d+s$/);
  const f = await new Run({ pipeline: pipeline([{ type: 'command', command: 'fail now', cwd: 'C:\\Games' }]), executors }).start();
  assert.match(f.error, /Exited with code 3/);
});

test('runCommand: real shell, output lines, exit code, Stop kills it', async () => {
  const lines = [];
  const r = await runCommand({ command: process.platform === 'win32' ? 'echo hello && echo oops 1>&2 && exit /b 2' : 'echo hello; echo oops >&2; exit 2', cwd: os.tmpdir(), onLine: (l, s) => lines.push([l.trim(), s]) });
  assert.equal(r.code, 2);
  assert.deepEqual(lines, [['hello', 'stdout'], ['oops', 'stderr']]);
  const ac = new AbortController();
  const t0 = Date.now();
  const p = runCommand({ command: process.platform === 'win32' ? 'ping -n 30 127.0.0.1 >nul' : 'sleep 30', cwd: os.tmpdir(), signal: ac.signal });
  setTimeout(() => ac.abort(), 300);
  const r2 = await p;
  assert.equal(r2.cancelled, true);
  assert.ok(Date.now() - t0 < 10000);
  await assert.rejects(runCommand({ command: 'echo x', cwd: 'relative' }), /absolute local folder/);
  await assert.rejects(runCommand({ command: '  ', cwd: os.tmpdir() }), /Enter a command/);
});
