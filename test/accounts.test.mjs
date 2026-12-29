// Which Claude account each session is from, when there is more than one on the computer.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-city-accounts-'));
const project = fs.mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.test-project-')); // outside the temporary folder, which the city ignores
fs.mkdirSync(path.join(project, '.git'));
const config = path.join(tmp, 'config'), main = path.join(tmp, 'Claude'), work = path.join(tmp, 'Claude-Trabajo');
Object.assign(process.env, {
  RSC_CITY_CLAUDE_DIR: [path.join(tmp, 'claude'), path.join(tmp, 'remote')].join(path.delimiter), RSC_CITY_CODEX_DIR: path.join(tmp, 'codex'), RSC_CITY_ANTIGRAVITY_DIR: path.join(tmp, 'gemini'), RSC_CITY_COPILOT_DIR: path.join(tmp, 'copilot'), RSC_CITY_HERMES_DIR: path.join(tmp, 'hermes'), RSC_CITY_HOME: path.join(tmp, 'home'),
  CLAUDE_CONFIG_DIR: config, RSC_CITY_DESKTOP_DIRS: [main, work].join(path.delimiter),
});
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(project, { recursive: true, force: true }); });

const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text)); };
const index = (app, account, name, data) => put(path.join(app, 'claude-code-sessions', account, 'org', `local_${name}.json`), data);
const terminal = (accountUuid) => put(path.join(config, '.claude.json'), accountUuid ? { oauthAccount: { accountUuid } } : {});
const session = (id, entrypoint = 'cli') => put(path.join(tmp, 'claude', 'p', `${id}.jsonl`), JSON.stringify({
  type: 'assistant', cwd: project, entrypoint, timestamp: new Date().toISOString(), message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Ready' }] },
}) + '\n');
const { claudeAccounts, desktopApps } = await import('../server/accounts.mjs');
const { collect } = await import('../server/collect.mjs');

beforeEach(() => { for (const d of [main, work, config, path.join(tmp, 'claude')]) fs.rmSync(d, { recursive: true, force: true }); });

test('a session is from the app that has it in its index, also after its context was cleared; the rest, from the terminal', async () => {
  terminal('me');
  index(main, 'me', 'a', { cliSessionId: 'mine' });
  index(work, 'boss', 'b', { cliSessionId: 'job', priorCliSessionIds: ['job-before', 7, null] });
  const { list, of } = await claudeAccounts();
  assert.deepEqual(list, [{ key: 'main', name: '', terminal: true }, { key: 'app:Trabajo', name: 'Trabajo', terminal: false }]);
  assert.deepEqual(of('mine'), { key: 'main', name: '', terminal: true });
  assert.deepEqual(of('job'), { key: 'app:Trabajo', name: 'Trabajo', terminal: false });
  assert.deepEqual(of('job-before'), of('job'));
  assert.deepEqual(of('from-a-shell'), { key: 'main', name: '', terminal: true }, 'the terminal takes the name of the app with its account');
});

test('a session of the app that is in no index is from nobody: it is not said to be from the terminal', async () => {
  terminal('me');
  index(work, 'boss', 'b', { cliSessionId: 'job' });
  const { of } = await claudeAccounts();
  assert.equal(of('lost', true), null);
  assert.equal(of('job', true).name, 'Trabajo');
});

test('the terminal has a name of its own when no app has its account', async () => {
  terminal('me');
  index(work, 'boss', 'b', { cliSessionId: 'job' });
  const { list, of } = await claudeAccounts();
  assert.deepEqual(list.map((a) => a.key), ['app:Trabajo', 'terminal']);
  assert.deepEqual(of('from-a-shell'), { key: 'terminal', name: '', terminal: true });
});

test('one account, in one app or in two, is as if there was none', async () => {
  terminal('me');
  assert.deepEqual((await claudeAccounts()).list, []);
  index(main, 'me', 'a', { cliSessionId: 'mine' });
  index(work, 'me', 'b', { cliSessionId: 'mine-too' });
  const { list, of } = await claudeAccounts();
  assert.deepEqual(list, []);
  assert.equal(of('mine'), null);
  assert.equal(of('from-a-shell'), null);
});

test('two accounts in the same app share its name, and only one is the terminal\'s', async () => {
  terminal('me');
  index(work, 'me', 'a', { cliSessionId: 'mine' });
  index(work, 'boss', 'b', { cliSessionId: 'job' });
  const { list, of } = await claudeAccounts();
  assert.deepEqual(list, [{ key: 'app:Trabajo', name: 'Trabajo', terminal: true }]);
  assert.deepEqual([of('mine').terminal, of('job').terminal], [true, false]);
});

test('if it is not known which account the terminal has, nothing is said about it', async () => {
  terminal(null);
  index(main, 'me', 'a', { cliSessionId: 'mine' });
  index(work, 'boss', 'b', { cliSessionId: 'job' });
  const { of } = await claudeAccounts();
  assert.equal(of('job').terminal, true, 'no warning without knowing');
  assert.equal(of('from-a-shell'), null);
});

test('a broken index, or one with no session, does not break the rest', async () => {
  terminal('me');
  index(work, 'boss', 'broken', '{"cliSess');
  index(work, 'boss', 'nothing', 'null');
  index(work, 'boss', 'empty', { cliSessionId: null, priorCliSessionIds: 'x' });
  index(work, 'boss', 'good', { cliSessionId: 'job' });
  put(path.join(work, 'claude-code-sessions', 'loose.json'), '{}');
  const { of } = await claudeAccounts();
  assert.equal(of('job').name, 'Trabajo');
});

test('an index that changes is read again', async () => {
  terminal('me');
  index(work, 'boss', 'b', { cliSessionId: 'one' });
  await claudeAccounts();
  index(work, 'boss', 'b', { cliSessionId: 'another' });
  fs.utimesSync(path.join(work, 'claude-code-sessions', 'boss', 'org', 'local_b.json'), new Date(), new Date(Date.now() + 5000));
  assert.equal((await claudeAccounts()).of('another').name, 'Trabajo');
});

test('where the apps are on each system, and the variable that replaces it', () => {
  const root = path.join(tmp, 'apps');
  for (const d of ['Claude', 'Claude-Trabajo', 'Claude Work']) fs.mkdirSync(path.join(root, d, 'claude-code-sessions'), { recursive: true });
  for (const d of ['Claudette-notes', 'Other/claude-code-sessions']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const names = (env, system) => desktopApps(env, system, tmp).map((a) => a.name).sort();
  assert.deepEqual(names({ XDG_CONFIG_HOME: root }, 'linux'), ['', 'Trabajo', 'Work']);
  assert.deepEqual(names({ APPDATA: root }, 'win32'), ['', 'Trabajo', 'Work']);
  fs.mkdirSync(path.join(tmp, 'Library'), { recursive: true });
  fs.cpSync(root, path.join(tmp, 'Library', 'Application Support'), { recursive: true });
  assert.deepEqual(names({}, 'darwin'), ['', 'Trabajo', 'Work']);
  assert.deepEqual(names({}, 'win32'), []);
  assert.deepEqual(names({ XDG_CONFIG_HOME: root, RSC_CITY_DESKTOP_DIRS: '' }, 'linux'), [], 'empty: it does not look');
  assert.deepEqual(names({ RSC_CITY_DESKTOP_DIRS: ['/a/Claude', '/b/Claude', '/c/office'].join(path.delimiter) }, 'linux'), ['', '2', 'office']);
});

test('the state says it for each Claude agent, without the identifiers of the accounts', async () => {
  terminal('uuid-me');
  index(main, 'uuid-me', 'a', { cliSessionId: 'mine' });
  index(work, 'uuid-boss', 'b', { cliSessionId: 'job' });
  session('mine', 'claude-desktop'); session('job', 'claude-desktop'); session('shell'); session('lost', 'claude-desktop');
  const state = await collect();
  const by = Object.fromEntries(state.projects.flatMap((p) => p.agents).map((a) => [a.id, a.account]));
  assert.deepEqual([by.mine.key, by.job.key, by.shell.key, by.lost], ['main', 'app:Trabajo', 'main', undefined]);
  assert.equal(state.accounts.length, 2);
  assert.doesNotMatch(JSON.stringify(state), /uuid-/);
});

test('with one account, the state is the same as always', async () => {
  terminal('me');
  index(main, 'me', 'a', { cliSessionId: 'mine' });
  session('mine', 'claude-desktop');
  const state = await collect();
  assert.ok(!('accounts' in state));
  assert.ok(!('account' in state.projects[0].agents[0]));
});

// ---------- the page ----------
const page = await import('../src/accounts.js');
const { PROVIDERS } = await import('../src/providers.js');
const two = [{ key: 'main', name: '' }, { key: 'app:Trabajo', name: 'Trabajo' }];
const mine = { id: 'mine', account: { ...two[0], terminal: true } }, job = { id: 'job', account: { ...two[1], terminal: false } }, codex = { id: 'codex' };

test('each account has its colour: the same whatever the order, different from the rest and from the programs', () => {
  const keys = ['main', 'terminal', 'app:Trabajo', 'app:Work', 'app:b', 'app:c'], a = page.colorsOf(keys);
  assert.deepEqual([...page.colorsOf([...keys].reverse())].sort(), [...a].sort());
  assert.equal(new Set(a.values()).size, keys.length);
  const rgb = (n) => [n >> 16, (n >> 8) & 255, n & 255], far = (x, y) => Math.hypot(...rgb(x).map((v, i) => v - rgb(y)[i]));
  for (const c of page.COLORS) for (const p of Object.values(PROVIDERS)) assert.ok(far(parseInt(c.slice(1), 16), p.color) > 90, `${c} looks like ${p.name}`);
  assert.equal(page.colorsOf(Array.from({ length: 9 }, (_, i) => `k${i}`)).size, 9, 'more accounts than colours');
});

test('the name and the filter only show with more than one account, and what is typed in a folder name is not markup', () => {
  page.seeAccounts([two[1]]);
  assert.equal(page.accountChip(job.account), ''); assert.equal(page.accountButtons(), '');
  page.seeAccounts(two);
  assert.match(page.accountChip(job.account), /Trabajo<\/span>/);
  assert.match(page.accountChip(mine.account), />Main</);
  assert.equal(page.accountChip(undefined), '');
  const odd = { key: 'app:<b>"x', name: '<b>"x' };
  page.seeAccounts([two[0], odd]);
  assert.doesNotMatch(page.accountChip(odd) + page.accountButtons(), /<b>/);
});

test('a new Claude agent says the account it starts with: the one of the terminal', () => {
  page.seeAccounts([{ ...two[1], terminal: false }, { ...two[0], terminal: true }]);
  assert.match(page.newChip('claude'), />Main</);
  assert.equal(page.newChip('codex'), '');
  page.seeAccounts([{ ...two[0], terminal: true }]);
  assert.equal(page.newChip('claude'), '', 'with one account there is nothing to say');
});

test('the filter leaves the agents of one account and those with none; if that account goes away, all of them', () => {
  page.seeAccounts(two);
  const seen = () => [mine, job, codex].filter(page.inAccount).map((a) => a.id);
  assert.deepEqual(seen(), ['mine', 'job', 'codex']);
  page.showAccount('app:Trabajo');
  assert.deepEqual(seen(), ['job', 'codex']);
  page.seeAccounts([]);
  assert.deepEqual(seen(), ['mine', 'job', 'codex']);
  page.showAccount('');
});

test('writing to a session of another account asks the first time, and only there', async () => {
  let asked = 0;
  const say = (yes) => async () => { asked++; return yes; };
  assert.equal(await page.mayWrite(mine, {}, say(false)), true);
  assert.equal(await page.mayWrite(codex, {}, say(false)), true);
  assert.equal(asked, 0);
  assert.equal(await page.mayWrite(job, { way: () => 'inbox' }, say(false)), true, 'its own window takes it');
  assert.equal(asked, 0);
  assert.equal(await page.mayWrite(job, { way: () => 'deaf' }, say(false)), false);
  assert.equal(await page.mayWrite(job, { way: () => { throw new Error('off'); } }, say(false)), false);
  assert.equal(asked, 2, 'a no is not remembered');
  assert.equal(await page.mayWrite(job, {}, say(true)), true);
  assert.equal(await page.mayWrite(job, {}, say(false)), true);
  assert.equal(asked, 3);
});

test('the three places that write to an agent ask before they send', () => {
  const read = (f) => fs.readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
  for (const [file, from, to] of [['modals.js', 'async function sendMsg()', "api('/api/agent/send'"], ['board.js', 'async function give(', "act('start'"], ['main.js', 'async function whipAgent(', 'sendWhip(agent']]) {
    const src = read(file), at = src.indexOf(from), sends = src.indexOf(to, at), asks = src.indexOf('await mayWrite(', at);
    assert.ok(at >= 0 && sends > at, `${file}: it is not there any more`);
    assert.ok(asks > at && asks < sends, `${file}: it sends without asking`);
  }
});


test('a secondary Claude log never inherits the local terminal account', async () => {
  terminal('me');
  index(work, 'boss', 'b', { cliSessionId: 'known' });
  for (const id of ['external', 'known']) {
    put(path.join(tmp, 'remote', 'p', id + '.jsonl'), { type: 'user', cwd: project, timestamp: new Date().toISOString(), message: { role: 'user', content: 'Hi' } });
  }
  const team = (await collect()).projects.flatMap((p) => p.agents);
  assert.equal(team.find((a) => a.id === 'external').account, undefined);
  assert.equal(team.find((a) => a.id === 'known').account.key, 'app:Trabajo');
});
