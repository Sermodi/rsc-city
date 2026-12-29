import test from 'node:test';
import assert from 'node:assert/strict';
import * as providers from '../src/providers.js';
import { createPlayAgents } from '../src/play/agents.js';

test('observed sources keep their own identity and only local providers can start sessions', () => {
  assert.equal(providers.providerOf('copilot').name, 'GitHub Copilot CLI');
  assert.notEqual(providers.logo('copilot'), providers.logo('claude'));
  assert.deepEqual(providers.writableProviders.map(([id]) => id), ['claude', 'codex', 'antigravity']);
  for (const provider of ['claude', 'codex', 'antigravity']) {
    assert.equal(providers.readOnlyAgent({ provider }), false);
    assert.equal(providers.readOnlyAgent({ provider, readOnly: true }), true);
    assert.equal(providers.readOnlyAgent({ provider }, { readOnly: true }), true);
  }
  for (const provider of ['copilot', 'hermes']) {
    assert.equal(providers.watchOnly(provider), true);
    assert.equal(providers.readOnlyAgent({ provider }), true);
  }
});

test('an observed agent in play can be approached and cannot be removed', () => {
  let hits = 0;
  const agent = { id: 'fixture-session', readOnly: true, person: { setAir() {}, die() { hits++; } } };
  const people = createPlayAgents({ getAgents: () => [agent] });
  assert.deepEqual(people.targets, [agent]);
  assert.equal(people.kill(agent), false);
  assert.equal(hits, 0);
  assert.equal(people.kill({ ...agent, readOnly: false }), true);
  assert.equal(hits, 1);
});
