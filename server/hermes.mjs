// Hermes: where its agents keep their conversations — its database, read-only. The city writes nothing there:
// it only reads the sessions and their messages to show them in the city, like the logs of the other programs.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HOME = os.homedir();
const OTHER = process.env.RSC_CITY_HERMES_DIR; // for the tests: nothing of yours is read
export const HERMES_DIR = OTHER || path.join(HOME, '.hermes');

// its database: the one of the default profile, and the one of each profile that has one
export function databases() {
  const out = [path.join(HERMES_DIR, 'state.db')];
  const profiles = path.join(HERMES_DIR, 'profiles');
  for (const e of fs.existsSync(profiles) ? fs.readdirSync(profiles, { withFileTypes: true }) : []) if (e.isDirectory()) out.push(path.join(profiles, e.name, 'state.db'));
  return out.filter((f) => fs.existsSync(f));
}

const SESSIONS = 'id, source, model, cwd, git_branch, title, parent_session_id, started_at, ended_at, end_reason, last_activity_at, message_count';
const MESSAGES = 'id, session_id, role, content, tool_call_id, tool_calls, tool_name, timestamp, display_kind, finish_reason';

// ---------- reading it, without leaving anything next to it ----------
let Sqlite; // Node has it from 22.13 on; undefined: not looked at yet
async function sqlite() {
  if (Sqlite !== undefined) return Sqlite;
  const warn = process.emitWarning;
  process.emitWarning = (w, ...a) => { if (!/SQLite/i.test(String(w?.message || w))) warn.call(process, w, ...a); }; // "it is experimental": not for you
  try { const m = await import('node:sqlite'); Sqlite = m.DatabaseSync || m.Database || null; } catch { Sqlite = null; } // Node 18: the CLI below, or nothing
  setImmediate(() => { process.emitWarning = warn; });
  return Sqlite;
}
const stat = (f) => { try { return fs.statSync(f); } catch { return null; } };
// Opening it read-only is clean when it is not in WAL mode, or when its log is already there: otherwise SQLite would
// create the two files of its own next to your database
async function quiet(file) {
  const fh = await fsp.open(file, 'r'), b = Buffer.alloc(20);
  try { await fh.read(b, 0, 20, 0); } finally { await fh.close(); }
  return b[18] !== 2 || (!!stat(file + '-wal') && !!stat(file + '-shm'));
}
const lit = (a) => (typeof a === 'number' ? String(a) : `'${String(a).replace(/'/g, "''")}'`);
const immutableUri = (file) => `${pathToFileURL(file).href}?immutable=1`; // SQLite reads it as it is: nothing is created next to it, nothing is copied
async function query(file, sql, args, opts = {}) { // immutable: closed and read as it is; writable: a copy of ours, which can be written
  const Db = await sqlite();
  const target = opts.immutable ? immutableUri(file) : file;
  if (Db) { const db = new Db(target, opts.writable ? {} : { readOnly: true }); try { return db.prepare(sql).all(...args); } finally { db.close(); } }
  let i = 0; const text = sql.replace(/\?/g, () => lit(args[i++]));
  const out = await new Promise((ok, ko) => { execFile('sqlite3', [...(opts.writable ? [] : ['-readonly']), '-json', target, text], { timeout: 4000, maxBuffer: 32e6 }, (e, o) => (e ? ko(e) : ok(o))); });
  return out.trim() ? JSON.parse(out) : [];
}
// reading never leaves anything next to the database, and never copies it whole: a clean WAL close is read
// immutable, and only a log that was not checkpointed away justifies the copy in the temporary folder
async function read(file, sql, args) {
  if (await quiet(file)) try { return await query(file, sql, args); } catch { /* the copy below, then */ }
  if (!stat(file + '-wal')) { try { return await query(file, sql, args, { immutable: true }); } catch { return []; } } // closed clean: fail fast, never gigabytes
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'rsc-city-hermes-')).catch(() => null);
  if (!tmp) return [];
  try {
    const copy = path.join(tmp, 's.db');
    await fsp.copyFile(file, copy);
    const wal = stat(file + '-wal'); if (wal) await fsp.copyFile(file + '-wal', copy + '-wal');
    return await query(copy, sql, args, { writable: true });
  } catch { return []; } finally { await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
}

// ---------- the sessions and their messages ----------
export async function sessionsSince(ms) {
  const out = [];
  for (const file of databases())
    for (const r of await read(file, `select ${SESSIONS} from sessions where last_activity_at >= ? and coalesce(hidden, 0) = 0 and coalesce(archived, 0) = 0 order by last_activity_at desc`, [ms / 1000])) out.push({ ...r, file });
  return out;
}
export async function sessionOf(id) {
  for (const file of databases()) {
    const [r] = await read(file, `select ${SESSIONS} from sessions where id = ?`, [id]);
    if (r) return r;
  }
  return null;
}
const callOf = (c) => {
  let args = {};
  try { args = JSON.parse(c.function?.arguments || c.arguments || '{}'); } catch { /* loose, with something in between */ }
  return { id: String(c.call_id || c.id || ''), name: String(c.function?.name || c.name || ''), args: args && typeof args === 'object' ? args : {} };
};
const rowOf = (r) => {
  let calls = [];
  try { calls = JSON.parse(r.tool_calls || '[]'); } catch { /* loose */ }
  return { ...r, at: Math.round(r.timestamp * 1000), tool_calls: (Array.isArray(calls) ? calls : []).map(callOf) };
};
const homes = new Map(); // session → the database that has it
async function homeOf(id) {
  if (homes.has(id)) return homes.get(id);
  let found = '';
  for (const f of databases()) if ((await read(f, 'select id from sessions where id = ?', [id])).length) { found = f; break; }
  homes.set(id, found);
  return found;
}
export const fileOf = homeOf;
export async function messagesOf(id, { limit = 120, before } = {}) {
  const file = await homeOf(id);
  if (!file) return [];
  const rows = await read(file, `select ${MESSAGES} from messages where session_id = ? and active = 1 ${before ? 'and timestamp * 1000 < ?' : ''} order by timestamp desc, id desc limit ?`,
    before ? [id, before, limit] : [id, limit]);
  return rows.reverse().map(rowOf); // oldest first, as the logs read
}

// ---------- what a tool call asks for, with the names Claude Code gives them ----------
export function asHermes(call) {
  const a = call.args || {};
  switch (call.name) {
    case 'terminal': case 'shell': return ['Bash', { command: String(a.command ?? '') }];
    case 'read_file': return ['Read', { file_path: String(a.path ?? '') }];
    case 'write_file': return ['Write', { file_path: String(a.path ?? ''), content: a.content }];
    case 'patch': return ['Edit', { file_path: String(a.path ?? ''), old_string: a.old_string, new_string: a.new_string }];
    case 'search_files': return ['Grep', { pattern: String(a.pattern ?? '') }];
    case 'web_search': return ['WebSearch', { query: String(a.command ?? a.query ?? '') }];
    case 'clarify': return ['AskUserQuestion', {}];
    case 'delegate_task': { const t = Array.isArray(a.tasks) ? a.tasks[0] : null; return ['Agent', { description: String(t?.goal ?? a.goal ?? '') }]; }
    default: return [call.name, {}];
  }
}