// Keep discovery and history on the same file. A second account or a Windows
// install is observable, but the local CLI cannot safely resume its sessions.
import os from 'node:os';
import path from 'node:path';

const home = os.homedir();
function folders(value, fallback) {
  const list = (value || '').split(path.delimiter).map((s) => s.trim()).filter(Boolean);
  return [...new Set((list.length ? list : [fallback]).map((s) => path.resolve(s.replace(/^~(?=[/\\])/, home))))];
}
export const claudeDirs = folders(process.env.RSC_CITY_CLAUDE_DIR, path.join(home, '.claude', 'projects'));
export const codexDirs = folders(process.env.RSC_CITY_CODEX_DIR, path.join(home, '.codex', 'sessions'));
export const homeName = process.env.RSC_CITY_HOME_PROJECT?.trim().slice(0, 64) || '';

export function localCwd(value, platform = process.platform) {
  if (typeof value !== 'string' || !value || value.includes('\0')) return '';
  const win = /^(?:\\\\\?\\)?([a-z]):[\\/]/i.exec(value);
  if (win && platform !== 'win32') {
    if (platform !== 'linux') return '';
    const relative = path.win32.normalize(value.slice(win[0].length - 3)).slice(3);
    return relative ? path.posix.resolve('/mnt', win[1].toLowerCase(), relative.replaceAll('\\', '/')) : '';
  }
  if (!path.isAbsolute(value)) return '';
  const cwd = path.resolve(value);
  return cwd === path.dirname(cwd) ? '' : cwd;
}

const selected = new Map();
export function selectLogs(provider, files) { selected.set(provider, files); }
export const selectedLog = (provider, id) => selected.get(provider)?.get(id);
