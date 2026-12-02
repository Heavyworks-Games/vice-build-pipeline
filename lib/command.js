'use strict';
// "Command" step: runs a shell command or script, streams its output line by line, kills the whole
// process tree on Stop / timeout. Exit code 0 = success.

const os = require('os');
const path = require('path');
const fs = require('fs');
const childProcess = require('child_process');

function killTree(pid, { spawnSync = childProcess.spawnSync } = {}) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch {
      /* already gone */
    }
  } else {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        /* gone */
      }
    }
  }
}

/** [file, args, options] for the chosen shell. */
function shellInvocation(command, shell) {
  if (process.platform !== 'win32') return ['/bin/sh', ['-c', command], {}];
  if (shell === 'powershell') {
    return ['powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {}];
  }
  const comspec = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
  return [comspec, ['/d', '/s', '/c', `"${command}"`], { windowsVerbatimArguments: true }];
}

/**
 * opts: { command, cwd, shell: 'cmd' | 'powershell', timeoutMs, env, signal, onLine(line, stream) }.
 * Resolves { code, timedOut, cancelled }.
 */
function runCommand(opts, { spawn = childProcess.spawn, kill = killTree } = {}) {
  return new Promise((resolve, reject) => {
    const command = String(opts.command || '').trim();
    if (!command) return reject(new Error('Enter a command.'));
    const cwd = opts.cwd || os.homedir();
    if (!path.isAbsolute(cwd) || /^\\\\/.test(cwd)) return reject(new Error('The working folder must be an absolute local folder.'));
    if (!fs.existsSync(cwd)) return reject(new Error(`Working folder not found: ${cwd}`));
    const [file, args, extra] = shellInvocation(command, opts.shell);
    let child;
    try {
      child = spawn(file, args, { cwd, env: { ...process.env, ...(opts.env || {}) }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', ...extra });
    } catch (err) {
      return reject(err);
    }
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    const bufs = { stdout: '', stderr: '' };
    const emit = (stream, chunk) => {
      bufs[stream] += chunk.toString('utf8');
      const parts = bufs[stream].split(/\r?\n/);
      bufs[stream] = parts.pop();
      for (const l of parts) if (opts.onLine) opts.onLine(l, stream);
    };
    child.stdout.on('data', (c) => emit('stdout', c));
    child.stderr.on('data', (c) => emit('stderr', c));
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          kill(child.pid);
        }, opts.timeoutMs)
      : null;
    const onAbort = () => {
      cancelled = true;
      kill(child.pid);
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    const done = (fn) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
      for (const s of ['stdout', 'stderr']) if (bufs[s] && opts.onLine) opts.onLine(bufs[s], s);
      fn();
    };
    child.on('error', (err) => done(() => reject(err.code === 'ENOENT' ? new Error(`Couldn't start ${path.basename(file)}.`) : err)));
    child.on('close', (code) => done(() => resolve({ code: code == null ? -1 : code, timedOut, cancelled })));
  });
}

module.exports = { runCommand, killTree, shellInvocation };
