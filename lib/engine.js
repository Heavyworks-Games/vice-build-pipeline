'use strict';
// The run engine: runs a pipeline's enabled steps in order, one at a time, with per-step status,
// duration and log; stops at the first failing step (unless it is marked optional); Stop cancels.
// Step work is done by executors ({ label(step), run(step, io) }) so this file has no Vice code.

const { EventEmitter } = require('events');

const MAX_LOG_LINES = 2000;

function newRunId(now) {
  const d = new Date(now);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${Math.random().toString(36).slice(2, 6)}`;
}

class CancelledError extends Error {
  constructor(message = 'Stopped.') {
    super(message);
    this.code = 'CANCELLED';
  }
}

class Run extends EventEmitter {
  /**
   * @param {object} o
   * @param {object} o.pipeline  { id, name, steps: [{ id, type, enabled, optional?, ...config }] }
   * @param {Record<string, { label: (step) => string, run: (step, io) => Promise<any> }>} o.executors
   * @param {object} [o.overrides] { version?, notes? } (from the Run dialog or an agent)
   * @param {object} [o.ctx] initial context (e.g. lastVersion / lastCommit of the pipeline)
   */
  constructor({ pipeline, executors, origin = 'ui', by = '', sessionId = null, overrides = {}, ctx = {}, now = Date.now, id }) {
    super();
    this.now = now;
    this.id = id || newRunId(now());
    this.pipeline = JSON.parse(JSON.stringify(pipeline));
    this.executors = executors;
    this.origin = origin;
    this.by = by;
    this.sessionId = sessionId;
    this.overrides = { ...overrides };
    this.status = 'pending';
    this.error = '';
    this.warnings = [];
    this.startedAt = null;
    this.endedAt = null;
    this.waiting = null; // { stepId, kind: 'review', notes }
    this.abort = new AbortController();
    this.cancelReason = '';
    this.ctx = {
      pipeline: this.pipeline.name,
      game: this.pipeline.game || '',
      version: '',
      notes: '',
      buildId: '',
      outputDir: '',
      project: '',
      target: '',
      commit: '',
      ...ctx,
    };
    if (this.overrides.version) this.ctx.version = String(this.overrides.version);
    if (this.overrides.notes) this.ctx.notes = String(this.overrides.notes);
    this.steps = (this.pipeline.steps || []).map((s) => {
      const ex = executors[s.type];
      return {
        id: s.id,
        type: s.type,
        label: ex ? ex.label(s) : `Unknown step "${s.type}"`,
        optional: !!s.optional,
        status: s.enabled === false ? 'skipped' : 'pending',
        startedAt: null,
        endedAt: null,
        detail: '',
        error: '',
        log: [],
        logDropped: 0,
      };
    });
    this._review = null;
  }

  get running() {
    return this.status === 'running';
  }

  /** Runs the pipeline. Resolves with the final snapshot (never rejects). */
  async start() {
    if (this.status !== 'pending') throw new Error('This run was already started.');
    this.status = 'running';
    this.startedAt = this.now();
    this.ctx.startedAt = this.startedAt;
    this._emit();
    const aborted = new Promise((_, reject) => this.abort.signal.addEventListener('abort', () => reject(new CancelledError(this.cancelReason || 'Stopped.')), { once: true }));
    aborted.catch(() => {});
    for (let i = 0; i < this.steps.length; i++) {
      const rec = this.steps[i];
      if (rec.status === 'skipped') continue;
      if (this.abort.signal.aborted) {
        rec.status = 'cancelled';
        continue;
      }
      const step = this.pipeline.steps[i];
      const ex = this.executors[step.type];
      rec.status = 'running';
      rec.startedAt = this.now();
      this._emit();
      try {
        if (!ex) throw new Error(`Unknown step type "${step.type}".`);
        const result = await Promise.race([ex.run(step, this._io(rec)), aborted]);
        if (result && typeof result === 'object' && result.detail) rec.detail = String(result.detail);
        rec.status = 'done';
      } catch (err) {
        if (this.abort.signal.aborted || (err && err.code === 'CANCELLED')) {
          rec.status = 'cancelled';
          rec.error = this.cancelReason || 'Stopped.';
          if (!this.abort.signal.aborted) this.cancel(rec.error);
        } else {
          rec.status = 'failed';
          rec.error = (err && err.message) || String(err);
          if (!rec.optional) {
            this.error = `${rec.label}: ${rec.error}`;
            rec.endedAt = this.now();
            this._finishRest(i + 1, 'not-run');
            break;
          }
          this.warnings.push(`${rec.label}: ${rec.error}`);
        }
      } finally {
        if (!rec.endedAt) rec.endedAt = this.now();
        this.waiting = null;
        this._emit();
      }
      if (this.abort.signal.aborted) {
        this._finishRest(i + 1, 'cancelled');
        break;
      }
    }
    this.status = this.abort.signal.aborted ? 'cancelled' : this.error ? 'failed' : 'succeeded';
    if (this.status === 'cancelled' && !this.error) this.error = this.cancelReason || 'Stopped.';
    this.endedAt = this.now();
    this._emit();
    const snap = this.snapshot();
    this.emit('finished', snap);
    return snap;
  }

  _finishRest(from, status) {
    for (let j = from; j < this.steps.length; j++) if (this.steps[j].status === 'pending') this.steps[j].status = status;
  }

  /** Stop: aborts the running step (executors get io.signal) and skips the rest. */
  cancel(reason = 'Stopped by you.') {
    if (this.status !== 'running' && this.status !== 'pending') return false;
    if (this.abort.signal.aborted) return true;
    this.cancelReason = reason;
    if (this._review) {
      const r = this._review;
      this._review = null;
      r.reject(new CancelledError(reason));
    }
    this.abort.abort();
    return true;
  }

  /** Answer a pending review: { approve: true, notes? } continues (with edited notes), approve false stops. */
  resolveReview({ approve, notes } = {}) {
    if (!this._review) return false;
    const r = this._review;
    this._review = null;
    if (approve === false) {
      this.cancel('Patch notes not approved.');
      return true;
    }
    if (typeof notes === 'string') this.ctx.notes = notes.slice(0, 20000);
    this.waiting = null;
    r.resolve({ notes: this.ctx.notes });
    return true;
  }

  _io(rec) {
    const run = this;
    let lastEmit = 0;
    const touch = () => {
      const t = Date.now();
      if (t - lastEmit > 200) {
        lastEmit = t;
        run._emit();
      }
    };
    return {
      signal: this.abort.signal,
      ctx: this.ctx,
      overrides: this.overrides,
      runId: this.id,
      origin: this.origin,
      sessionId: this.sessionId,
      log(line) {
        for (const l of String(line == null ? '' : line).split(/\r?\n/)) {
          rec.log.push(l);
          if (rec.log.length > MAX_LOG_LINES) {
            const extra = rec.log.length - MAX_LOG_LINES;
            rec.log.splice(0, extra);
            rec.logDropped += extra;
          }
        }
        touch();
      },
      detail(text) {
        rec.detail = String(text || '').slice(0, 300);
        touch();
      },
      set(key, value) {
        run.ctx[key] = value;
      },
      /** Pauses until the user approves (optionally edited) notes, or stops the run. */
      review(notes) {
        if (run.abort.signal.aborted) return Promise.reject(new CancelledError(run.cancelReason));
        run.ctx.notes = notes;
        rec.status = 'waiting';
        run.waiting = { stepId: rec.id, kind: 'review', notes };
        const p = new Promise((resolve, reject) => (run._review = { resolve, reject }));
        run._emit();
        run.emit('review', { runId: run.id, stepId: rec.id, notes });
        return p.finally(() => {
          if (rec.status === 'waiting') rec.status = 'running';
          run._emit();
        });
      },
      throwIfCancelled() {
        if (run.abort.signal.aborted) throw new CancelledError(run.cancelReason);
      },
    };
  }

  _emit() {
    this.emit('update', this.snapshot());
  }

  /** Plain JSON view (without step logs unless `withLogs`). */
  snapshot(withLogs = false) {
    const end = this.endedAt || this.now();
    return {
      id: this.id,
      pipelineId: this.pipeline.id,
      pipelineName: this.pipeline.name,
      status: this.status,
      origin: this.origin,
      by: this.by,
      sessionId: this.sessionId,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      durationMs: this.startedAt ? end - this.startedAt : 0,
      error: this.error,
      warnings: this.warnings.slice(),
      waiting: this.waiting ? { ...this.waiting } : null,
      ctx: { ...this.ctx },
      steps: this.steps.map((s) => {
        const out = {
          id: s.id,
          type: s.type,
          label: s.label,
          optional: s.optional,
          status: s.status,
          startedAt: s.startedAt,
          endedAt: s.endedAt,
          durationMs: s.startedAt ? (s.endedAt || this.now()) - s.startedAt : null,
          detail: s.detail,
          error: s.error,
          logLines: s.log.length + s.logDropped,
        };
        if (withLogs) {
          out.log = s.log.slice();
          out.logDropped = s.logDropped;
        }
        return out;
      }),
    };
  }
}

module.exports = { Run, CancelledError, newRunId, MAX_LOG_LINES };
