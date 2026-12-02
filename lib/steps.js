'use strict';
// Step types: their defaults, labels and executors. Executors talk to Vice / other modules only
// through `deps`, so tests run them with fakes.

const path = require('path');
const { render, renderLimited, formatDuration } = require('./template');
const { CancelledError } = require('./engine');
const { buildPayload, MAX_CONTENT } = require('./discord');

const UNITY = 'unity';
const STEAM = 'steampipe-uploader';

const DEFAULT_DISCORD = '**{game} v{version}** is out!\n\n{notes}';

const STEP_TYPES = {
  version: { title: 'Version', module: null, defaults: { mode: 'bump', value: '', bump: 'patch', game: '', project: '' } },
  'unity-build': { title: 'Unity build', module: UNITY, defaults: { project: '', target: '', development: false, output: 'default', outputDir: '', game: '' } },
  'unity-test': { title: 'Unity tests', module: UNITY, defaults: { project: '', platform: 'EditMode' } },
  command: { title: 'Command', module: null, defaults: { name: '', command: '', cwd: '', shell: 'cmd', timeoutMin: 30 } },
  'patch-notes': { title: 'Patch notes', module: null, defaults: { repo: '', since: 'last-run', count: 20, review: true, empty: 'Bug fixes and improvements.' } },
  'steam-upload': { title: 'Steam upload', module: STEAM, defaults: { game: '', preview: false } },
  discord: { title: 'Discord post', module: null, defaults: { webhook: '', template: DEFAULT_DISCORD, username: '', allowMentions: false } },
  notify: { title: 'Notify', module: null, defaults: { title: '{pipeline}: {game} v{version} done', body: '{status} in {duration}', phone: false } },
};

const VERSION_RE = /^[0-9][0-9A-Za-z.+-]{0,39}$/;

function bumpVersion(v, part = 'patch') {
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?/.exec(String(v || '').replace(/^[vV]/, ''));
  if (!m) return '0.1.0';
  let [maj, min, pat] = [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)];
  if (part === 'major') [maj, min, pat] = [maj + 1, 0, 0];
  else if (part === 'minor') [min, pat] = [min + 1, 0];
  else pat += 1;
  return `${maj}.${min}.${pat}`;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new CancelledError());
    const t = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new CancelledError());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** New lines of a "last N lines" tail compared to the previous one (overlap search). */
function newTailLines(prev, next) {
  if (!prev.length) return next.slice();
  for (let k = Math.min(prev.length, next.length); k > 0; k--) {
    let same = true;
    for (let i = 0; i < k; i++) {
      if (prev[prev.length - k + i] !== next[i]) {
        same = false;
        break;
      }
    }
    if (same) return next.slice(k);
  }
  return next.slice();
}

function templateVars(ctx, extra = {}) {
  return {
    pipeline: ctx.pipeline,
    game: ctx.game,
    version: ctx.version,
    notes: ctx.notes,
    buildId: ctx.buildId,
    outputDir: ctx.outputDir,
    project: ctx.project,
    target: ctx.target,
    commit: ctx.commit ? String(ctx.commit).slice(0, 10) : '',
    date: new Date().toISOString().slice(0, 10),
    status: ctx.status || 'succeeded',
    duration: ctx.startedAt ? formatDuration(Date.now() - ctx.startedAt) : '',
    ...extra,
  };
}

function label(step) {
  const t = STEP_TYPES[step.type];
  const base = t ? t.title : step.type;
  switch (step.type) {
    case 'version':
      return step.mode === 'manual' && step.value ? `Version ${step.value}` : step.mode === 'steam' ? 'Version (Steam suggestion)' : step.mode === 'unity' ? 'Version (Unity project)' : `Version (bump ${step.bump || 'patch'})`;
    case 'unity-build':
      return `Unity build${step.project ? ' · ' + (path.isAbsolute(step.project) ? path.basename(step.project) : step.project) : ''}${step.target ? ' ' + step.target : ''}`;
    case 'unity-test':
      return `Unity ${step.platform === 'PlayMode' ? 'PlayMode' : 'EditMode'} tests`;
    case 'command':
      return step.name ? String(step.name) : `Command${step.command ? ': ' + String(step.command).slice(0, 40) : ''}`;
    case 'steam-upload':
      return `${step.preview ? 'Steam check (preview)' : 'Steam upload'}${step.game ? ' · ' + step.game : ''}`;
    default:
      return base;
  }
}

/**
 * deps: {
 *   call(moduleId, name, args, opts), isAvailable(moduleId), notify(title, body, opts),
 *   getSecret(ref) -> string|null, postWebhook(url, payload, opts), collectNotes(opts),
 *   runCommand(opts), writeNotesFile(runId, text) -> path, pollMs?
 * }
 */
function createExecutors(deps) {
  const pollMs = deps.pollMs || 2000;
  const need = (id) => {
    if (!deps.isAvailable(id)) {
      const name = id === UNITY ? 'Unity' : id === STEAM ? 'SteamPipe Uploader' : id;
      throw new Error(`The ${name} module is not installed or turned off. Install it from Vice's Module Library, or turn this step off.`);
    }
  };
  const call = (id, name, args, opts) => deps.call(id, name, [args], opts);

  /** Calls `fn` until it succeeds; transient errors (a module restarting) are retried a few times. */
  async function poll(io, fn, isDone) {
    let failures = 0;
    for (;;) {
      await sleep(pollMs, io.signal);
      let r;
      try {
        r = await fn();
        failures = 0;
      } catch (err) {
        if (++failures >= 5) throw err;
        io.log(`(status check failed: ${err.message} — retrying)`);
        continue;
      }
      if (isDone(r)) return r;
    }
  }

  const executors = {};

  executors.version = {
    label,
    async run(step, io) {
      let v = io.overrides.version ? String(io.overrides.version) : '';
      let how = 'entered when the run started';
      if (!v) {
        switch (step.mode) {
          case 'manual':
            v = String(step.value || '').trim();
            how = 'fixed in the pipeline';
            if (!v) throw new Error('Enter the version in this step, or when starting the run.');
            break;
          case 'steam': {
            need(STEAM);
            const game = step.game || io.ctx.game;
            if (!game) throw new Error('Pick the Steam game for the version suggestion.');
            const r = await call(STEAM, 'suggestVersion', { game });
            v = r.suggested;
            how = `SteamPipe suggestion (${r.reason || 'last upload ' + (r.lastVersion || 'none')})`;
            break;
          }
          case 'unity': {
            need(UNITY);
            const list = await call(UNITY, 'projects', {});
            const ref = String(step.project || '').toLowerCase();
            const p = list.find((x) => x.title.toLowerCase() === ref || x.path.toLowerCase() === ref);
            if (!p) throw new Error(`Unity project "${step.project}" not found.`);
            v = p.defaults.version;
            how = "the Unity project's PlayerSettings version";
            if (!v) throw new Error(`"${p.title}" has no version in its Player Settings.`);
            break;
          }
          default: {
            const base = io.ctx.lastVersion || step.value || '';
            v = base ? bumpVersion(base, step.bump) : '0.1.0';
            how = base ? `${base} + ${step.bump || 'patch'}` : 'first run';
          }
        }
      }
      v = v.replace(/^[vV]/, '').trim();
      if (!VERSION_RE.test(v)) throw new Error(`"${v}" is not a version number (for example 1.2.3).`);
      io.set('version', v);
      io.log(`Version ${v} — ${how}.`);
      return { detail: `v${v}` };
    },
  };

  async function resolveOutputDir(step, io) {
    if (step.output === 'custom') {
      const dir = render(step.outputDir, templateVars(io.ctx));
      if (!dir || !path.isAbsolute(dir)) throw new Error('Enter an absolute output folder (you can use {version}).');
      return dir;
    }
    if (step.output === 'depot') {
      need(STEAM);
      const game = step.game || io.ctx.game;
      const games = await call(STEAM, 'games', {});
      const g = games.find((x) => x.appId === String(game) || x.name.toLowerCase() === String(game || '').toLowerCase());
      if (!g) throw new Error(`Steam game "${game}" isn't set up in SteamPipe Uploader.`);
      if (!g.depots.length) throw new Error(`"${g.name}" has no depot in SteamPipe Uploader.`);
      io.log(`Output: depot ${g.depots[0].id} folder of ${g.name}.`);
      return g.depots[0].path;
    }
    return undefined; // the project's own template (Builds/{target}/{version})
  }

  async function followUnityJob(io, job, kind) {
    const jobId = job.jobId;
    io.log(`Unity ${kind} ${jobId} started (${job.project}${job.target ? ', ' + job.target : ''}${job.version ? ', v' + job.version : ''}).`);
    const onAbort = () => call(UNITY, 'cancel', { jobId }).catch(() => {});
    io.signal.addEventListener('abort', onAbort, { once: true });
    let tail = [];
    try {
      const final = await poll(
        io,
        async () => {
          const j = await call(UNITY, 'job', { jobId, logLines: 40 });
          for (const l of newTailLines(tail, j.logTail || [])) io.log(l);
          tail = j.logTail || [];
          io.detail([j.phase, j.detail].filter(Boolean).join(' · '));
          return j;
        },
        (j) => j.status !== 'running'
      );
      return final;
    } finally {
      io.signal.removeEventListener('abort', onAbort);
    }
  }

  executors['unity-build'] = {
    label,
    async run(step, io) {
      need(UNITY);
      if (!step.project) throw new Error('Pick the Unity project.');
      if (step.output === 'depot' && step.game && !io.ctx.game) io.set('game', step.game);
      const outputDir = await resolveOutputDir(step, io);
      const job = await call(
        UNITY,
        'build',
        { project: step.project, target: step.target || undefined, version: io.ctx.version || undefined, development: !!step.development, outputDir, wait: false, sessionId: io.sessionId || undefined },
        { timeoutMs: 3 * 60 * 1000 } // the helper consent card waits up to ~90 s
      );
      const final = job.status === 'running' ? await followUnityJob(io, job, 'build') : job;
      if (final.status === 'cancelled') throw new CancelledError('The Unity build was cancelled.');
      if (final.status !== 'succeeded') {
        for (const e of final.errors || []) io.log(e);
        const more = final.errorCount > 3 ? ` (+${final.errorCount - 3} more)` : '';
        throw new Error(`${final.message || 'Build failed.'}${final.errors && final.errors.length ? ' ' + final.errors.slice(0, 3).join(' | ') + more : ''}`);
      }
      io.set('outputDir', final.outputDir || '');
      io.set('outputPath', final.outputPath || '');
      io.set('project', final.project || step.project);
      io.set('projectPath', final.projectPath || '');
      io.set('target', final.target || step.target || '');
      if (final.version && !io.ctx.version) io.set('version', final.version);
      io.log(`Build succeeded: ${final.outputDir}${final.sizeText ? ' (' + final.sizeText + ')' : ''}.`);
      return { detail: [final.sizeText, final.durationSec != null ? formatDuration(final.durationSec * 1000) : ''].filter(Boolean).join(' · ') };
    },
  };

  executors['unity-test'] = {
    label,
    async run(step, io) {
      need(UNITY);
      if (!step.project) throw new Error('Pick the Unity project.');
      const job = await call(UNITY, 'test', { project: step.project, platform: step.platform === 'PlayMode' ? 'PlayMode' : 'EditMode', wait: false }, { timeoutMs: 60 * 1000 });
      const final = job.status === 'running' ? await followUnityJob(io, job, 'test run') : job;
      if (final.status === 'cancelled') throw new CancelledError('The Unity test run was cancelled.');
      const t = final.tests;
      const summary = t ? `${t.passed}/${t.total} passed${t.failed ? `, ${t.failed} failed` : ''}` : '';
      if (final.status !== 'succeeded') throw new Error(`${final.message || 'Tests failed.'}${summary ? ' (' + summary + ')' : ''}`);
      io.set('projectPath', io.ctx.projectPath || final.projectPath || '');
      return { detail: summary };
    },
  };

  executors.command = {
    label,
    async run(step, io) {
      // {notes} is not offered in commands (it is free text: quoting trouble); use PIPELINE_NOTES_FILE.
      const vars = templateVars(io.ctx, { notes: '{notes}' });
      const command = render(step.command, vars);
      const cwd = render(step.cwd || '', vars) || io.ctx.projectPath || '';
      if (!cwd) throw new Error('Choose the working folder for this command.');
      const env = {
        PIPELINE_NAME: String(io.ctx.pipeline || ''),
        PIPELINE_VERSION: String(io.ctx.version || ''),
        PIPELINE_GAME: String(io.ctx.game || ''),
        PIPELINE_OUTPUT_DIR: String(io.ctx.outputDir || ''),
        PIPELINE_BUILD_ID: String(io.ctx.buildId || ''),
        PIPELINE_PROJECT_DIR: String(io.ctx.projectPath || ''),
      };
      if (deps.writeNotesFile) env.PIPELINE_NOTES_FILE = deps.writeNotesFile(io.runId, io.ctx.notes || '');
      io.log(`> ${command}`);
      io.log(`  (in ${cwd})`);
      const timeoutMs = Math.max(1, Math.min(24 * 60, Number(step.timeoutMin) || 30)) * 60 * 1000;
      const r = await deps.runCommand({ command, cwd, shell: step.shell, timeoutMs, env, signal: io.signal, onLine: (l) => io.log(l) });
      if (r.cancelled) throw new CancelledError();
      if (r.timedOut) throw new Error(`Timed out after ${Math.round(timeoutMs / 60000)} min.`);
      if (r.code !== 0) throw new Error(`Exited with code ${r.code}.`);
      return { detail: 'exit 0' };
    },
  };

  executors['patch-notes'] = {
    label,
    async run(step, io) {
      let notes;
      if (io.overrides.notes) {
        notes = String(io.overrides.notes);
        io.log('Using the notes given when the run started.');
      } else {
        const repo = render(step.repo || '', templateVars(io.ctx)) || io.ctx.projectPath || '';
        if (!repo) throw new Error('Choose the git repository folder for the patch notes.');
        const r = await deps.collectNotes({ repo, since: step.since || 'last-run', lastCommit: io.ctx.lastCommit, count: step.count });
        io.set('commit', r.head);
        const from = r.base ? (r.base.kind === 'last-run' ? `since the last run (${r.base.ref})` : r.base.kind === 'tag' ? `since tag ${r.base.ref}` : `last ${r.base.ref} commits`) : '';
        io.log(`${r.commits.length} commit${r.commits.length === 1 ? '' : 's'} ${from}:`);
        for (const c of r.commits.slice(0, 200)) io.log(`  ${c.short} ${c.subject}`);
        notes = r.notes || String(step.empty || 'Bug fixes and improvements.');
      }
      io.set('notes', notes);
      if (step.review) {
        io.detail('Waiting for you to approve the notes');
        const r = await io.review(notes);
        notes = r.notes;
        io.log('Notes approved.');
      }
      io.log('---');
      io.log(notes);
      const lines = notes.split('\n').filter((l) => /^\s*-/.test(l)).length;
      return { detail: lines ? `${lines} item${lines === 1 ? '' : 's'}` : 'ready' };
    },
  };

  executors['steam-upload'] = {
    label,
    async run(step, io) {
      need(STEAM);
      const game = step.game || io.ctx.game;
      if (!game) throw new Error('Pick the Steam game.');
      if (!io.ctx.game) io.set('game', game);
      if (!io.ctx.version) throw new Error('No version yet: add a Version step before this one, or enter the version when starting the run.');
      const start = await call(STEAM, 'upload', { game, version: io.ctx.version, notes: io.ctx.notes || '', preview: !!step.preview, wait: false }, { timeoutMs: 5 * 60 * 1000 });
      const entryId = start.entryId;
      if (start.game) io.set('game', start.game);
      io.log(`SteamPipe ${step.preview ? 'preview' : 'upload'} started: ${start.game || game} v${io.ctx.version}.`);
      const onAbort = () => call(STEAM, 'cancel', { entryId }).catch(() => {});
      io.signal.addEventListener('abort', onAbort, { once: true });
      let entry;
      try {
        const st = await poll(
          io,
          async () => {
            const s = await call(STEAM, 'status', { entryId });
            const p = s.entry && s.entry.progress;
            if (p) io.detail(`${p.progressPercent != null ? Math.round(p.progressPercent) + '%' : 'uploading'}${p.etaSec ? ` · ${formatDuration(p.etaSec * 1000)} left` : ''}`);
            return s;
          },
          (s) => !s.entry || s.entry.status !== 'running'
        );
        entry = st.entry;
      } finally {
        io.signal.removeEventListener('abort', onAbort);
      }
      if (!entry) throw new Error('The upload disappeared from SteamPipe Uploader\'s history.');
      if (entry.changes) io.log(entry.changes);
      if (entry.status === 'cancelled') throw new Error('The upload was cancelled in SteamPipe Uploader.');
      if (entry.status !== 'success') throw new Error(entry.error || 'The upload failed — see SteamPipe Uploader for the log.');
      if (entry.buildId) io.set('buildId', entry.buildId);
      io.log(`Done${entry.buildId ? ': BuildID ' + entry.buildId : ''}. No branch was set live — do that in Steamworks.`);
      return { detail: entry.buildId ? `BuildID ${entry.buildId}` : step.preview ? 'preview ok' : 'uploaded' };
    },
  };

  executors.discord = {
    label,
    async run(step, io) {
      const url = step.webhook ? deps.getSecret(step.webhook) : null;
      if (!url) throw new Error('Set the Discord webhook URL in this step.');
      const content = renderLimited(step.template || DEFAULT_DISCORD, templateVars(io.ctx), MAX_CONTENT);
      if (!content.trim()) throw new Error('The message is empty.');
      const r = await deps.postWebhook(url, buildPayload({ content, username: step.username, allowMentions: !!step.allowMentions }), { signal: io.signal });
      io.log(content);
      return { detail: r && r.attempts > 1 ? `posted (after ${r.attempts - 1} retr${r.attempts === 2 ? 'y' : 'ies'})` : 'posted' };
    },
  };

  executors.notify = {
    label,
    async run(step, io) {
      const vars = templateVars(io.ctx);
      await deps.notify(render(step.title, vars) || 'Build Pipeline', render(step.body, vars), { webhook: !!step.phone });
      return { detail: step.phone ? 'desktop + phone' : 'desktop' };
    },
  };

  return executors;
}

module.exports = { STEP_TYPES, DEFAULT_DISCORD, createExecutors, bumpVersion, newTailLines, templateVars, label, sleep, VERSION_RE };
