'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { render, unknownVars, renderLimited, formatDuration } = require('../lib/template');

test('render: known vars, unknown left visible, literal braces, null -> empty', () => {
  assert.equal(render('**{game} v{version}**', { game: 'Food Cart', version: '1.2.0' }), '**Food Cart v1.2.0**');
  assert.equal(render('{nope} {game}', { game: 'X' }), '{nope} X');
  assert.equal(render('{{literal}} {game}', { game: 'X' }), '{literal} X');
  assert.equal(render('a{buildId}b', { buildId: null }), 'ab');
  assert.equal(render(null, {}), '');
  assert.equal(render('{toString}', {}), '{toString}', 'no prototype lookups');
});

test('unknownVars lists typos', () => {
  assert.deepEqual(unknownVars('{game} {versoin} {notes} {x}'), ['versoin', 'x']);
  assert.deepEqual(unknownVars('{{game}}'), []);
});

test('renderLimited shortens the notes first, then cuts', () => {
  const notes = Array.from({ length: 200 }, (_, i) => `- change number ${i}`).join('\n');
  const out = renderLimited('**{game} v{version}**\n\n{notes}\n\nGet it on Steam!', { game: 'G', version: '1.0.0', notes }, 2000);
  assert.ok(out.length <= 2000, String(out.length));
  assert.ok(out.startsWith('**G v1.0.0**'));
  assert.ok(out.endsWith('…\n\nGet it on Steam!'));
  const lines = out.split('\n');
  assert.match(lines[lines.indexOf('…') - 1], /^- change number \d+$/, 'cut at a line end');
  const plain = renderLimited('x'.repeat(3000), {}, 2000);
  assert.equal(plain.length, 2000);
  assert.ok(plain.endsWith('…'));
  assert.equal(renderLimited('{game}', { game: 'short' }, 2000), 'short');
});

test('formatDuration', () => {
  assert.equal(formatDuration(4200), '4s');
  assert.equal(formatDuration(125000), '2m 05s');
  assert.equal(formatDuration(3 * 3600000 + 7 * 60000), '3h 07m');
});
