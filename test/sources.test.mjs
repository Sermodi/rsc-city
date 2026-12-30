import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const root = fs.mkdtempSync(fileURLToPath(new URL('../.test-sources-', import.meta.url)));
const at = (...parts) => path.join(root, ...parts);
const project = at('work'), home = at('personal');
for (const d of [project, home]) fs.mkdirSync(path.join(d, '.git'), { recursive: true });
const dirs = (key) => ['first', 'missing', 'second', 'first'].map((d) => at(key, d)).join(path.delimiter);
Object.assign(process.env, {
  HOME: home, USERPROFILE: home, RSC_CITY_HOME_PROJECT: 'home', RSC_CITY_HOME: at('city'),
  RSC_CITY_CLAUDE_DIR: dirs('claude'), RSC_CITY_CODEX_DIR: dirs('codex'),
  RSC_CITY_HERMES_DIR: at('hermes'), RSC_CITY_DESKTOP_DIRS: '', CLAUDE_CONFIG_DIR: at('config'),
  RSC_CITY_COPILOT_DIR: at('copilot'), RSC_CITY_ANTIGRAVITY_DIR: at('agy'), PATH: at('empty'),
});
const { collect, knownProject } = await import('../server/collect.mjs');
const { history } = await import('../server/history.mjs');
const { handleApi, TOKEN, hangUp } = await import('../server/api.mjs');
after(() => { hangUp(); fs.rmSync(root, { recursive: true, force: true }); });

const now = new Date(), timestamp = now.toISOString();
const date = [String(now.getFullYear()), ...[now.getMonth() + 1, now.getDate()].map((x) => String(x).padStart(2, '0'))];
function log(file, ...entries) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, entries.map((e) => JSON.stringify({ timestamp, ...e }) + '\n').join(''));
}
const msg = (cwd, content) => ({ type: 'user', cwd, message: { role: 'user', content } });
for (const d of ['first', 'second']) {
  log(at('claude', d, 'project', 'same-session.jsonl'), msg(project, d));
  log(at('claude', d, 'project', d + '-claude.jsonl'), msg(project, d));
  for (const id of ['same-codex', d + '-codex']) {
    log(at('codex', d, ...date, id === 'same-codex' ? 'rollout.jsonl' : id + '.jsonl'), { type: 'session_meta', payload: { id, cwd: project, timestamp } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: d } });
  }
}
log(at('claude', 'first', 'home', 'from-home.jsonl'), msg(home, 'Start'), msg(project, 'Continue'));
log(at('claude', 'first', 'root', 'from-root.jsonl'), msg(path.parse(root).root, 'Ignore'));

test('the first source wins, history agrees, and only the primary source can run commands', async () => {
  const { projects } = await collect();
  const { selectedLog } = await import('../server/sources.mjs');
  assert.equal(selectedLog('codex', 'same-codex').file, at('codex', 'first', ...date, 'rollout.jsonl'));
  const work = projects.find((p) => p.path === project);
  assert.equal(work?.sessions, 6);
  assert.equal(work.agents.length, 6);
  for (const a of work.agents) {
    const second = a.id.startsWith('second');
    assert.equal(!!a.readOnly, second);
    assert.equal((await history(a.provider, a.id)).messages[0].text, second ? 'second' : 'first');
  }
  assert.ok(knownProject(project));
  const personal = projects.find((p) => p.name === 'home');
  assert.deepEqual(personal.agents.map((a) => a.id), ['from-home']);
  assert.equal(personal.agents[0].readOnly, true);
  assert.equal(personal.readOnly, true);
  assert.equal(personal.brain, null);
  assert.equal(personal.loc, null);
  assert.equal(knownProject(home), false);
  assert.equal(projects.length, 2);
});

test('Windows workspaces use the mounted drive on Linux and never loop at a filesystem root', async () => {
  const { localCwd } = await import('../server/sources.mjs');
  assert.equal(localCwd('C:\\Work\\site', 'linux'), '/mnt/c/Work/site');
  assert.equal(localCwd('D:/projects/site', 'linux'), '/mnt/d/projects/site');
  assert.equal(localCwd('C:\\', 'linux'), '');
  assert.equal(localCwd('C:\\..\\..', 'linux'), '');
  assert.equal(localCwd('relative'), '');
  assert.equal(localCwd('/'), '');
});

test('read-only chats can be read but never sent, deleted or given cards, even in a writable project', async (t) => {
  const server = http.createServer((req, res) => handleApi(req, res));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const call = (route, body) => fetch('http://127.0.0.1:' + server.address().port + '/api/' + route, {
    headers: { 'x-rsc-token': TOKEN }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  await (await call('state')).json();
  const id = 'second-claude', provider = 'claude';
  const chat = await (await call('agent?provider=claude&id=' + id)).json();
  assert.equal(chat.readOnly, true);
  assert.equal(chat.messages[0].text, 'second');
  for (const action of ['send', 'delete', 'stop']) {
    assert.equal((await call('agent/' + action, { project, provider, id, text: 'test' })).status, 403);
  }
  assert.equal((await call('agent/send', { project, provider: 'copilot', text: 'test' })).status, 403);
  assert.equal((await call('task', { project, provider, action: 'start', agentId: id })).status, 403);
  assert.equal((await call('agent/send', { project: home, provider, id: 'from-home', text: 'test' })).status, 403);
  assert.ok(fs.existsSync(at('claude', 'second', 'project', id + '.jsonl')));
});

test('Copilot history, completed tools and their output use the session that appears in the city', async () => {
  const session = 'cli-session', id = 'copilot-' + session;
  const entry = (type, data) => ({ type, data });
  log(at('copilot', session, 'events.jsonl'),
    entry('session.start', { sessionId: session, context: { cwd: project } }),
    entry('user.message', { content: 'Check' }),
    entry('tool.execution_start', { toolName: 'bash', toolCallId: 'call-42', arguments: { command: 'npm test' } }),
    entry('tool.execution_complete', { toolCallId: 'call-42', success: true, result: { content: 'All green' } }),
    entry('assistant.message', { content: 'Ready', reasoningText: 'private notes' }));
  const a = (await collect()).projects.flatMap((p) => p.agents).find((a) => a.id === id);
  assert.ok(a?.readOnly && a.provider === 'copilot');
  const h = await history(a.provider, a.id);
  assert.doesNotMatch(JSON.stringify(h), /private notes/);
  assert.equal(h.messages.at(-1).text, 'Ready');
  const step = h.messages.flatMap((m) => m.steps || [])[0];
  assert.equal(step.state, 'ok');
  const { detail } = await import('../server/history.mjs');
  assert.equal((await detail(a.provider, a.id, { step: step.id, at: step.at })).output[0].text, 'All green');
});

test('an older observed project does not gain write access when its agents age out', async () => {
  fs.mkdirSync(at('old', '.git'), { recursive: true });
  const old = at('copilot', 'old-session', 'events.jsonl');
  log(old, { type: 'session.start', data: { context: { cwd: at('old') } } });
  const date = new Date(Date.now() - 5 * 86400000);
  fs.utimesSync(old, date, date);
  const p = (await collect()).projects.find((p) => p.path === at('old'));
  assert.equal(p.agents.length, 0);
  assert.equal(p.readOnly, true);
  assert.equal(knownProject(p.path), false);
});

test('without the opt-in the personal folder is never exposed as a project', async () => {
  const { execFileSync } = await import('node:child_process');
  const code = `import {collect} from ${JSON.stringify(new URL('../server/collect.mjs', import.meta.url).href)};
    console.log(JSON.stringify((await collect()).projects.map(p => p.path)))`;
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8', timeout: 5000, env: { ...process.env, RSC_CITY_HOME_PROJECT: '' },
  });
  assert.ok(!JSON.parse(output).includes(home));
});

test('a missing primary log never makes its duplicate a deletion target', async () => {
  const { remove, send } = await import('../server/agents.mjs');
  fs.unlinkSync(at('claude', 'first', 'project', 'same-session.jsonl'));
  await collect();
  const copy = at('claude', 'second', 'project', 'same-session.jsonl');
  await assert.rejects(remove('claude', 'same-session'), /Read-only session/);
  for (const provider of ['copilot', 'claude']) {
    const events = [];
    send({ provider, id: 'same-session', cwd: project, text: 'test' }, (e) => events.push(e), () => {});
    assert.equal(events[0].text, 'Read-only session');
  }
  assert.ok(fs.existsSync(copy));
  assert.equal((await history('claude', 'same-session')).messages[0].text, 'second');
});

test('an unreadable log leaves the rest of the city available', { skip: process.getuid?.() === 0 || process.platform === 'win32' }, async () => {
  for (const f of [at('claude', 'first', 'project', 'bad-log.jsonl'), at('codex', 'second', ...date, 'bad-log.jsonl')]) {
    log(f, msg(project, 'Not readable'));
    fs.chmodSync(f, 0);
  }
  log(at('claude', 'second', 'project', 'bad-log.jsonl'), msg(project, 'Fallback'));
  const { projects } = await collect();
  const team = projects.find((p) => p.path === project).agents;
  assert.ok(team.some((a) => a.id === 'first-claude'));
  assert.ok(team.some((a) => a.id === 'bad-log' && a.readOnly));
});

test('recent observers do not hide a local board whose workers were active last week', async () => {
  const local = at('claude', 'first', 'older', 'local-older.jsonl');
  fs.mkdirSync(at('mixed', '.git'), { recursive: true });
  log(local, msg(at('mixed'), 'Local'));
  const date = new Date(Date.now() - 5 * 86400000);
  fs.utimesSync(local, date, date);
  log(at('claude', 'second', 'mixed', 'observer.jsonl'), msg(at('mixed'), 'Observer'));
  const p = (await collect()).projects.find((p) => p.path === at('mixed'));
  assert.equal(p.readOnly, false);
  assert.ok(knownProject(p.path));
  assert.ok(p.agents.every((a) => a.readOnly));
});

test('a long conversation can still be written to when its last part does not repeat the folder', async () => {
  const said = (type, content) => ({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type, text: content }] } });
  const long = said('output_text', 'x'.repeat(500 * 1024));
  const start = (id, cwd) => [{ type: 'session_meta', payload: { id, cwd, timestamp } }, { type: 'turn_context', payload: { cwd } }];
  log(at('codex', 'first', ...date, 'long-codex.jsonl'), ...start('long-codex', project), long, said('output_text', 'Done'));
  log(at('codex', 'second', ...date, 'long-observed.jsonl'), ...start('long-observed', project), long, said('output_text', 'Done'));
  const { agents } = (await collect()).projects.find((p) => p.path === project);
  assert.equal(agents.find((a) => a.id === 'long-codex')?.readOnly, false);
  assert.equal(agents.find((a) => a.id === 'long-observed')?.readOnly, true);
});
