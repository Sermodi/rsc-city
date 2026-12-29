// A working copy next to its project that was deleted: its sessions are still of that project.
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-city-gone-'));
// the city ignores the temporary folder, and what is inside a `.worktrees/` is of its repository: when this runs in a copy of the city, it goes to the main one
const here = path.join(path.dirname(fileURLToPath(import.meta.url)), '..').split(/\/\.worktrees\/|\/\.claude\/worktrees\//)[0];
const base = fs.mkdtempSync(path.join(here, '.test-gone-'));
Object.assign(process.env, { RSC_CITY_CLAUDE_DIR: path.join(tmp, 'claude'), RSC_CITY_CODEX_DIR: path.join(tmp, 'codex'), RSC_CITY_ANTIGRAVITY_DIR: path.join(tmp, 'gemini'), RSC_CITY_COPILOT_DIR: path.join(tmp, 'copilot'), RSC_CITY_HERMES_DIR: path.join(tmp, 'hermes'), RSC_CITY_HOME: path.join(tmp, 'home') });
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(base, { recursive: true, force: true }); });
// these folders are inside the repository of the city itself: here it does not count
const exists = fs.existsSync;
mock.method(fs, 'existsSync', (p) => (path.basename(String(p)) !== '.git' || String(p).startsWith(base + path.sep)) && exists(p));

const at = (...p) => path.join(base, ...p), url = 'https://github.com/me/shop.git';
const repo = (name, origin) => {
  fs.mkdirSync(at(name, '.git'), { recursive: true });
  fs.writeFileSync(at(name, '.git', 'config'), `[core]\n\tbare = false\n[remote "other"]\n\turl = https://github.com/me/fork\n${origin ? `[remote "origin"]\n\tfetch = x\n\turl = ${origin}\n` : ''}`);
};
repo('shop', 'git@github.com:me/shop.git'); repo('shop-api'); repo('twin', 'https://github.com/me/two'); repo('twin2', 'https://github.com/me/two');
fs.mkdirSync(at('notes')); fs.mkdirSync(at('shop-web'));
const { collect, projectRoot } = await import('../server/collect.mjs');
const { repoOfGone } = await import('../server/copies.mjs');
const of = (name, origin) => path.relative(base, projectRoot(at(name), origin));

test('the address of the repository its session wrote down decides, whatever the folder is called', () => {
  assert.equal(of('login', url), 'shop');
  assert.equal(of('shop-api-old', url), 'shop');
  assert.equal(of('shop.old', 'https://github.com/me/other'), 'shop.old', 'another repository');
  assert.equal(of('gone', 'https://github.com/me/two'), 'gone', 'two clones, and nothing to choose one');
  assert.equal(of('twin2.fix', 'https://github.com/me/two'), 'twin2');
  assert.equal(of('gone', 'https://github.com/me/fork'), 'gone', 'only origin counts');
});

test('without an address, the name says it: the longest one that fits', () => {
  assert.equal(of('shop.S4F'), 'shop');
  assert.equal(of(path.join('shop.S4F', 'src', 'deep')), 'shop', 'a folder inside it');
  assert.equal(of(path.join('shop.S4F', '.worktrees', 'x')), 'shop');
  assert.equal(of('shop-api-fix'), 'shop-api');
  assert.equal(of('shopping'), 'shopping');
  assert.equal(of('notes-old'), 'notes-old', 'what is next to it is not a repository');
  assert.equal(of('shop-web', url), 'shop-web', 'a folder that is there is what it is');
});

test('on a drive that is no longer there it gives up, instead of going up for ever', () => {
  const none = mock.method(fs, 'existsSync', () => false); // Windows without its D: not even the top of the path exists
  try { assert.equal(repoOfGone(at('shop.S4F'), url), null); } finally { none.mock.restore(); }
});

test('the city puts its sessions in the zone of the project', async () => {
  const now = new Date(), timestamp = now.toISOString(), write = (file, e) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(e) + '\n'); };
  write(path.join(tmp, 'codex', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0'), 'x.jsonl'), { type: 'session_meta', timestamp, payload: { id: 'codex', cwd: at('login'), timestamp, git: { repository_url: url } } });
  write(path.join(tmp, 'claude', 'p', 'claude.jsonl'), { type: 'user', cwd: at('shop.S4F'), timestamp, message: { role: 'user', content: 'hi' } });
  const { projects } = await collect();
  assert.deepEqual(projects.map((p) => [p.path, p.sessions, p.agents.map((a) => a.id).sort()]), [[at('shop'), 2, ['claude', 'codex']]]);
  assert.ok(!JSON.stringify(projects).includes(url), 'the address does not reach the page');
});
