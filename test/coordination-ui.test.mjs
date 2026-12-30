import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.location = { search: '' };
globalThis.localStorage = { getItem: () => null };
const { availableForTeam, canStartTeam, runView, teamRestrictions, conversationOptions, relatedRequest, openWork } = await import('../src/coordination.js');

const agents = Array.from({ length: 6 }, (_, i) => ({ id: 'local-' + i, provider: 'codex', status: 'idle', cwd: '/tmp/team' }));
const project = { path: '/tmp/team', agents };
const [lead, ...workers] = agents;

test('the board offers only available, writable sessions of the terminal account', () => {
  for (const provider of ['claude', 'codex', 'antigravity']) {
    assert.equal(availableForTeam(project, { ...lead, provider, account: { terminal: true } }), true);
  }
  for (const extra of [{ provider: 'hermes' }, { provider: 'copilot' }, { provider: 'unknown' }, { cwd: '' }, { readOnly: true },
    { coordinating: true }, { status: 'working' }, { status: 'help' }, { account: { terminal: false } }]) {
    assert.equal(availableForTeam(project, { ...lead, ...extra }), false);
  }
  assert.equal(availableForTeam({ ...project, readOnly: true }, lead), false);
  for (const state of ['queued', 'doing']) {
    assert.equal(availableForTeam({ ...project, tasks: [{ agentId: lead.id, state }] }, lead), false);
  }
});

test('starting requires an objective and one to four distinct teammates from this project', () => {
  const ids = workers.map((a) => a.id);
  assert.equal(canStartTeam(project, lead.id, ids.slice(0, 1), 'Ship'), true);
  assert.equal(canStartTeam(project, lead.id, ids.slice(0, 4), 'Ship'), true);
  for (const team of [[], ids, [lead.id], [ids[0], ids[0]], ['other-project']]) {
    assert.equal(canStartTeam(project, lead.id, team, 'Ship'), false);
  }
  assert.equal(canStartTeam(project, lead.id, [ids[0]], '  '), false);
  assert.equal(canStartTeam(project, 'other-project', [ids[0]], 'Ship'), false);
});

test('the review and all step details render model output as text', () => {
  const payload = '<img src=x onerror=bad()>';
  const html = runView({ id: 'a', leadId: lead.id, team: [workers[0].id], status: 'done', text: payload,
    steps: [{ agentId: workers[0].id, goal: payload, context: payload, check: payload, report: payload, activity: payload, status: 'done', attempt: 2 }],
    result: payload, tests: [payload], pending: [payload] });
  assert.match(html, /data-run-status="done"/);
  assert.match(html, /Final review/);
  assert.match(html, /Evidence/);
  assert.match(html, /Still pending/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.ok((html.match(/&lt;img/g) || []).length >= 8);
});

test('team requests keep restrictive provider preferences and never forward elevated modes', () => {
  const modes = (items) => ({ getItem(key) { return JSON.stringify({ mode: items[key.replace('rsc-prefs-', '')], model: 'unrelated' }); } });
  const safe = { claude: 'plan', codex: 'read-only', antigravity: 'plan' };
  assert.deepEqual(teamRestrictions(modes(safe)), safe);
  assert.deepEqual(teamRestrictions(modes({ ...safe, claude: 'dontAsk' })), { ...safe, claude: 'dontAsk' });
  for (const mode of ['bypass', 'bypassPermissions', 'auto', 'acceptEdits', 'full-auto']) {
    assert.deepEqual(teamRestrictions(modes({ codex: mode, claude: mode, antigravity: mode })), {});
  }
  assert.deepEqual(teamRestrictions(modes({ claude: 'read-only', codex: 'plan', antigravity: 'dontAsk' })), {});
  assert.deepEqual(teamRestrictions({ getItem() { return 'invalid'; } }), {});
});

test('threads suggest an existing question without mixing unrelated work or rendering markup', () => {
  const first = { id: 'one', leadId: 'lead', text: 'Review signup form <img>', status: 'needs_input', result: 'Label?' };
  const next = { id: 'two', leadId: 'lead', text: 'Try again', threadId: 'one', status: 'needs_input', result: 'Size?' };
  const other = { id: 'three', leadId: 'lead', text: 'Show orders', status: 'done', pending: ['<img>'] };
  const runs = [other, next, { ...first, answeredBy: next.id }];
  const sibling = { ...next, text: 'Test signup form' };
  assert.equal(relatedRequest([sibling, first], first.text), first);
  assert.equal(relatedRequest([sibling, first], sibling.text), sibling);
  assert.equal(relatedRequest(runs, first.text), next);
  assert.equal(relatedRequest(runs, 'Review signup form'), next);
  assert.equal(relatedRequest(runs, 'Unrelated'), undefined);
  const options = conversationOptions(runs);
  assert.equal(options.match(/<optgroup /g).length, 1);
  assert.doesNotMatch(options, /<img>/);
  const open = openWork(runs);
  assert.match(open, /Size\?/);
  assert.doesNotMatch(open, /Label\?|<img>/);
  assert.match(open, /&lt;img&gt;/);
  assert.doesNotMatch(openWork(runs, 'two'), /Size\?/);
  assert.match(open, /data-dismiss="two"/);
  assert.doesNotMatch(openWork(runs.map((r) => ({ ...r, dismissed: true }))), /data-open/);
  assert.doesNotMatch(openWork([{ ...other, status: 'working' }]), /data-dismiss/);
  assert.match(conversationOptions([{ ...other, createdAt: Date.UTC(2026, 11, 15, 12) }]), /2026/);
});
