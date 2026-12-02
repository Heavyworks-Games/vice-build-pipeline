'use strict';
// {placeholder} templates for Discord posts, notifications and commands.

const VARS = ['pipeline', 'game', 'version', 'notes', 'buildId', 'outputDir', 'project', 'target', 'date', 'commit', 'status', 'duration'];

/**
 * Replaces {name} with vars[name]. Unknown names stay as they are (so a typo is visible), `{{` / `}}`
 * are literal braces. Values are stringified; null / undefined become ''.
 */
function render(template, vars = {}) {
  return String(template == null ? '' : template).replace(/\{\{|\}\}|\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (m, name) => {
    if (m === '{{') return '{';
    if (m === '}}') return '}';
    if (!Object.prototype.hasOwnProperty.call(vars, name)) return m;
    const v = vars[name];
    return v == null ? '' : String(v);
  });
}

/** Names used in a template that are not known variables (for the editor's warning). */
function unknownVars(template) {
  const out = new Set();
  String(template || '').replace(/\{\{|\}\}|\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (m, name) => {
    if (name && !VARS.includes(name)) out.add(name);
    return m;
  });
  return [...out];
}

/**
 * Renders a message that must fit `max` characters (Discord: 2000). When it doesn't, the {notes}
 * part is shortened first (ending with "…"), then the whole text is cut.
 */
function renderLimited(template, vars, max) {
  const full = render(template, vars);
  if (full.length <= max) return full;
  const notes = vars && vars.notes != null ? String(vars.notes) : '';
  if (notes && String(template).includes('{notes}')) {
    const without = render(template, { ...vars, notes: '' });
    const room = max - without.length - 1;
    if (room > 20) {
      let cut = notes.slice(0, room);
      const nl = cut.lastIndexOf('\n');
      if (nl > room * 0.6) cut = cut.slice(0, nl);
      const text = render(template, { ...vars, notes: cut.trimEnd() + '\n…' });
      if (text.length <= max) return text;
    }
  }
  return full.slice(0, max - 1) + '…';
}

function formatDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

module.exports = { VARS, render, unknownVars, renderLimited, formatDuration };
