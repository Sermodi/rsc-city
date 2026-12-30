import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { createCoordination } from '../server/coordination.mjs';

const project = '/fixture/work';
const data = { action: 'start', project, leadId: 'lead', team: ['front', 'api'], lang: 'en', text: 'A visitor can sign up on mobile' };
const step = (agentId) => ({ agentId, goal: 'Connect ' + agentId, context: 'One signup form', check: 'Submit and see a confirmation' });
const plan = { action: 'assign', steps: data.team.map(step) };
const revise = { action: 'revise', steps: [{ ...step('front'), goal: 'Use an inline confirmation' }] };
const finish = { action: 'finish', result: 'Signup works', tests: ['Submit at 390px → confirmation visible'], pending: [] };
const ask = { action: 'ask', question: 'What should the button say?' };
const handoff = { action: 'redirect', context: 'Use the email field the form already sends' };
function setup(answers = [], opts = {}) {
  const calls = [], records = {};
  const agents = ['lead', 'front', 'api', 'other'].map((id) => ({ id, cwd: project, project, provider: 'claude', status: 'done' }));
  const current = { path: project, agents, tasks: [] };
  const controller = createCoordination({
    records, projectFor: (id) => id === project ? current : null, persist() {}, notify() {},
    async turn(agent, prompt, signal, progress) {
      calls.push({ id: agent.id, mode: agent.mode, prompt, signal });
      progress('Reading form.js');
      const answer = answers.shift();
      if (typeof answer === 'function') return answer(signal);
      assert.ok(answer, 'unexpected turn');
      return typeof answer === 'string' ? answer : JSON.stringify(answer);
    }, ...opts,
  });
  const run = () => controller.get(project).runs[0];
  const until = async (state) => {
    for (let i = 0; i < 100 && run()?.status !== state; i++) await wait(2);
    assert.equal(run()?.status, state, JSON.stringify(run()));
  };
  return { controller, calls, run, current, records, until };
}

test('the team receives context, corrects a mismatch and is reviewed again before signing off', async () => {
  const { controller, run, calls, until } = setup([plan, 'Form expects a new page', handoff, 'API confirms inline', revise, 'Inline fixed', finish]);
  controller.act({ ...data, action: 'select' });
  assert.equal(controller.get(project).leadId, 'lead');
  controller.act(data);
  assert.ok(controller.reserved('front'));
  assert.throws(() => controller.act(data));
  await until('done');
  assert.deepEqual(calls.map((c) => c.id), ['lead', 'front', 'lead', 'api', 'lead', 'front', 'lead']);
  assert.match(calls[3].prompt, /email field/);
  assert.match(calls[4].prompt, /API confirms inline/);
  assert.match(calls[6].prompt, /Inline fixed/);
  assert.equal(run().steps.at(-1).attempt, 2);
  assert.deepEqual(run().tests, finish.tests);
  assert.equal(run().result, finish.result);
  assert.equal(controller.reserved('front'), false);
  assert.equal(controller.get('/another').runs.length, 0);
});

test('stay within the selected team and reject competing work, foreign accounts and observation-only sessions', () => {
  for (const patch of [{ readOnly: true }, { provider: 'hermes' }, { provider: 'copilot' }, { account: { terminal: false } }, { status: 'help' }, { status: 'working' }]) {
    const { controller, current, calls } = setup();
    Object.assign(current.agents[1], patch);
    assert.throws(() => controller.act(data));
    assert.equal(calls.length, 0);
  }
  const { controller, current, calls } = setup();
  for (const patch of [{ team: [] }, { team: ['lead'] }, { team: ['front', 'front'] }, { team: ['missing'] }, { text: ' ' }, { text: 'a'.repeat(4001) }, { project: 'other' }]) {
    assert.throws(() => controller.act({ ...data, ...patch }));
  }
  current.tasks.push({ state: 'queued', agentId: 'front' });
  assert.throws(() => controller.act(data));
  assert.equal(calls.length, 0);
});

test('late results after cancellation cannot start another worker or replace the next run', async () => {
  let release;
  const { controller, run, calls, until } = setup([plan, () => new Promise((ok) => { release = ok; }), ask]);
  controller.act(data);
  await until('working');
  const runId = run().id;
  assert.throws(() => controller.act({ project, action: 'cancel', runId: 'other' }));
  controller.act({ project, action: 'cancel', runId });
  assert.equal(calls[1].signal.aborted, true);
  assert.equal(run().status, 'stopped');
  assert.equal(run().steps[0].status, 'stopped');
  controller.act(data);
  await until('needs_input');
  release('late report');
  await wait(10);
  assert.equal(run().result, ask.question);
  assert.equal(calls.length, 3);
});

test('a question can be answered once with the original team and context', async () => {
  const { controller, run, calls, until } = setup([ask, ask]);
  controller.act(data);
  await until('needs_input');
  const reply = { project, action: 'reply', runId: run().id, team: ['other'], text: 'Join now' };
  controller.act(reply);
  await until('needs_input');
  assert.throws(() => controller.act(reply));
  assert.deepEqual(run().team, data.team);
  assert.match(calls[1].prompt, /Join now/);
  assert.match(calls[1].prompt, /visitor can sign up/);
});

test('a restart shows an interruption and does not repeat work', async () => {
  const { controller, run, until, records } = setup([plan, () => new Promise(() => {})]);
  controller.act(data);
  await until('working');
  const restored = setup([], { records: structuredClone(records) });
  assert.equal(restored.run().status, 'interrupted');
  assert.equal(restored.calls.length, 0);
  controller.act({ project, action: 'cancel', runId: run().id });
});

test('a bad plan, repeated corrections and a stuck provider have bounded outcomes', async () => {
  for (const [answers, limit] of [[['not a plan', 'still invalid'], 2], [[plan, 'one', handoff, 'two', revise, 'again', revise, 'last', revise, revise], 10], [[() => new Promise(() => {})], 1]]) {
    const { controller, run, until, calls } = setup(answers, { timeoutMs: 40 });
    controller.act(data);
    await until('failed');
    assert.ok(calls.length <= limit && run().error);
    assert.ok(!controller.reserved('lead'));
  }
});

test('an answer resumes the handoff or final review without repeating a completed assignment', async () => {
  const { controller, calls, run, until } = setup([plan, 'Form ready', ask, handoff, 'API ready', ask, finish]);
  controller.act(data);
  await until('needs_input');
  const reply = () => controller.act({ project, action: 'reply', runId: run().id, text: 'Use email' });
  reply();
  await until('needs_input');
  reply();
  await until('done');
  assert.deepEqual(calls.map((c) => c.prompt.split('\n')[0].split(' ').at(-1)), ['PLAN','WORK','HANDOFF','HANDOFF','WORK','REVIEW','REVIEW']);
  assert.deepEqual(run().steps.map((s) => s.report), ['Form ready', 'API ready']);
});

test('restrictions survive a reply and can only narrow the local mode', async () => {
  const { controller, current, calls, run, until } = setup([ask, plan, 'Form ready', handoff, 'API ready', finish]);
  current.agents[0].provider = 'codex';
  controller.act({ ...data, restrictions: { codex: 'read-only', claude: 'bypassPermissions' } });
  await until('needs_input');
  controller.act({ project, action: 'reply', runId: run().id, text: 'Continue', restrictions: { codex: 'bypass', claude: 'plan' } });
  await until('done');
  assert.deepEqual(calls.map((c) => c.mode), ['read-only', 'read-only', 'plan', 'read-only', 'plan', 'read-only']);
});

test('a previous observation of our own turn does not block review, but new activity does', async () => {
  for (const after of [false, true]) {
    const { controller, current, until, run } = setup([() => {
      Object.assign(current.agents[0], { status: 'working', lastActivity: Date.now() + (after ? 60000 : 0) });
      return JSON.stringify(plan);
    }, 'Form', handoff, 'API', finish]);
    controller.act(data);
    await until(after ? 'failed' : 'done');
    if (after) assert.equal(run().error, 'busy');
  }
});

test('a cancelled process holds its session until the provider closes', async () => {
  let release, running = false;
  const { controller, run, until } = setup([plan, () => new Promise((ok) => { running = true; release = ok; })],
    { occupied: (a) => running && a.id === 'front' });
  controller.act(data);
  await until('working');
  controller.act({ project, action: 'cancel', runId: run().id });
  assert.equal(controller.reserved('front'), true);
  running = false;
  release('closed');
  await wait(1);
  assert.equal(controller.reserved('front'), false);
});

test('a later request cannot hide a question or leak its context into a grouped request', async () => {
  const { controller, run, until, calls } = setup([ask, ask, ask]);
  controller.act({ ...data, text: 'Original request' });
  await until('needs_input');
  const first = run();
  assert.throws(() => controller.act({ ...data, groupWith: 'other-project' }), { code: 'stale' });
  controller.act({ ...data, groupWith: first.id, text: 'Another goal' });
  await until('needs_input');
  const second = run();
  assert.equal(second.threadId, first.id);
  assert.equal(controller.summary(project).waiting, true);
  assert.equal(second.previous, '');
  assert.doesNotMatch(calls[1].prompt, /Original request/);
  const reply = { action: 'reply', project, runId: first.id, text: 'Use a short label' };
  controller.act(reply);
  await until('needs_input');
  assert.equal(run().threadId, first.id);
  assert.equal(run().replyTo, first.id);
  assert.equal(first.answeredBy, run().id);
  assert.match(calls[2].prompt, /Original request/);
  assert.doesNotMatch(calls[2].prompt, /Another goal/);
  assert.throws(() => controller.act(reply), { code: 'stale' });
  assert.equal(calls.length, 3);
});

test('a notice can be dismissed without losing the question, and never while the team works on it', async () => {
  const { controller, run, until } = setup([ask, () => new Promise(() => {})]);
  controller.act(data);
  assert.throws(() => controller.act({ action: 'dismiss', project, runId: run().id }), { code: 'stale' });
  await until('needs_input');
  const question = run();
  assert.throws(() => controller.act({ action: 'dismiss', project, runId: 'other' }), { code: 'stale' });
  controller.act({ action: 'dismiss', project, runId: question.id });
  assert.equal(controller.summary(project).waiting, false);
  controller.act({ action: 'reply', project, runId: question.id, text: 'Join' });
  assert.equal(run().replyTo, question.id);
  controller.act({ action: 'cancel', project, runId: run().id });
});

test('questions answered in v0.27.0 are not shown again as unanswered', () => {
  const old = { id: 'old', leadId: 'lead', team: ['front'], text: 'Signup', previous: '', result: 'Which label?', status: 'needs_input', steps: [] };
  const open = { ...old, id: 'open', text: 'Orders', result: 'Which order?' };
  const reply = { ...old, id: 'reply', text: 'Join', previous: 'Signup\nWhich label?', status: 'done', result: 'Ready' };
  const records = { [project]: { leadId: 'lead', runs: [{ ...reply, id: 'new', previous: '' }, open, reply, old] } };
  let saved = 0;
  createCoordination({ records, projectFor: () => null, persist() { saved++; }, notify() {}, turn() {} });
  assert.equal(old.answeredBy, 'reply');
  assert.deepEqual([reply.replyTo, reply.threadId], ['old', 'old']);
  assert.equal(open.answeredBy, undefined);
  assert.equal(saved, 1);
});
