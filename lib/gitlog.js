'use strict';
// Patch notes from git history: commits since the last successful run (or the latest tag, or the
// last N), turned into a short, player-facing list.

const os = require('os');
const childProcess = require('child_process');

const FS = '\x1f';
const RS = '\x1e';

/**
 * Runs git with `-C repo`. The process starts in a neutral folder (not the repository), so a
 * `git.exe` planted in a project folder is never picked up instead of the real one.
 */
function git(repo, args, { execFile = childProcess.execFile, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', repo, ...args], { cwd: os.homedir(), windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message || '').trim().split(/\r?\n/)[0];
        return reject(Object.assign(new Error(msg || 'git failed'), { code: err.code === 'ENOENT' ? 'NO_GIT' : 'GIT_FAILED' }));
      }
      resolve(String(stdout));
    });
  });
}

function parseLog(text) {
  return String(text || '')
    .split(RS)
    .map((r) => r.replace(/^\s+/, ''))
    .filter(Boolean)
    .map((r) => {
      const [hash, short, subject, author, date] = r.split(FS);
      return { hash, short, subject: (subject || '').trim(), author: author || '', date: (date || '').trim() };
    })
    .filter((c) => c.hash && c.subject);
}

const SKIP = /^(wip\b|fixup!|squash!|amend!|merge (branch|pull request|remote-tracking)|revert "|bump version|chore\(release\)|v?\d+\.\d+(\.\d+)?$)/i;
const SKIP_TAG = /\[(skip notes|no notes|internal)\]/i;
const KINDS = [
  { re: /^(feat|feature|add)(\([^)]*\))?!?:\s*/i, group: 'New' },
  { re: /^(fix|bugfix|hotfix)(\([^)]*\))?!?:\s*/i, group: 'Fixes' },
  { re: /^(perf|improve|improvement)(\([^)]*\))?!?:\s*/i, group: 'Improvements' },
  { re: /^(chore|ci|build|test|tests|refactor|docs|style)(\([^)]*\))?!?:\s*/i, group: null }, // internal: left out
];

/** One commit subject -> { group, text } (group null = leave out of the notes). */
function classify(subject) {
  for (const k of KINDS) {
    if (k.re.test(subject)) {
      const text = subject.replace(k.re, '');
      return { group: k.group, text: text.charAt(0).toUpperCase() + text.slice(1) };
    }
  }
  return { group: 'Changes', text: subject };
}

/**
 * Commits -> notes text. Grouped ("New", "Fixes", "Improvements", "Changes") when commits use
 * conventional prefixes, otherwise a plain bullet list. Duplicates and noise are dropped.
 */
function formatNotes(commits, { group = true, max = 40 } = {}) {
  const seen = new Set();
  const items = [];
  for (const c of commits) {
    const subject = String(c.subject || '').trim();
    if (!subject || SKIP.test(subject) || SKIP_TAG.test(subject)) continue;
    const { group: g, text } = classify(subject);
    if (!g) continue;
    const key = text.toLowerCase().replace(/[.!\s]+$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ group: g, text: text.replace(/\s+$/, '') });
  }
  const list = items.slice(0, max);
  const more = items.length - list.length;
  const groups = [...new Set(list.map((i) => i.group))];
  let out;
  if (!group || groups.length <= 1) {
    out = list.map((i) => `- ${i.text}`).join('\n');
  } else {
    const order = ['New', 'Improvements', 'Fixes', 'Changes'];
    out = order
      .filter((g) => groups.includes(g))
      .map((g) => `${g}:\n` + list.filter((i) => i.group === g).map((i) => `- ${i.text}`).join('\n'))
      .join('\n\n');
  }
  if (more > 0) out += `\n- …and ${more} more`;
  return out;
}

/**
 * { repo, since: 'last-run' | 'tag' | 'count', lastCommit?, count? } ->
 * { commits, range, head, notes, base }. `last-run` falls back to the latest tag, then to `count`.
 */
async function collect(opts, deps = {}) {
  const repo = opts.repo;
  const run = (args) => git(repo, args, deps);
  const head = (await run(['rev-parse', 'HEAD'])).trim();
  let range = null;
  let base = null;
  if (opts.since !== 'count') {
    if (opts.since === 'last-run' && opts.lastCommit && /^[0-9a-f]{7,40}$/i.test(opts.lastCommit)) {
      try {
        await run(['cat-file', '-e', `${opts.lastCommit}^{commit}`]);
        range = `${opts.lastCommit}..HEAD`;
        base = { kind: 'last-run', ref: opts.lastCommit.slice(0, 10) };
      } catch {
        range = null; // history rewritten: fall back to the tag
      }
    }
    if (!range) {
      try {
        const tag = (await run(['describe', '--tags', '--abbrev=0'])).trim();
        if (tag) {
          range = `${tag}..HEAD`;
          base = { kind: 'tag', ref: tag };
        }
      } catch {
        range = null; // no tags
      }
    }
  }
  const count = Math.max(1, Math.min(200, Number(opts.count) || 20));
  const args = ['log', '--no-merges', `--pretty=format:%H${FS}%h${FS}%s${FS}%an${FS}%aI${RS}`];
  if (range) args.push(range, '-n', '300');
  else {
    args.push('-n', String(count));
    base = { kind: 'count', ref: String(count) };
  }
  const commits = parseLog(await run(args));
  return { head, range, base, commits, notes: formatNotes(commits) };
}

module.exports = { git, parseLog, classify, formatNotes, collect };
