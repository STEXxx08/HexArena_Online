// server/source_check.mjs —— C++ 上传源码安全白名单校验（与 dev/build.py 保持一致）

export const MAX_CPP_BYTES = 256 * 1024;

const BLOCKED_HEADERS = new Set([
  'tlhelp32.h', 'psapi.h', 'shellapi.h', 'shlobj.h', 'shlwapi.h', 'ws2tcpip.h', 'ws2def.h',
  'iphlpapi.h', 'aclapi.h', 'sddl.h', 'userenv.h', 'objbase.h', 'ole2.h', 'accctrl.h',
  'lmcons.h', 'wtsapi32.h', 'dbghelp.h', 'imagehlp.h', 'io.h', 'direct.h', 'process.h',
  'conio.h', 'dos.h', 'share.h', 'unistd.h', 'fcntl.h', 'dlfcn.h', 'spawn.h', 'dirent.h',
  'pwd.h', 'grp.h', 'poll.h', 'netdb.h', 'ifaddrs.h', 'termios.h', 'mmsystem.h',
  'pthread.h', 'filesystem', 'fstream',
]);

const BLOCKED_PREFIX_DIRS = ['sys/', 'netinet/', 'arpa/', 'ddk/', 'linux/', 'asm/', 'mach/', 'windows'];

function isWordChar(ch) {
  return /[A-Za-z0-9_]/.test(ch || '');
}

function stripComments(text, blankStrings = false) {
  let s = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\\\n/g, '');
  const out = [];
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (s.startsWith('//', i)) {
      const j = s.indexOf('\n', i);
      i = j < 0 ? n : j;
    } else if (s.startsWith('/*', i)) {
      const j = s.indexOf('*/', i + 2);
      out.push(' ');
      i = j < 0 ? n : j + 2;
    } else if (c === 'R' && s.startsWith('R"', i) && (i === 0 || !isWordChar(s[i - 1]))) {
      const m = /^R"([^()\\ \n]{0,16})\(/.exec(s.slice(i));
      if (m) {
        const delim = `)${m[1]}"`;
        const end = s.indexOf(delim, i + m[0].length);
        const j = end < 0 ? n : end + delim.length;
        const nlCount = (s.slice(i, j).match(/\n/g) || []).length;
        out.push('""' + '\n'.repeat(nlCount));
        i = j;
      } else {
        out.push(c);
        i++;
      }
    } else if (c === '"' || (c === "'" && !(i > 0 && /[A-Za-z0-9]/.test(s[i - 1])))) {
      let j = i + 1;
      while (j < n && s[j] !== c && s[j] !== '\n') {
        j += s[j] === '\\' ? 2 : 1;
      }
      if (j < n && s[j] === c) j++;
      out.push(blankStrings ? c + c : s.slice(i, j));
      i = j;
    } else {
      out.push(c);
      i++;
    }
  }
  return out.join('');
}

export function checkCppSource(sourceText) {
  const probs = [];
  if (typeof sourceText !== 'string' || !sourceText.trim()) {
    probs.push('源码为空');
    return probs;
  }
  if (Buffer.byteLength(sourceText, 'utf8') > MAX_CPP_BYTES) {
    probs.push(`源码超过大小限制 (${MAX_CPP_BYTES / 1024} KB)`);
    return probs;
  }

  const code = stripComments(sourceText, false);
  const lines = code.split('\n');
  for (let idx = 0; idx < lines.length; idx++) {
    const no = idx + 1;
    let s = lines[idx].trim();
    if (s.startsWith('%:')) s = '#' + s.slice(2);
    const m = /^#\s*(include_next|include|import)\b\s*(.*)$/.exec(s);
    if (!m) continue;
    const directive = m[1];
    const arg = m[2].trim();
    if (directive !== 'include') {
      probs.push(`第 ${no} 行：不能使用 #${directive}`);
      continue;
    }
    const q = /^"([^"]*)"/.exec(arg);
    const a = /^<([^>]*)>/.exec(arg);
    if (q) {
      if (q[1].trim() !== 'hexarena.hpp') {
        probs.push(`第 ${no} 行：只能 #include "hexarena.hpp"，不能包含本地文件 ("${q[1]}")`);
      }
    } else if (a) {
      const h = a[1].trim().replace(/\\/g, '/');
      const low = h.toLowerCase();
      const base = low.split('/').pop();
      if (h.includes(':') || low.startsWith('/') || low.includes('..')) {
        probs.push(`第 ${no} 行：不能使用绝对路径或上级目录包含 (<${h}>)`);
      } else if (
        BLOCKED_HEADERS.has(low) ||
        BLOCKED_PREFIX_DIRS.some((p) => low.startsWith(p)) ||
        (!low.includes('/') && (base.startsWith('win') || base.startsWith('nt') || base.endsWith('api.h')))
      ) {
        probs.push(`第 ${no} 行：禁止包含系统 / 进程 / 文件IO头文件 <${h}>`);
      }
    } else {
      probs.push(`第 ${no} 行：#include 只能写成 <标准库头文件> 或 "hexarena.hpp"`);
    }
  }

  const flat = stripComments(sourceText, true).replace(/\s+/g, ' ');
  if (/(?<![A-Za-z0-9_])(asm|__asm|__asm__)(?![A-Za-z0-9_])/.test(flat)) {
    probs.push('禁止使用内联汇编 (asm)');
  }
  if (/(?<![A-Za-z0-9_])dllimport(?![A-Za-z0-9_])/.test(flat)) {
    probs.push('禁止使用 dllimport');
  }
  if (/(?<![A-Za-z0-9_])(system|popen|_popen|execve|execl|fork|vfork|freopen|fopen)(?![A-Za-z0-9_])/.test(flat)) {
    probs.push('禁止调用进程执行或文件打开函数 (system/popen/exec/fork/fopen/freopen)');
  }
  return probs;
}
