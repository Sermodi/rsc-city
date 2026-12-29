import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rsc-city-copilot-'));
process.env.RSC_CITY_COPILOT_DIR = path.join(tmp, 'session-state');
const { COPILOT_DIR, copilotFile, scanCopilot, readCopilot, copilotDetail } = await import('../server/copilot.mjs');
after(() => fs.rm(tmp, { recursive: true, force: true }));
const now = Date.now(), ts = new Date(now).toISOString();
const event = (type, data = {}) => ({ type, data, timestamp: ts });
async function save(id, events, yaml = '') {
  const dir = path.join(process.env.RSC_CITY_COPILOT_DIR, id);
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'events.jsonl');
  await fs.writeFile(file, events.map((e) => JSON.stringify(e) + '\n').join(''));
  if (yaml) await fs.writeFile(path.join(dir, 'workspace.yaml'), yaml);
  return file;
}
const rules = { showWindowMs: 60_000, importanceWindowMs: 600_000 };
const read = async (file) => (await fs.readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
const scan = (cache = new Map(), helpers = {}) => scanCopilot(now, cache, { rules, readHead: read, readTail: read, ...helpers });
const cwd = 'C:\\Users\\demo\\code';
const first = event('session.start', { selectedModel: 'sample', context: { cwd, branch: 'work' } });
const user = event('user.message', { content: 'Review this change', transformedContent: 'private context' });
const answer = event('assistant.message', { content: 'Ready to review', reasoningText: 'private thought', model: 'sample' });
const call = event('tool.execution_start', { toolCallId: 'run-1', toolName: 'bash', arguments: { command: 'npm test' } });
const complete = event('tool.execution_complete', { toolCallId: 'run-1', success: true, result: { content: '5 passed' } });

test('discovers a read-only Copilot session and follows its latest actionable event', async () => {
  const file = await save('work', [first, user, call, event('permission.requested'), event('hook.end')], 'cwd: /different\n');
  const cache = new Map();
  const { sessions, projectsActivity } = await scan(cache);
  const s = sessions.find((a) => a.id === 'copilot-work');
  assert.ok(s, 'the Copilot session appears');
  assert.deepEqual([s.provider, s.readOnly, s.cwd, s.title, s.model, s.branch, s.startedAt], ['copilot', true, cwd, 'Review this change', 'sample', 'work', now]);
  assert.deepEqual([s.rawStatus, s.activity], ['help', 'Needs your permission']);
  assert.deepEqual(projectsActivity.find((p) => p.cwd === cwd), { cwd, readOnly: true, bytes: (await fs.stat(file)).size, firstTs: now, lastTs: s.lastActivity });
  assert.equal(await copilotFile(s.id), file);
  assert.equal(COPILOT_DIR, path.dirname(path.dirname(file)));
  for (const [next, expected] of [[event('permission.completed'), 'working'], [complete, 'working'], [answer, 'done'], [event('assistant.turn_end'), 'done'], [event('session.shutdown'), 'done']]) {
    await fs.appendFile(file, JSON.stringify(next) + '\n');
    assert.equal((await scan(cache)).sessions.find((a) => a.id === s.id).rawStatus, expected);
  }
});

test('only public messages and tool executions enter history and detail', () => {
  const meta = {};
  const rows = [first, user, event('model.messages_snapshot', { content: 'private trace' }), event('system.message', { content: 'private system' }), answer, call, complete];
  const items = rows.flatMap((e) => readCopilot(e, meta));
  assert.deepEqual(items, [
    { role: 'user', text: 'Review this change', ts }, { role: 'assistant', text: 'Ready to review', ts },
    { role: 'tool', text: 'Using bash', ts, id: 'run-1' }, { back: 'run-1', error: false },
  ]);
  assert.deepEqual(meta, { cwd, model: 'sample' });
  const opening = copilotDetail(call, 'run-1', null);
  assert.deepEqual(opening.asked, [{ kind: 'command', text: 'npm test' }]);
  assert.deepEqual(copilotDetail(complete, 'run-1', opening).output, [{ text: '5 passed' }]);
  assert.equal(copilotDetail(answer, 'run-1', null), null);
  assert.equal(copilotDetail(complete, 'unrelated', opening), null);
});

test('reads flat workspace metadata as a fallback, updates it and skips an unreadable neighbour', async () => {
  const file = await save('fallback', [user], "cwd: '/demo/it''s here' # folder\nbranch: main\nname: Fix access\ncreated_at: 2020-01-01T00:00:00Z\n");
  const bad = await save('unreadable', [first, user]);
  const cache = new Map(), reads = [];
  const limitedRead = (name) => async (f) => {
    if (f === bad) throw new Error('unreadable');
    if (f === file) reads.push(name);
    return read(f);
  };
  const helpers = { readHead: limitedRead('head'), readTail: limitedRead('tail') };
  const find = async () => {
    const { sessions } = await scan(cache, helpers);
    assert.ok(!sessions.some((s) => s.id === 'copilot-unreadable'));
    return sessions.find((s) => s.id === 'copilot-fallback');
  };
  let s = await find();
  assert.deepEqual([s.cwd, s.title, s.prompt, s.branch, s.startedAt], ["/demo/it's here", 'Fix access', 'Review this change', 'main', Date.parse('2020-01-01')]);
  await find();
  assert.deepEqual(reads, ['head', 'tail'], 'unchanged event log is not read again');
  await fs.writeFile(path.join(path.dirname(file), 'workspace.yaml'), 'cwd: "/demo/moved" # moved\n');
  s = await find();
  assert.equal(s.cwd, '/demo/moved');
});

test('respects the display and importance windows, skips empty sessions and never opens links', async () => {
  const file = await save('older', [first, answer]);
  const old = new Date(now - 120_000);
  await fs.utimes(file, old, old);
  const expired = await save('expired', [first, answer]);
  const past = new Date(now - 1_000_000);
  await fs.utimes(expired, past, past);
  await save('empty', []);
  await fs.symlink(path.dirname(file), path.join(COPILOT_DIR, 'dir-link'), 'junction');
  const linked = await save('linked', [first]);
  await fs.unlink(linked);
  await fs.symlink(file, linked);
  const indirect = await save('indirect', [user]);
  const remoteYaml = path.join(tmp, 'other.yaml');
  await fs.writeFile(remoteYaml, 'cwd: /outside\n');
  await fs.symlink(remoteYaml, path.join(path.dirname(indirect), 'workspace.yaml'));
  const heads = [], tails = [];
  const { sessions, projectsActivity } = await scan(new Map(), {
    readHead: async (f) => { heads.push(f); return read(f); },
    readTail: async (f) => { tails.push(f); return read(f); },
  });
  assert.ok(projectsActivity.some((p) => p.cwd === cwd && Math.abs(p.lastTs - old.getTime()) < 2));
  assert.ok(!projectsActivity.some((p) => p.cwd === '/outside'));
  assert.ok(!sessions.some((s) => ['older', 'empty', 'expired', 'dir-link', 'linked', 'indirect'].includes(s.id.slice(8))));
  assert.ok(!tails.includes(file));
  assert.ok(!heads.includes(expired));
  for (const id of ['copilot-linked', 'copilot-dir-link', 'copilot-../older', 'copilot-..\\older', 'older']) {
    assert.equal(await copilotFile(id), null);
  }
});
