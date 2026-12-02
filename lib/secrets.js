'use strict';
// Webhook URLs (secrets) encrypted with Windows DPAPI (electron safeStorage), kept in the module's
// storage. Pipelines only hold a reference ("w-…"); the UI only ever sees a masked label.

const crypto = require('crypto');

const KEY = 'secrets';
const GRACE_MS = 24 * 60 * 60 * 1000; // unreferenced secrets younger than this survive a cleanup (unsaved edits)

class Secrets {
  /** storage: vice.storage; safeStorage: electron.safeStorage */
  constructor(storage, safeStorage, { now = Date.now } = {}) {
    this.storage = storage;
    this.safe = safeStorage;
    this.now = now;
  }

  available() {
    try {
      return !!(this.safe && this.safe.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  _all() {
    const v = this.storage.get(KEY, {});
    return v && typeof v === 'object' ? v : {};
  }

  /** Encrypts and stores `value`; returns its reference. */
  set(value, label = '') {
    if (!this.available()) throw new Error('Windows encryption (DPAPI) is not available, so the webhook URL can\'t be stored safely.');
    const ref = `w-${crypto.randomBytes(6).toString('hex')}`;
    const all = this._all();
    all[ref] = { enc: this.safe.encryptString(String(value)).toString('base64'), label: String(label).slice(0, 80), createdAt: this.now() };
    this.storage.set(KEY, all);
    return ref;
  }

  get(ref) {
    const e = this._all()[ref];
    if (!e) return null;
    try {
      return this.safe.decryptString(Buffer.from(e.enc, 'base64'));
    } catch {
      return null;
    }
  }

  label(ref) {
    const e = this._all()[ref];
    return e ? e.label : '';
  }

  labels() {
    const out = {};
    for (const [ref, e] of Object.entries(this._all())) out[ref] = e.label;
    return out;
  }

  remove(ref) {
    const all = this._all();
    if (!(ref in all)) return false;
    delete all[ref];
    this.storage.set(KEY, all);
    return true;
  }

  /** Drops secrets no pipeline uses any more (except fresh ones that may belong to an unsaved edit). */
  prune(usedRefs) {
    const used = new Set(usedRefs);
    const all = this._all();
    let changed = false;
    for (const [ref, e] of Object.entries(all)) {
      if (!used.has(ref) && this.now() - (e.createdAt || 0) > GRACE_MS) {
        delete all[ref];
        changed = true;
      }
    }
    if (changed) this.storage.set(KEY, all);
    return changed;
  }
}

module.exports = { Secrets };
