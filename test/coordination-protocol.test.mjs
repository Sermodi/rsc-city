import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planPrompt, workerPrompt, handoffPrompt, reviewPrompt, parsePlan, parseHandoff, parseReview,
} from '../server/coordination-protocol.mjs';

const form = { agentId: 'a', goal: 'Build the form', context: 'Use inline confirmation', check: 'Submit from mobile' };
const flow = { agentId: 'b', goal: 'Verify signup', context: 'Start on the landing page', check: 'Read the confirmation' };
const plan = { action: 'assign', steps: [form, flow] };
const asked = { action: 'ask', question: 'Should confirmation appear inline?' };
const finish = { action: 'finish', result: 'The mobile form confirms inline.',
  tests: ['Submitted at 375px → saw confirmation inside the form'], pending: [] };
const run = {
  text: 'Add mobile signup', team: ['a', 'b'], lang: 'en',
  members: [{ id: 'a', provider: 'codex', tag: 'forms' }, { id: 'b', provider: 'claude', tag: 'QA' }],
  previous: 'The user confirmed inline signup.',
  steps: [ { ...form, attempt: 1, status: 'done', report: 'Rendered confirmation in a new page.' },
    { ...flow, attempt: 1, status: 'done', report: 'Test expected inline confirmation.' } ],
};
const wire = JSON.stringify;
const rejected = (fn) => assert.throws(fn, (e) => e instanceof TypeError && !e.message.includes('PRIVATE'));

test('plan assigns everyone once, in the order chosen by the lead, or asks the user', () => {
  const reversed = { action: 'assign', steps: [flow, form] };
  assert.deepEqual(parsePlan(wire(reversed), run), reversed);
  assert.deepEqual(parsePlan('\n```json\r\n' + wire(plan) + '\r\n```\n', run), plan);
  assert.deepEqual(parsePlan(wire(asked), run), asked);
});

test('rejects incomplete or repeated assignments, unknown agents and unrecognised fields', () => {
  for (const steps of [[], [form], [form, form], [form, { ...flow, agentId: ' b ' }],
    [flow, { ...form, agentId: 'PRIVATE' }], [flow, { ...form, goal: '   ' }],
    [flow, { ...form, context: null }], [flow, { ...form, check: false }],
    [flow, { ...form, context: 'x'.repeat(20_000) }], [flow, { ...form, cwd: 'PRIVATE' }]]) {
    rejected(() => parsePlan(wire({ action: 'assign', steps }), run));
  }
  for (const value of [{ ...plan, command: 'PRIVATE' }, { ...asked, team: ['PRIVATE'] },
    { action: 'ask', question: '' }, { action: 'ask', question: 'x'.repeat(20_000) }, finish]) {
    rejected(() => parsePlan(wire(value), run));
  }
});

test('a response must be a single JSON object and parsing errors never echo its contents', () => {
  for (const parse of [(s) => parsePlan(s, run), (s) => parseReview(s, run, true), (s) => parseHandoff(s, run, flow)]) {
    for (const text of [null, asked, 'null', '123', '[]', '"PRIVATE"', 'PRIVATE', '{broken',
      'PRIVATE\n' + wire(asked), wire(asked) + ' PRIVATE', wire(asked) + wire(asked),
      '```json\n' + wire(asked) + '\n```\nPRIVATE', wire(asked) + ' '.repeat(100_000)]) {
      rejected(() => parse(text));
    }
  }
});

test('handoff continues, redirects the same assignment with context, or asks the user', () => {
  for (const action of [{ action: 'continue' }, { action: 'redirect', context: 'Check the inline contract' }, asked]) {
    assert.deepEqual(parseHandoff(wire(action), run, flow), action);
  }
  for (const action of [finish, { action: 'redirect', context: '' }, { action: 'redirect', context: 'x'.repeat(20_000) },
    { action: 'redirect', context: 'Next', agentId: 'PRIVATE' }, { action: 'continue', goal: 'Another goal' },
    { action: 'ask', question: ['PRIVATE'] }]) {
    rejected(() => parseHandoff(wire(action), run, flow));
  }
  rejected(() => parseHandoff(wire({ action: 'redirect', context: 'Check inline' }), run, { ...flow, agentId: 'PRIVATE' }));
});

test('review revises only chosen members within the budget and can always request input', () => {
  const revise = { action: 'revise', steps: [form] };
  assert.deepEqual(parseReview(wire(revise), run, true), revise);
  assert.deepEqual(parseReview(wire(asked), run, false), asked);
  rejected(() => parseReview(wire(revise), run, false));
  for (const steps of [[], [form, form], [{ ...form, agentId: 'PRIVATE' }], [{ ...form, team: [] }]]) {
    rejected(() => parseReview(wire({ ...revise, steps }), run, true));
  }
  rejected(() => parseReview(wire(plan), run, true));
});

test('finish requires completed reports from the whole team and observed verification results', () => {
  const reviewed = { ...run, steps: [...run.steps, { ...form, attempt: 2, status: 'done',
    report: 'Changed the form to show inline confirmation and submitted successfully.' }] };
  for (const tests of [finish.tests, ['Mobile submit -> inline alert visible']]) {
    const final = { ...finish, tests, pending: ['Desktop layout remains outside the request.'] };
    assert.deepEqual(parseReview(wire(final), reviewed, false), final);
  }
  for (const fields of [{ result: ' ' }, { tests: [] }, { tests: ['OK'] }, { tests: ['Mobile submit → '] },
    { tests: [' -> inline'] }, { tests: [false] }, { tests: Array(100).fill(finish.tests[0]) },
    { pending: [null] }, { pending: Array(100).fill('Later') }, { pending: 'PRIVATE' }, { agentId: 'PRIVATE' }]) {
    rejected(() => parseReview(wire({ ...finish, ...fields }), run, true));
  }
  for (const steps of [[], [run.steps[0]], [...run.steps, { ...form, attempt: 2, status: 'queued', report: '' }],
    [run.steps[0], { ...run.steps[1], report: ' ' }]]) {
    rejected(() => parseReview(wire(finish), { ...run, steps }, false));
  }
});

test('prompts identify the phase, limit authority and carry only the relevant project conversation', () => {
  const current = { ...form, attempt: 2, status: 'queued' };
  const base = { ...run, lang: 'es', steps: [...run.steps, current], privateState: 'UNRELATED_METADATA' };
  for (const [phase, prompt] of [
    ['PLAN', planPrompt(base)], ['WORK', workerPrompt(base, current)],
    ['HANDOFF', handoffPrompt(base, current)], ['REVIEW', reviewPrompt(base, true)],
  ]) {
    assert.equal(prompt.split('\n')[0], 'RSC CITY ' + phase);
    for (const value of [run.text, run.previous, 'Spanish']) assert.ok(prompt.includes(value));
    assert.match(prompt, /permissions/i);
    assert.doesNotMatch(prompt, /UNRELATED_METADATA/);
    if (phase !== 'PLAN') assert.ok(prompt.includes(run.steps[0].report));
  }
  assert.match(planPrompt(run), /flexible/i);
  assert.match(workerPrompt(run, current), /plain text/i);
  const work = workerPrompt({ ...run, steps: [run.steps[0], { ...flow, attempt: 1 }] }, { ...form, attempt: 1 });
  const packet = JSON.parse(work.split('\n').at(-1));
  assert.deepEqual(packet.teamPlan.map((s) => s.goal), [form.goal, flow.goal]);
  assert.ok(packet.teamPlan.every((s) => !('context' in s) && !('report' in s)));
  assert.match(handoffPrompt(run, flow), /redirect/);
  assert.match(reviewPrompt(run, true), /"revise"/);
  assert.doesNotMatch(reviewPrompt(run, false), /"revise"/);
  assert.match(reviewPrompt(run, true), /→/);
});
