// A folder with no repository above it must still get a project, on every system: the walk up has to end at the top.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const collect = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'collect.mjs')).href;
// in another process: a walk that never ends cannot be stopped from inside
const rootOf = (cwd) => {
  const code = `const { projectRoot } = await import(${JSON.stringify(collect)}); process.stdout.write(JSON.stringify(projectRoot(${JSON.stringify(cwd)})));`;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', code], { timeout: 8000, encoding: 'utf8' });
  assert.equal(out.error, undefined, `projectRoot(${JSON.stringify(cwd)}) never came back`);
  return JSON.parse(out.stdout);
};

test('a folder outside any repository and outside your home is its own project', () => {
  const lost = path.join(path.parse(os.homedir()).root, 'rsc-city-no-repository-here', 'app'); // C:\… on Windows: its top is not "/"
  assert.equal(rootOf(lost), lost);
});

