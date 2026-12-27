// server/sandbox_bot.mjs —— 原生 Bot 子进程沙箱封装（支持 Linux bubblewrap + rlimit 隔离）

import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';

let _hasBwrap = null;
function hasBwrap() {
  if (process.platform !== 'linux') return false;
  if (_hasBwrap !== null) return _hasBwrap;
  try {
    const r = spawnSync('which', ['bwrap'], { stdio: 'ignore' });
    _hasBwrap = r.status === 0;
  } catch (_) {
    _hasBwrap = false;
  }
  return _hasBwrap;
}

let _hasPrlimit = null;
function hasPrlimit() {
  if (process.platform !== 'linux') return false;
  if (_hasPrlimit !== null) return _hasPrlimit;
  try {
    const r = spawnSync('which', ['prlimit'], { stdio: 'ignore' });
    _hasPrlimit = r.status === 0;
  } catch (_) {
    _hasPrlimit = false;
  }
  return _hasPrlimit;
}

export class SandboxBot {
  constructor(binaryPath, opts = {}) {
    this.binaryPath = path.resolve(binaryPath);
    this.maxTimeouts = opts.maxTimeouts ?? 30;
    this.timeouts = 0;
    this.exited = false;
    this._acc = '';
    this._lines = [];
    this._waiter = null;

    let cmd = this.binaryPath;
    const extraArgs = Array.isArray(opts.args) ? opts.args.map(String) : [];
    let args = [...extraArgs];

    if (process.platform === 'linux') {
      const botDir = path.dirname(this.binaryPath);
      const botFile = path.basename(this.binaryPath);
      const wrapArgs = [];
      if (hasBwrap()) {
        wrapArgs.push(
          'bwrap',
          '--ro-bind', '/usr', '/usr',
          '--ro-bind', '/lib', '/lib',
        );
        // 某些发行版需要 /lib64 与 /etc/ld.so.cache
        wrapArgs.push('--ro-bind-try', '/lib64', '/lib64');
        wrapArgs.push('--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache');
        wrapArgs.push(
          '--ro-bind', botDir, '/bot',
          '--proc', '/proc',
          '--dev', '/dev',
          '--tmpfs', '/tmp',
          '--unshare-all',
          '--die-with-parent',
          '--new-session',
          '--chdir', '/bot',
        );
        if (hasPrlimit()) {
          wrapArgs.push('prlimit', '--as=268435456', '--fsize=0', '--nofile=16');
        }
        wrapArgs.push(`/bot/${botFile}`, ...extraArgs);
        cmd = 'nice';
        args = ['-n', String(opts.nice ?? 10), ...wrapArgs];
      } else if (hasPrlimit()) {
        cmd = 'nice';
        args = ['-n', String(opts.nice ?? 10), 'prlimit', '--as=268435456', '--fsize=0', this.binaryPath, ...extraArgs];
      }
    }

    this.proc = spawn(cmd, args, {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this._acc += chunk;
      let idx;
      while ((idx = this._acc.indexOf('\n')) !== -1) {
        const line = this._acc.slice(0, idx).replace(/\r$/, '');
        this._acc = this._acc.slice(idx + 1);
        if (this._waiter) {
          const fn = this._waiter;
          this._waiter = null;
          fn(line);
        } else if (this._lines.length < 64) {
          this._lines.push(line);
        }
      }
    });

    const onEnd = () => {
      this.exited = true;
      if (this._waiter) {
        const fn = this._waiter;
        this._waiter = null;
        fn(null);
      }
    };
    this.proc.on('exit', onEnd);
    this.proc.on('error', onEnd);
    this.proc.stdin.on('error', () => {});
  }

  pushInput(text) {
    if (this.exited || !this.proc.stdin.writable) return;
    try {
      this.proc.stdin.write(text);
    } catch (_) {}
  }

  readOutputLine(timeoutMs = 50, fallback = '') {
    if (this._lines.length > 0) {
      return Promise.resolve(this._lines.shift());
    }
    if (this.exited) {
      return Promise.resolve(fallback);
    }
    return new Promise((resolve) => {
      let timer = null;
      const done = (val, timedOut = false) => {
        if (timer) { clearTimeout(timer); timer = null; }
        if (this._waiter === onLine) this._waiter = null;
        if (timedOut) {
          this.timeouts++;
          if (this.timeouts >= this.maxTimeouts) {
            this.close();
          }
        }
        resolve(val == null ? fallback : val);
      };
      const onLine = (ln) => done(ln, false);
      this._waiter = onLine;
      timer = setTimeout(() => done(fallback, true), timeoutMs);
    });
  }

  close() {
    if (this.exited && !this.proc) return;
    this.exited = true;
    try { this.proc.stdin.end(); } catch (_) {}
    try { this.proc.kill('SIGKILL'); } catch (_) {}
    if (this._waiter) {
      const fn = this._waiter;
      this._waiter = null;
      fn(null);
    }
  }
}
