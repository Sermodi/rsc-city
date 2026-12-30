// Folders that you say belong to a project, in ~/.rsc-city/folders.json.
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.join(path.dirname(fileURLToPath(import.meta.url)), '..').split(/\/\.worktrees\/|\/\.claude\/worktrees\//)[0];
const base = fs.mkdtempSync(path.join(here, '.test-folders-'));
const at = (...p) => path.join(base, ...p), file = at('home', 'folders.json');
Object.assign(process.env, { HOME: at('me'), USERPROFILE: at('me'), RSC_CITY_HOME: at('home'), RSC_CITY_CLAUDE_DIR: at('claude'), RSC_CITY_CODEX_DIR: at('codex'), RSC_CITY_ANTIGRAVITY_DIR: at('gemini'), RSC_CITY_COPILOT_DIR: at('copilot'), RSC_CITY_HERMES_DIR: at('hermes'), RSC_CITY_DESKTOP_DIRS: '' });
after(() => fs.rmSync(base, { recursive: true, force: true }));
// these folders are inside the repository of the city itself: here it does not count
const exists = fs.existsSync;
mock.method(fs, 'existsSync', (p) => (path.basename(String(p)) !== '.git' || String(p).startsWith(base + path.sep)) && exists(p));
for (const d of [['me', 'code', 'shop', '.git'], ['me', 'code', 'shop', 'web'], ['me', 'code', 'blog', '.git'], ['tool', 'agents', 'reviewer'], ['home']]) fs.mkdirSync(at(...d), { recursive: true });

let clock = Date.now();
mock.method(Date, 'now', () => clock);
const say = (what) => { fs.writeFileSync(file, typeof what === 'string' ? what : JSON.stringify(what)); clock += 5000; };
const { collect, projectRoot } = await import('../server/collect.mjs');
const shop = at('me', 'code', 'shop'), blog = at('me', 'code', 'blog');

test('a folder counts in the project you say, whether it is there or not', () => {
  const gone = at('tool', 'workspaces', 'shop', 'fix'), helper = at('tool', 'agents', 'reviewer');
  assert.equal(projectRoot(gone), gone);
  assert.equal(projectRoot(helper), helper);
  say({ [at('tool', 'workspaces', 'shop')]: '~/code/shop', [helper]: '~/code/shop/web' });
  assert.equal(projectRoot(gone), shop);
  assert.equal(projectRoot(path.join(gone, 'src', 'deep')), shop);
  assert.equal(projectRoot(helper), shop, 'one inside the repository is of the repository, and what was remembered does not win');
  assert.equal(projectRoot(at('tool', 'workspaces', 'shopping')), at('tool', 'workspaces', 'shopping'), 'only whole names');
});

test('the most precise folder wins, and a project that is not there is not made up', () => {
  say({ [at('tool')]: shop, [at('tool', 'agents')]: blog, [at('lost')]: at('nowhere'), [at('all')]: '~', relative: shop, [at('bad')]: 7 });
  assert.equal(projectRoot(at('tool', 'agents', 'reviewer')), blog);
  assert.equal(projectRoot(at('tool', 'x')), shop);
  for (const d of ['lost', 'all', 'bad']) assert.equal(projectRoot(at(d)), at(d));
});

test('a file that cannot be read keeps the last rules, and without it everything is as before', () => {
  const quiet = mock.method(console, 'warn', () => {});
  say({ [at('tool')]: shop });
  assert.equal(projectRoot(at('tool', 'x')), shop);
  say('{ "half');
  assert.equal(projectRoot(at('tool', 'x')), shop);
  assert.equal(quiet.mock.callCount(), 1);
  fs.rmSync(file); clock += 5000;
  assert.equal(projectRoot(at('tool', 'x')), at('tool', 'x'));
});

test('the city shows their sessions in one project', async () => {
  say({ [at('tool')]: shop });
  for (const [id, cwd] of [['main-one', shop], ['gone-one', at('tool', 'workspaces', 'x')], ['help-one', at('tool', 'agents', 'reviewer')]]) {
    fs.mkdirSync(at('claude', id), { recursive: true });
    fs.writeFileSync(at('claude', id, id + '.jsonl'), JSON.stringify({ type: 'user', cwd, timestamp: new Date(clock).toISOString(), message: { role: 'user', content: 'Hi' } }) + '\n');
  }
  const { projects } = await collect();
  assert.deepEqual(projects.map((p) => [p.path, p.agents.length]), [[shop, 3]]);
});
