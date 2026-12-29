// Which Claude account each session is from. Every copy of Claude Desktop (one per --user-data-dir) writes its sessions in the same
// ~/.claude/projects as the terminal, and the sessions do not say whose they are. The index each copy keeps does:
//   <its folder>/claude-code-sessions/<account>/<organization>/local_*.json
// Read-only. Only the ids of the sessions are taken from there, and the identifiers of the accounts never leave this file.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const INDEX = 'claude-code-sessions';
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const list = async (dir) => { try { return await fsp.readdir(dir); } catch { return []; } };

// the copies of Claude Desktop: [{ dir, name }]. The usual one has no name; "Claude-Work" is "Work"
export function desktopApps(env = process.env, system = process.platform, home = os.homedir()) {
  let dirs;
  if (env.RSC_CITY_DESKTOP_DIRS != null) dirs = env.RSC_CITY_DESKTOP_DIRS.split(path.delimiter).filter(Boolean);
  else {
    const base = system === 'darwin' ? path.join(home, 'Library', 'Application Support') : system === 'win32' ? env.APPDATA : env.XDG_CONFIG_HOME || path.join(home, '.config');
    let names = [];
    try { names = fs.readdirSync(base); } catch { /* there is no app */ }
    dirs = names.filter((n) => /^claude(?![a-z])/i.test(n)).sort().map((n) => path.join(base, n)).filter((d) => isDir(path.join(d, INDEX)));
  }
  const taken = new Set();
  return dirs.map((dir) => {
    const own = path.basename(dir).replace(/^claude(?![a-z])[\s._-]*/i, '');
    let name = own;
    for (let n = 2; taken.has(name); n++) name = `${own} ${n}`.trim(); // two folders with the same name, in different places
    taken.add(name);
    return { dir, name };
  });
}

// a file is only read again when it changes: there can be many, and this runs every two seconds
const cache = new Map(); // file → { at, value }
async function readOnce(file, pick) {
  try {
    const { mtimeMs: at } = await fsp.stat(file);
    if (cache.get(file)?.at === at) return cache.get(file).value;
    let value = null;
    try { value = pick(JSON.parse(await fsp.readFile(file, 'utf8'))); } catch { /* half-written, or not what we expect */ }
    cache.set(file, { at, value });
    return value;
  } catch { cache.delete(file); return null; }
}
// the session it has now and the ones it had before you cleared its context
const idsOf = (x) => [x.cliSessionId, ...(Array.isArray(x.priorCliSessionIds) ? x.priorCliSessionIds : [])].filter((id) => id && typeof id === 'string');

const configFile = () => path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json');

// → { list: [{ key, name, terminal }], of(session, fromApp) → { key, name, terminal } or null }
// name is empty for the usual app and for the terminal: the page says those in your language.
// terminal: what the city sends to it goes out with the same account. With a single account, there is nothing to tell apart: the list is empty.
export async function claudeAccounts() {
  const sessions = new Map(), used = new Map(), owners = new Map(); // session → { app, account } · key → app · account → its app
  const apps = desktopApps().map((a) => ({ ...a, key: a.name ? `app:${a.name}` : 'main' })).sort((a, b) => (a.name && 1) - (b.name && 1) || a.name.localeCompare(b.name));
  for (const app of apps) {
    const root = path.join(app.dir, INDEX);
    for (const account of await list(root)) for (const org of await list(path.join(root, account))) {
      const dir = path.join(root, account, org);
      for (const f of await list(dir)) {
        if (!/^local_.*\.json$/.test(f)) continue;
        for (const id of (await readOnce(path.join(dir, f), idsOf)) || []) {
          sessions.set(id, { app, account });
          used.set(app.key, app);
          if (!owners.has(account)) owners.set(account, app);
        }
      }
    }
  }
  const mine = await readOnce(configFile(), (x) => x.oauthAccount?.accountUuid || null); // the one of the terminal
  if (new Set([...owners.keys(), ...(mine ? [mine] : [])]).size < 2) return { list: [], of: () => null };
  const shell = mine ? (owners.get(mine) || { key: 'terminal', name: '' }) : null;
  if (shell) used.set(shell.key, shell);
  return {
    list: [...used.values()].map(({ key, name }) => ({ key, name, terminal: key === shell?.key })),
    of(id, fromApp = false) {
      const s = sessions.get(id);
      if (s) return { key: s.app.key, name: s.app.name, terminal: !mine || s.account === mine };
      return shell && !fromApp ? { key: shell.key, name: shell.name, terminal: true } : null; // the app forgot it: nobody knows whose it was
    },
  };
}
