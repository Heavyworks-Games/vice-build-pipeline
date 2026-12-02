'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { parseLog, classify, formatNotes, collect } = require('../lib/gitlog');

const FS = '\x1f';
const RS = '\x1e';

test('parseLog reads git log --pretty records', () => {
  const text = `aaa111${FS}aaa1${FS}Fix the door${FS}Ada${FS}2026-11-01T10:00:00+01:00${RS}\nbbb222${FS}bbb2${FS}  feat: Food trucks  ${FS}Bo${FS}2026-11-02T10:00:00+01:00${RS}\n`;
  assert.deepEqual(parseLog(text), [
    { hash: 'aaa111', short: 'aaa1', subject: 'Fix the door', author: 'Ada', date: '2026-11-01T10:00:00+01:00' },
    { hash: 'bbb222', short: 'bbb2', subject: 'feat: Food trucks', author: 'Bo', date: '2026-11-02T10:00:00+01:00' },
  ]);
  assert.deepEqual(parseLog(''), []);
});

test('classify: conventional prefixes, internal kinds left out', () => {
  assert.deepEqual(classify('feat(ui): new shop screen'), { group: 'New', text: 'New shop screen' });
  assert.deepEqual(classify('fix: crash when loading saves'), { group: 'Fixes', text: 'Crash when loading saves' });
  assert.deepEqual(classify('perf: faster loading'), { group: 'Improvements', text: 'Faster loading' });
  assert.equal(classify('chore: bump deps').group, null);
  assert.deepEqual(classify('Better door sounds'), { group: 'Changes', text: 'Better door sounds' });
});

test('formatNotes: plain list without prefixes, groups with them, noise and duplicates dropped', () => {
  const plain = formatNotes([{ subject: 'Better door sounds' }, { subject: 'WIP stuff' }, { subject: 'Merge branch main' }, { subject: 'Better door sounds.' }, { subject: 'Secret thing [skip notes]' }, { subject: '1.2.3' }]);
  assert.equal(plain, '- Better door sounds');
  const grouped = formatNotes([{ subject: 'fix: crash on save' }, { subject: 'feat: pizza cart' }, { subject: 'chore: ci' }, { subject: 'Tweaked UI colors' }]);
  assert.equal(grouped, 'New:\n- Pizza cart\n\nFixes:\n- Crash on save\n\nChanges:\n- Tweaked UI colors');
  const many = formatNotes(Array.from({ length: 45 }, (_, i) => ({ subject: `Change ${i}` })), { max: 40 });
  assert.match(many, /- …and 5 more$/);
  assert.equal(formatNotes([]), '');
});

test('collect: since last run commit, since tag, last N, rewritten history falls back', async (t) => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
  } catch {
    t.skip('git not installed');
    return;
  }
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-git-'));
  const g = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' } }).trim();
  g('init', '-q');
  const commit = (msg) => {
    fs.writeFileSync(path.join(repo, 'f.txt'), msg + Math.random());
    g('add', '-A');
    g('commit', '-q', '-m', msg);
    return g('rev-parse', 'HEAD');
  };
  commit('Initial');
  commit('feat: old feature');
  g('tag', 'v1.0.0');
  const afterTag = commit('fix: door crash');
  commit('feat: pizza cart');

  const byTag = await collect({ repo, since: 'last-run' });
  assert.equal(byTag.base.kind, 'tag');
  assert.equal(byTag.base.ref, 'v1.0.0');
  assert.deepEqual(byTag.commits.map((c) => c.subject), ['feat: pizza cart', 'fix: door crash']);
  assert.equal(byTag.notes, 'New:\n- Pizza cart\n\nFixes:\n- Door crash');
  assert.equal(byTag.head, g('rev-parse', 'HEAD'));

  const byRun = await collect({ repo, since: 'last-run', lastCommit: afterTag });
  assert.equal(byRun.base.kind, 'last-run');
  assert.deepEqual(byRun.commits.map((c) => c.subject), ['feat: pizza cart']);

  const gone = await collect({ repo, since: 'last-run', lastCommit: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' });
  assert.equal(gone.base.kind, 'tag', 'unknown commit falls back to the tag');

  const lastN = await collect({ repo, since: 'count', count: 2 });
  assert.equal(lastN.base.kind, 'count');
  assert.equal(lastN.commits.length, 2);

  await assert.rejects(collect({ repo: path.join(repo, 'nope'), since: 'tag' }), (e) => e.code === 'GIT_FAILED');
});
