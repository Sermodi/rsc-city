// Hermes: who its agents are, what its database says, and that the city only watches them. With a made-up database.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-city-hermes-test-'));
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const project = fs.mkdtempSync(path.join(root, '.test-project-')); // the city ignores the temporary folder
fs.mkdirSync(path.join(project, '.git'));
const hermes = path.join(tmp, 'hermes');
fs.mkdirSync(hermes, { recursive: true });
Object.assign(process.env, { RSC_CITY_CLAUDE_DIR: path.join(tmp, 'claude'), RSC_CITY_CODEX_DIR: path.join(tmp, 'codex'), RSC_CITY_ANTIGRAVITY_DIR: path.join(tmp, 'gemini'), RSC_CITY_COPILOT_DIR: path.join(tmp, 'copilot'), RSC_CITY_HERMES_DIR: hermes, RSC_CITY_HOME: path.join(tmp, 'home') });
const { DatabaseSync } = await import('node:sqlite');
const { hermesState, collect } = await import('../server/collect.mjs');
const { sessionsSince } = await import('../server/hermes.mjs');
const { history, detail, stampOf } = await import('../server/history.mjs');
const { send } = await import('../server/agents.mjs');
after(() => { for (const d of [tmp, project]) fs.rmSync(d, { recursive: true, force: true }); });

// the database, with the shape Hermes writes: its sessions and their messages
const at = (sec) => (Date.now() - sec * 1000) / 1000;
function makeDb(file, sessions, messages, wal = false) {
  const db = new DatabaseSync(file);
  if (wal) db.exec('PRAGMA journal_mode=wal'); // and closing it checkpoints the log away, as Hermes does
  db.exec(`create table sessions (id TEXT PRIMARY KEY, source TEXT, model TEXT, cwd TEXT, git_branch TEXT, title TEXT, parent_session_id TEXT,
    started_at REAL, ended_at REAL, end_reason TEXT, last_activity_at REAL, message_count INTEGER, hidden INTEGER DEFAULT 0, archived INTEGER DEFAULT 0)`);
  db.exec(`create table messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, tool_call_id TEXT, tool_calls TEXT,
    tool_name TEXT, timestamp REAL, display_kind TEXT, finish_reason TEXT, active INTEGER DEFAULT 1, compacted INTEGER DEFAULT 0)`);
  const s = db.prepare(`insert into sessions values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`);
  for (const r of sessions) s.run(r.id, r.source || 'local', r.model || 'hermes-x', r.cwd || project, r.git_branch || null, r.title || null, r.parent || null,
    at(r.started ?? 3600), r.ended ? at(r.ended) : null, r.endReason || null, at(r.last ?? 60), r.count ?? 0);
  const m = db.prepare(`insert into messages (session_id, role, content, tool_call_id, tool_calls, tool_name, timestamp, display_kind, finish_reason, active) values (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`);
  for (const r of messages) m.run(r.session, r.role, r.content ?? null, r.back || null, r.calls ? JSON.stringify(r.calls) : null, r.tool || null, at(r.at), r.kind || null, r.finish || null);
  db.close();
}
const call = (id, name, args) => ({ id, call_id: id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
makeDb(path.join(hermes, 'state.db'), [
  { id: 'work-1', cwd: project, git_branch: 'feat/x', title: 'Fix the login', started: 600, last: 30 },
  { id: 'ask-1', cwd: project, title: 'Asks', started: 600, last: 40 },
  { id: 'done-1', cwd: project, title: 'Done one', started: 7200, last: 3600 },
  { id: 'dead-1', cwd: project, title: 'Killed', started: 600, last: 50, ended: 50, endReason: 'ws_orphan_reap' },
  { id: 'old-1', cwd: project, title: 'Old', started: 400000, last: 300000 },
  { id: 'par-1', cwd: project, title: 'The parent', started: 600, last: 20 },
  { id: 'sub-1', source: 'subagent', parent: 'par-1', cwd: project, started: 300, last: 15 },
], [
  { session: 'work-1', role: 'user', content: 'fix the login', at: 590 },
  { session: 'work-1', role: 'assistant', content: '', at: 580, calls: [call('c1', 'terminal', { command: 'npm test' })] },
  { session: 'work-1', role: 'tool', tool: 'terminal', back: 'c1', content: '3 pass', at: 570 },
  { session: 'work-1', role: 'assistant', content: '', at: 40, calls: [call('c2', 'read_file', { path: path.join(project, 'a.js') })] },
  { session: 'ask-1', role: 'user', content: 'which one?', at: 500 },
  { session: 'ask-1', role: 'assistant', content: '', at: 40, calls: [call('c3', 'clarify', { questions: [{ question: 'Red or blue?', choices: ['Red', 'Blue'] }] })] },
  { session: 'done-1', role: 'user', content: 'hello', at: 7100 },
  { session: 'done-1', role: 'assistant', content: 'All done.', at: 3600 },
  { session: 'dead-1', role: 'user', content: 'go', at: 590 },
  { session: 'dead-1', role: 'assistant', content: '', at: 50, calls: [call('c4', 'terminal', { command: 'git status' })] },
  { session: 'old-1', role: 'user', content: 'old stuff', at: 300000 },
  { session: 'old-1', role: 'assistant', content: 'long ago', at: 299990 },
  { session: 'par-1', role: 'user', content: 'go', at: 590 },
  { session: 'par-1', role: 'assistant', content: '', at: 20, calls: [call('c5', 'delegate_task', { tasks: [{ goal: 'check the tests' }] })] },
  { session: 'sub-1', role: 'user', content: 'work', at: 300 },
  { session: 'sub-1', role: 'assistant', content: '', at: 15, calls: [call('c6', 'terminal', { command: 'npm test' })] },
]);
fs.mkdirSync(path.join(hermes, 'profiles', 'work'), { recursive: true });
makeDb(path.join(hermes, 'profiles', 'work', 'state.db'), [{ id: 'prof-1', cwd: project, title: 'From a profile', started: 600, last: 100 }],
  [{ session: 'prof-1', role: 'assistant', content: 'Profile done.', at: 100 }]);
fs.mkdirSync(path.join(hermes, 'profiles', 'wal'), { recursive: true });
makeDb(path.join(hermes, 'profiles', 'wal', 'state.db'), [{ id: 'wal-1', cwd: project, title: 'Closed clean in WAL', started: 600, last: 25 }],
  [{ session: 'wal-1', role: 'assistant', content: 'All done.', at: 25 }], true);

const state = (...rows) => { const { status, activity } = hermesState(rows, {}); return `${status} · ${activity}`; };
const hc = (id, name, args) => ({ id, name, args }); // a call as the reader hands it over

test('what each one is doing', async () => {
  const { projects } = await collect();
  const by = Object.fromEntries(projects.flatMap((p) => p.agents).map((a) => [a.id, a]));
  assert.equal(by['work-1'].provider, 'hermes');
  assert.equal(by['work-1'].status, 'working', 'its last word is a tool call still open');
  assert.equal(by['work-1'].activity, 'Reading a.js');
  assert.equal(by['work-1'].pending, true);
  assert.equal(by['work-1'].branch, 'feat/x');
  assert.equal(by['work-1'].model, 'hermes-x');
  assert.equal(by['work-1'].title, 'Fix the login');
  assert.equal(by['ask-1'].status, 'help');
  assert.equal(by['ask-1'].activity, 'Is asking you a question');
  assert.equal(by['ask-1'].said, 'Red or blue?');
  assert.equal(by['done-1'].status, 'done');
  assert.match(by['done-1'].activity, /^Finished: All done\./);
  assert.equal(by['dead-1'].status, 'idle', 'it ended while working: it is not working');
  assert.equal(by['dead-1'].activity, 'Interrupted');
  assert.ok(by['prof-1'], 'a profile of its own is read too');
  assert.equal(by['old-1'], undefined, 'not of the last three days');
  assert.equal(by['sub-1'], undefined, 'a subagent is a screen of its parent');
  assert.equal(by['par-1'].subagents[0].id, 'sub-1');
});

test('hermesState, row by row', () => {
  assert.equal(state(), 'idle · Waiting for instructions');
  assert.equal(state({ role: 'user', content: 'hi' }), 'working · Reading your message');
  const run = { role: 'assistant', content: '', tool_calls: [hc('x', 'terminal', { command: 'npm test' })] };
  assert.equal(state({ role: 'user', content: 'hi' }, run), 'working · Terminal: npm test');
  assert.equal(state({ role: 'user', content: 'hi' }, run, { role: 'tool', tool: 'terminal', back: 'x', content: 'ok' }), 'working · Checking the result');
  const ask = { role: 'assistant', content: '', tool_calls: [hc('y', 'clarify', { questions: [{ question: 'Red or blue?' }] })] };
  assert.equal(state({ role: 'user', content: 'hi' }, ask), 'help · Is asking you a question');
  const say = (text, more = {}) => ({ role: 'assistant', content: text, ...more });
  assert.equal(state({ role: 'user', content: 'hi' }, say('All done.')), 'done · Finished: All done.');
  assert.equal(state({ role: 'user', content: 'hi' }, say('Shall I use Stripe?')), 'help · Asked you a question: Shall I use Stripe?');
  assert.equal(state({ role: 'user', content: 'hi' }, say(''), { role: 'user', content: 'again', display_kind: 'failed_turn' }), 'help · Stopped halfway');
  assert.equal(hermesState([{ role: 'user', content: '[CONTEXT COMPACTION — REFERENCE ONLY] the summary', }, { role: 'user', content: 'the real one' }], {}).prompt, 'the real one', 'a handoff is not what you asked');
});

test('the conversation, by pages, and a step opened', async () => {
  const whole = await history('hermes', 'work-1');
  assert.equal(whole.meta.model, 'hermes-x');
  assert.equal(whole.more, false);
  assert.deepEqual(whole.messages.map((m) => m.role), ['user', 'tool'], 'the steps without words between them go together');
  assert.equal(whole.messages[0].text, 'fix the login');
  assert.deepEqual(whole.messages[1].steps.map((s) => [s.text, s.state]), [['Terminal: npm test', 'ok'], ['Reading a.js', undefined]]);
  let page = await history('hermes', 'work-1', { limit: 1 }), all = [...page.messages];
  while (page.more) { page = await history('hermes', 'work-1', { limit: 1, before: page.from }); all = [...page.messages, ...all]; }
  assert.deepEqual(all.map((m) => m.role), ['user', 'tool'], 'the pages join without losing a step');
  assert.equal(all[1].steps.length, 2);
  assert.equal(all[1].steps[1].state, undefined, 'its answer has not arrived');
  const [open, shut] = [await detail('hermes', 'work-1', { step: 'c2' }), await detail('hermes', 'work-1', { step: 'c1' })];
  assert.equal(open.done, false);
  assert.deepEqual(shut.asked, [{ kind: 'command', text: 'npm test' }]);
  assert.deepEqual(shut.output, [{ text: '3 pass' }]);
  assert.equal(shut.done, true);
  assert.ok(await stampOf('hermes', 'work-1'));
});

test('the WAL database that closed clean is read in place, never copied', async () => {
  const walFile = path.join(hermes, 'profiles', 'wal', 'state.db');
  assert.equal(fs.existsSync(walFile + '-wal'), false, 'it closed clean: its log was checkpointed away');
  const real = process.env.TMPDIR;
  process.env.TMPDIR = path.join(tmp, 'no-such-folder'); // any copy to the temporary folder becomes impossible
  try {
    const rows = await sessionsSince(Date.now() - 3 * 86400e3);
    assert.ok(rows.some((r) => r.id === 'wal-1'), 'its session is read from the file itself: a gigabyte-sized database is never copied to be watched');
  } finally { if (real === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = real; }
});

test('watch only: writing to one of them says so', () => {
  const evs = [];
  send({ provider: 'hermes', id: 'work-1', cwd: project, text: 'hello' }, (e) => evs.push(e), () => {});
  assert.deepEqual(evs.map((e) => e.type), ['error', 'end']);
  assert.equal(evs[0].text, 'Hermes agents can only be watched for now');
  assert.equal(evs[1].code, 1);
});

test('watch only: the city never offers work to a watched agent', async () => {
  const { watchOnly, PROVIDERS } = await import('../src/providers.js');
  assert.equal(watchOnly('hermes'), true);
  assert.equal(watchOnly('claude'), false);
  assert.equal(watchOnly(undefined), false, 'no provider means Claude Code, the one that can be worked');
  assert.deepEqual(Object.entries(PROVIDERS).filter(([, x]) => x.watchOnly).map(([k]) => k).sort(), ['copilot', 'hermes'], 'neither provider accepts assignments');
});