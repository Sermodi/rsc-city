// Copilot CLI keeps one append-only event log and a small, flat metadata file per session.
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gist } from './gist.mjs';

export const COPILOT_DIR = path.resolve(process.env.RSC_CITY_COPILOT_DIR ||
  path.join(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'), 'session-state'));
const PREFIX = 'copilot-';
const sessionName = (s) => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(s);
const stat = (file) => fs.lstat(file).catch(() => null);
const string = (s) => typeof s === 'string' ? s : '';
const short = (s, max) => string(s).trim().slice(0, max);

export async function copilotFile(id) {
  if (typeof id !== 'string' || !id.startsWith(PREFIX) || !sessionName(id.slice(PREFIX.length))) return null;
  const dir = path.join(COPILOT_DIR, id.slice(PREFIX.length)), file = path.join(dir, 'events.jsonl');
  if (!(await stat(COPILOT_DIR))?.isDirectory() || !(await stat(dir))?.isDirectory()) return null;
  return (await stat(file))?.isFile() ? file : null;
}

function toolName(data) { return short(data?.toolName, 100) || 'tool'; }
function toolActivity(data) { return 'Using ' + toolName(data); }

// Only explicitly selected fields from known event types enter history. In particular, an
// assistant message can also contain private reasoning or a complete raw model response.
export function readCopilot(e, meta) {
  const data = e?.data || {}, ts = e?.timestamp;
  if (e?.type === 'session.start') {
    if (string(data.context?.cwd)) meta.cwd = data.context.cwd;
    if (string(data.selectedModel)) meta.model = data.selectedModel;
  }
  if (e?.type === 'user.message' || e?.type === 'assistant.message') {
    const assistant = e.type === 'assistant.message', text = string(data.content).trim();
    if (assistant && string(data.model)) meta.model = data.model;
    return text ? [{ role: assistant ? 'assistant' : 'user', text, ts }] : [];
  }
  if (!string(data.toolCallId)) return [];
  if (e.type === 'tool.execution_start') return [{ role: 'tool', text: toolActivity(data), ts, id: data.toolCallId }];
  if (e.type === 'tool.execution_complete') return [{ back: data.toolCallId, error: data.success === false }];
  return [];
}

function part(text) {
  const max = 100_000;
  return text.length > max ? { text: text.slice(0, max), cut: text.length - max } : { text };
}
export function copilotDetail(e, want, out) {
  const data = e?.data;
  if (!want || data?.toolCallId !== want) return null;
  if (!out && e.type === 'tool.execution_start') {
    const args = data.arguments || {}, command = string(args.command);
    const text = command || string(args.path) || string(args.pattern);
    const asked = text ? [{ kind: command ? 'command' : 'text', ...part(text) }] : [];
    return { asked, files: [], output: [], done: false };
  }
  if (out && e.type === 'tool.execution_complete') {
    const text = string(data.result?.content) || string(data.error?.message);
    return { ...out, output: text ? [part(text)] : [], error: data.success === false, done: true };
  }
  return null;
}

function stateOf(events) {
  let rawStatus = 'idle', activity = 'Waiting for instructions', pending = false, said = '', prompt = '', model = '';
  for (const e of events) {
    const data = e?.data || {};
    switch (e?.type) {
      case 'user.message':
        prompt = short(data.content, 120); rawStatus = 'working'; activity = 'Reading your message'; break;
      case 'assistant.turn_start':
        rawStatus = 'working'; activity = 'Thinking…'; break;
      case 'assistant.message':
        model = short(data.model, 120) || model;
        if (data.toolRequests?.length || !short(data.content, 1)) { rawStatus = 'working'; activity = 'Thinking…'; }
        else { rawStatus = 'done'; activity = 'Finished'; said = gist(data.content); }
        break;
      case 'tool.execution_start':
        rawStatus = 'working'; activity = toolActivity(data); break;
      case 'permission.requested':
        rawStatus = 'help'; activity = 'Needs your permission'; break;
      case 'permission.completed':
      case 'tool.execution_complete':
        rawStatus = 'working'; activity = 'Checking the result'; break;
      case 'assistant.turn_end':
      case 'session.shutdown':
        rawStatus = 'done'; activity = 'Finished'; break;
      default: continue;
    }
    pending = e.type === 'tool.execution_start';
    if (rawStatus !== 'done') said = '';
  }
  return { rawStatus, activity, pending, said, prompt, model };
}

function scalar(value) {
  if (value.startsWith('"')) {
    const quoted = /^("(?:[^"\\]|\\.)*")(?:\s+#.*)?$/.exec(value);
    try { return quoted ? string(JSON.parse(quoted[1])) : ''; } catch { return ''; }
  }
  if (value.startsWith("'")) {
    const quoted = /^'((?:[^']|'')*)'(?:\s+#.*)?$/.exec(value);
    return quoted ? quoted[1].replaceAll("''", "'") : '';
  }
  return value.replace(/\s+#.*$/, '').trim();
}
async function workspace(file, st) {
  if (!st?.isFile() || st.size > 64 * 1024) return {};
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const buf = Buffer.alloc(st.size);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const meta = {};
    for (const line of buf.toString('utf8', 0, bytesRead).split(/\r?\n/)) {
      const m = /^(cwd|name|branch|created_at):\s*(.*)$/.exec(line);
      if (m) meta[m[1]] = scalar(m[2].trim());
    }
    return meta;
  } finally { await handle.close(); }
}

const CACHE = Symbol('copilot'); // bounded separately from the other providers in the shared file cache
const stamp = (st) => st && [st.dev, st.ino, st.mtimeMs, st.ctimeMs, st.size].join('-');
export async function scanCopilot(now, fileCache, { readHead, readTail, rules }) {
  const sessions = [], projectsActivity = [];
  if (!(await stat(COPILOT_DIR))?.isDirectory()) return { sessions, projectsActivity };
  const dirs = await fs.readdir(COPILOT_DIR, { withFileTypes: true }).catch(() => []);
  const cache = fileCache.get(CACHE) || new Map();
  fileCache.set(CACHE, cache);
  for (const entry of dirs) {
    if (!entry.isDirectory() || !sessionName(entry.name)) continue;
    const dir = path.join(COPILOT_DIR, entry.name), file = path.join(dir, 'events.jsonl');
    try {
      const st = await stat(file);
      if (!st?.isFile() || !st.size || now - st.mtimeMs > rules.importanceWindowMs) continue;
      const yaml = path.join(dir, 'workspace.yaml'), ys = await stat(yaml);
      const key = stamp(st) + ':' + stamp(ys);
      let cached = cache.get(file);
      if (cached?.key !== key) {
        const head = await readHead(file);
        const start = head.find((e) => e?.type === 'session.start');
        const info = await workspace(yaml, ys).catch(() => ({}));
        const prompt = head.find((e) => e?.type === 'user.message' && short(e.data?.content, 1));
        cached = { key, cwd: string(start?.data?.context?.cwd) || info.cwd || '',
          branch: string(start?.data?.context?.branch) || info.branch || '',
          title: short(info.name || prompt?.data.content, 80), model: short(start?.data?.selectedModel, 120),
          startedAt: Date.parse(start?.timestamp || info.created_at) || st.birthtimeMs };
        if (cache.size >= 512 && !cache.has(file)) cache.delete(cache.keys().next().value);
        cache.set(file, cached);
      }
      if (!cached.cwd) continue;
      projectsActivity.push({ cwd: cached.cwd, readOnly: true, bytes: st.size, firstTs: cached.startedAt, lastTs: st.mtimeMs });
      if (now - st.mtimeMs > rules.showWindowMs) continue;
      cached.state ||= stateOf(await readTail(file));
      const { rawStatus, activity, pending, said, prompt, model } = cached.state;
      sessions.push({ id: PREFIX + entry.name, provider: 'copilot', readOnly: true, cwd: cached.cwd, file,
        title: cached.title || prompt, prompt: prompt || cached.title, branch: cached.branch, model: model || cached.model,
        rawStatus, activity, pending, said, startedAt: cached.startedAt, lastActivity: st.mtimeMs, subagents: [] });
    } catch { /* A session can disappear or be temporarily unreadable while the CLI is running. */ }
  }
  return { sessions, projectsActivity };
}
