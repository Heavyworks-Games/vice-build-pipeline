'use strict';
// Pipelines and run history in the module's data folder (plain JSON, written atomically).
//   pipelines.json   { version: 1, pipelines: [...] }
//   runs.json        [run summary, newest first] (last MAX_RUNS)
//   runs/<id>.json   a finished run with its step logs

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { STEP_TYPES } = require('./steps');

const MAX_RUNS = 50;
const MAX_PIPELINES = 100;
const MAX_STEPS = 30;

function readJson(file, fallback) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return JSON.parse(text);
  } catch (err) {
    if (err.code !== 'ENOENT' && fs.existsSync(file)) {
      // Keep an unreadable file aside instead of overwriting it silently.
      try {
        fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`);
      } catch {
        /* ignore */
      }
    }
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

const newId = (prefix) => `${prefix}-${crypto.randomBytes(5).toString('hex')}`;

const str = (v, max = 4000) => (v == null ? '' : String(v)).slice(0, max);

/** Cleans a step coming from the UI: known type, known keys, sane values. */
function cleanStep(raw) {
  if (!raw || typeof raw !== 'object' || !STEP_TYPES[raw.type]) throw new Error(`Unknown step type "${raw && raw.type}".`);
  const t = STEP_TYPES[raw.type];
  const step = { id: typeof raw.id === 'string' && /^[\w-]{1,40}$/.test(raw.id) ? raw.id : newId('s'), type: raw.type, enabled: raw.enabled !== false, optional: !!raw.optional };
  for (const [k, def] of Object.entries(t.defaults)) {
    const v = raw[k];
    if (v === undefined) step[k] = def;
    else if (typeof def === 'boolean') step[k] = !!v;
    else if (typeof def === 'number') step[k] = Number.isFinite(Number(v)) ? Number(v) : def;
    else step[k] = str(v, k === 'template' || k === 'command' || k === 'body' ? 4000 : 500);
  }
  return step;
}

function cleanPipeline(raw, existing) {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid pipeline.');
  const name = str(raw.name, 80).trim();
  if (!name) throw new Error('Give the pipeline a name.');
  const steps = Array.isArray(raw.steps) ? raw.steps.slice(0, MAX_STEPS).map(cleanStep) : [];
  const ids = new Set();
  for (const s of steps) {
    while (ids.has(s.id)) s.id = newId('s');
    ids.add(s.id);
  }
  return {
    id: existing ? existing.id : newId('p'),
    name,
    game: str(raw.game, 120).trim(),
    color: /^#[0-9a-f]{6}$/i.test(raw.color || '') ? raw.color : '',
    steps,
    createdAt: existing ? existing.createdAt : Date.now(),
    updatedAt: Date.now(),
    lastVersion: existing ? existing.lastVersion || '' : '',
    lastCommit: existing ? existing.lastCommit || '' : '',
  };
}

class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(path.join(dir, 'runs'), { recursive: true });
    const p = readJson(this.file('pipelines.json'), { version: 1, pipelines: [] });
    this.pipelines = Array.isArray(p.pipelines) ? p.pipelines : [];
    const r = readJson(this.file('runs.json'), []);
    this.runs = Array.isArray(r) ? r : [];
    // Runs that were "running" when Vice quit can't be resumed.
    let changed = false;
    for (const run of this.runs) {
      if (run.status === 'running' || run.status === 'pending') {
        run.status = 'cancelled';
        run.error = run.error || 'Vice was closed while this run was going.';
        changed = true;
      }
    }
    if (changed) this.saveRuns();
  }

  file(name) {
    return path.join(this.dir, name);
  }

  savePipelines() {
    writeJson(this.file('pipelines.json'), { version: 1, pipelines: this.pipelines });
  }

  saveRuns() {
    writeJson(this.file('runs.json'), this.runs);
  }

  pipeline(id) {
    return this.pipelines.find((p) => p.id === id) || null;
  }

  /** By id, or by name (exact, then unique partial, case-insensitive). */
  findPipeline(ref) {
    const q = String(ref || '').trim();
    if (!q) return null;
    const byId = this.pipeline(q);
    if (byId) return byId;
    const lc = q.toLowerCase();
    const exact = this.pipelines.filter((p) => p.name.toLowerCase() === lc);
    if (exact.length === 1) return exact[0];
    const part = this.pipelines.filter((p) => p.name.toLowerCase().includes(lc));
    return part.length === 1 ? part[0] : null;
  }

  savePipeline(raw) {
    const existing = raw && raw.id ? this.pipeline(raw.id) : null;
    if (!existing && this.pipelines.length >= MAX_PIPELINES) throw new Error(`At most ${MAX_PIPELINES} pipelines.`);
    const p = cleanPipeline(raw, existing);
    if (existing) this.pipelines[this.pipelines.indexOf(existing)] = p;
    else this.pipelines.push(p);
    this.savePipelines();
    return p;
  }

  deletePipeline(id) {
    const before = this.pipelines.length;
    this.pipelines = this.pipelines.filter((p) => p.id !== id);
    if (this.pipelines.length !== before) this.savePipelines();
    return before !== this.pipelines.length;
  }

  duplicatePipeline(id) {
    const p = this.pipeline(id);
    if (!p) throw new Error('Pipeline not found.');
    // Secrets (webhook refs) are copied by reference: both pipelines post to the same webhook.
    return this.savePipeline({ ...JSON.parse(JSON.stringify(p)), id: undefined, name: `${p.name} (copy)`, steps: p.steps.map((s) => ({ ...s, id: undefined })) });
  }

  reorder(ids) {
    const map = new Map(this.pipelines.map((p) => [p.id, p]));
    const next = ids.map((id) => map.get(id)).filter(Boolean);
    for (const p of this.pipelines) if (!next.includes(p)) next.push(p);
    this.pipelines = next;
    this.savePipelines();
  }

  /** A run snapshot (with logs) is final: summary into runs.json, full copy into runs/<id>.json. */
  recordRun(full) {
    const summary = { ...full, steps: full.steps.map(({ log, logDropped, ...s }) => s) };
    this.runs = [summary, ...this.runs.filter((r) => r.id !== full.id)];
    const dropped = this.runs.splice(MAX_RUNS);
    for (const r of dropped) {
      try {
        fs.rmSync(path.join(this.dir, 'runs', `${r.id}.json`), { force: true });
      } catch {
        /* ignore */
      }
    }
    this.saveRuns();
    if (full.status !== 'running') writeJson(path.join(this.dir, 'runs', `${full.id}.json`), full);
    if (full.status === 'succeeded') {
      const p = this.pipeline(full.pipelineId);
      if (p) {
        if (full.ctx && full.ctx.version) p.lastVersion = full.ctx.version;
        if (full.ctx && full.ctx.commit) p.lastCommit = full.ctx.commit;
        this.savePipelines();
      }
    }
  }

  run(id) {
    if (!/^[\w-]{1,60}$/.test(String(id || ''))) return null;
    return readJson(path.join(this.dir, 'runs', `${id}.json`), null) || this.runs.find((r) => r.id === id) || null;
  }

  lastRun(pipelineId) {
    return this.runs.find((r) => r.pipelineId === pipelineId) || null;
  }

  clearRuns(pipelineId) {
    const keep = [];
    for (const r of this.runs) {
      if (!pipelineId || r.pipelineId === pipelineId) {
        try {
          fs.rmSync(path.join(this.dir, 'runs', `${r.id}.json`), { force: true });
        } catch {
          /* ignore */
        }
      } else keep.push(r);
    }
    this.runs = keep;
    this.saveRuns();
  }
}

module.exports = { Store, cleanStep, cleanPipeline, readJson, writeJson, MAX_RUNS, newId };
