// The HQ is rebuilt only when its plan changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { planOf, layoutKey, ringsFor } from '../src/hq/layout.js';

const project = (id, loc, agents, brain = null) => ({ id, name: id, loc, brain, agents: Array.from({ length: agents }, (_, i) => ({ id: `${id}-${i}` })) });

test('the plan has a key made of numbers, which changes with the plan and with nothing else', () => {
  const key = (p) => layoutKey(planOf([p]));
  const base = project('a', 50_000, 3);
  assert.doesNotMatch(key(base), /NaN|undefined/);
  assert.equal(key({ ...base, agents: base.agents.map((a) => ({ ...a, status: 'done' })), lastActivity: 9 }), key(base));
  assert.notEqual(key(project('a', 50_000, 9)), key(base));
  assert.notEqual(key(project('a', 900_000, 3)), key(base));
  assert.notEqual(key(project('a', 50_000, 3, { notes: 1 })), key(base));
  assert.notEqual(key({ ...base, name: 'Shop' }), key({ ...base, name: 'shop' }), 'its name is on the sign of the zone');
});

test('whoever compares keys works them out from the same plan', () => {
  for (const f of ['main.js', 'hq/index.js']) {
    const calls = fs.readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8').match(/(?:layoutKey|layoutHQ)\((?!planOf\().{0,40}/g);
    assert.equal(calls, null, f);
  }
});

test('in office mode the city has no districts around the campus, and without it the ones it always had', () => {
  for (const n of [4, 5, 6, 9]) assert.equal(ringsFor(n, true), 0);
  assert.deepEqual([4, 5, 6, 9].map((n) => ringsFor(n)), [3, 3, 2, 2]);
});
