// One project conversation, one active team. The model can choose assignments,
// never a provider, a path, a permission mode or an extra participant.
import { randomUUID } from 'node:crypto';
import { planPrompt, workerPrompt, handoffPrompt, reviewPrompt, parsePlan, parseHandoff, parseReview } from './coordination-protocol.mjs';

const active = new Set(['planning', 'working', 'reviewing']);
const providers = new Set(['claude', 'codex', 'antigravity']);
const MAX_ROUNDS = 3, HISTORY = 10;
const clean = (s) => typeof s === 'string' ? s.trim() : '';
const failure = (code) => Object.assign(new Error(code), { code });

// Never inherit permissive provider settings from an automated request.
function limits(requested, previous) {
  const result = {};
  for (const provider of providers) {
    const choices = provider === 'codex' ? ['read-only'] : provider === 'claude' ? ['plan', 'dontAsk'] : ['plan'];
    const mode = choices.find((m) => m === requested?.[provider] || m === previous?.[provider]);
    if (mode) result[provider] = mode;
  }
  return result;
}

function finishOpenSteps(run, status) {
  for (const step of run.steps) {
    if (step.status === 'working') step.status = status;
    if (step.status === 'queued') step.status = 'stopped';
  }
}

export function createCoordination({ records, projectFor, persist, notify, turn, occupied = () => false, timeoutMs = 15 * 60_000 }) {
  const live = new Map(), held = new Set();
  const reserved = (id) => held.has(id);
  const get = (project) => records[project] || { leadId: '', runs: [] };
  const summary = (project) => {
    const { leadId, runs } = get(project);
    const run = runs[0];
    const waiting = runs.some((r) => r.status === 'needs_input' && !r.answeredBy && !r.dismissed);
    return leadId ? { leadId, runId: run?.id, status: run?.status, waiting } : undefined;
  };
  // Never replay an instruction just because a server was restarted.
  let recovered = false;
  for (const board of Object.values(records)) for (const run of board.runs) {
    if (!active.has(run.status)) continue;
    finishOpenSteps(run, 'stopped');
    Object.assign(run, { status: 'interrupted', error: 'interrupted', updatedAt: Date.now() });
    recovered = true;
  }
  // v0.27.0 did not write down which request answered a question, but the answer carries that question at the end of its history.
  for (const { runs } of Object.values(records)) for (let i = runs.length - 1; i > 0; i--) {
    const question = runs[i], reply = runs[i - 1];
    if (question.status !== 'needs_input' || question.answeredBy || reply.replyTo || !reply.previous) continue;
    if (reply.previous !== [question.previous, question.text, question.result].filter(Boolean).join('\n').slice(-16000)) continue;
    question.answeredBy = reply.id;
    Object.assign(reply, { replyTo: question.id, threadId: question.threadId || question.id });
    recovered = true;
  }
  if (recovered) persist();

  function resolve(project, id, owner) {
    const p = projectFor(project), a = p?.agents.find((item) => item.id === id);
    // The snapshot may predate the close event of our own CLI. Never discount
    // an open process, a question, or activity newer than that exact turn.
    const ours = a?.status === 'working' && a.lastActivity <= owner?.get(id)?.closedAt;
    if (!p || p.readOnly || !a || !providers.has(a.provider) || a.readOnly || !a.cwd ||
        (a.account && !a.account.terminal) || (reserved(id) && !owner?.has(id)) || occupied(a) ||
        p.tasks?.some((c) => c.agentId === id && ['doing', 'queued'].includes(c.state)) ||
        (!ours && !['idle', 'home', 'done'].includes(a.status))) throw failure('busy');
    return a;
  }

  function act({ action, project, leadId, team, text, lang, runId, restrictions, groupWith }) {
    const job = live.get(project);
    if (action === 'cancel') {
      if (!job || job.run.id !== runId) throw failure('stale');
      job.end('stopped');
      return get(project);
    }
    // Out of the notices only: the request stays in the history, and its question can still be answered.
    if (action === 'dismiss') {
      const run = get(project).runs.find((r) => r.id === runId);
      if (!run || active.has(run.status)) throw failure('stale');
      run.dismissed = true;
      persist(); notify();
      return get(project);
    }
    if (job) throw failure('active');
    const board = get(project);
    if (action === 'select') {
      resolve(project, leadId);
      board.leadId = leadId;
      records[project] = board;
      persist(); notify();
      return board;
    }
    if (!['start', 'reply'].includes(action)) throw failure('invalid');
    let previous = '', prior;
    if (action === 'reply') {
      prior = board.runs.find((r) => r.id === runId);
      if (!prior || prior.status !== 'needs_input' || prior.answeredBy) throw failure('stale');
      leadId = prior.leadId;
      team = prior.team;
      lang ||= prior.lang;
      previous = [prior.previous, prior.text, prior.result].filter(Boolean).join('\n').slice(-16000);
    }
    // A group is navigation only. Never resume another team or send it the old conversation.
    const related = action === 'start' && groupWith ? board.runs.find((r) => r.id === groupWith) : null;
    if (groupWith && !related) throw failure('stale');
    text = clean(text);
    if (!text || text.length > 4000) throw failure('text');
    if (!Array.isArray(team) || !team.length || team.length > 4 || new Set([leadId, ...team]).size !== team.length + 1) throw failure('busy');
    const agents = [leadId, ...team].map((id) => resolve(project, id));
    const modes = limits(restrictions, prior?.restrictions);
    const roster = new Map(agents.map(({ id, cwd, provider }) => [id, { id, cwd, provider, mode: modes[provider] }]));
    // Resume at the decision that asked the question. Keep reports and round
    // numbers intact so an answer cannot replay work or reset the retry budget.
    const steps = (prior?.steps || []).map((step) => ({ ...step, status: step.status === 'stopped' ? 'queued' : step.status }));
    const run = {
      id: randomUUID(), leadId, team: [...team], text, lang: lang === 'es' ? 'es' : 'en', previous,
      members: agents.slice(1).map(({ id, provider, tag }) => ({ id, provider, tag: clean(tag).slice(0, 80) })),
      status: steps.length ? 'reviewing' : 'planning', createdAt: Date.now(), updatedAt: Date.now(), steps, restrictions: modes, result: '', tests: [], pending: [], error: '',
    };
    if (prior) {
      prior.answeredBy = run.id;
      run.replyTo = prior.id;
    }
    const parent = prior || related;
    if (parent) run.threadId = parent.threadId || parent.id;
    board.leadId = leadId;
    board.runs = [run, ...board.runs].slice(0, HISTORY);
    records[project] = board;
    const ctrl = new AbortController();
    const current = () => live.get(project)?.run === run;
    const check = () => { if (!current()) throw failure('interrupted'); };
    const publish = () => { run.updatedAt = Date.now(); persist(); notify(); };
    let inFlight, draining;
    const end = (status, error = '') => {
      if (!current()) return;
      live.delete(project);
      if (inFlight && occupied(inFlight)) draining = inFlight.id;
      for (const id of roster.keys()) if (id !== draining) held.delete(id);
      clearTimeout(timer);
      run.status = status;
      run.error = error;
      finishOpenSteps(run, status === 'failed' ? 'failed' : 'stopped');
      ctrl.abort();
      publish();
    };
    // This is a deadline for the entire request, including corrections.
    const timer = setTimeout(() => end('failed', 'timeout'), timeoutMs);
    for (const id of roster.keys()) held.add(id);
    live.set(project, { run, end });
    publish();

    async function request(id, prompt, step) {
      check();
      const a = resolve(project, id, roster), original = roster.get(id);
      if (!original || original.provider !== a.provider || original.cwd !== a.cwd) throw failure('busy');
      inFlight = original;
      let reply;
      try {
        reply = await turn(original, prompt, ctrl.signal, (activity) => {
          if (!current() || !step) return;
          step.activity = clean(activity).slice(0, 160);
          run.updatedAt = Date.now();
        });
        original.closedAt = Date.now();
      } finally {
        inFlight = null;
        if (id === draining) { held.delete(id); notify(); }
      }
      check();
      if (!clean(reply)) throw failure('provider');
      return reply;
    }

    async function decision(prompt, parse) {
      const answer = await request(leadId, prompt);
      try { return parse(answer); } catch {
        // Retry formatting once, never repeat the actual worker's task.
        const corrected = await request(leadId, prompt + '\nThe previous response was invalid. Return only the required JSON. Do not repeat any work.');
        try { return parse(corrected); } catch { throw failure('invalid'); }
      }
    }

    async function execute() {
      let order = steps.length ? null : await decision(planPrompt(run), (s) => parsePlan(s, run));
      let attempt = steps.at(-1)?.attempt || 0;
      for (;;) {
        check();
        if (order?.action === 'ask') { run.result = order.question; return end('needs_input'); }
        if (order?.action === 'finish') {
          Object.assign(run, { result: order.result, tests: order.tests, pending: order.pending });
          return end('done');
        }
        if (order) {
          if (++attempt > MAX_ROUNDS) throw failure('limit');
          steps.push(...order.steps.map((s) => ({ ...s, attempt, status: 'queued', activity: '', report: '' })));
        }
        const batch = steps.filter((step) => step.attempt === attempt);
        for (const [i, step] of batch.entries()) {
          if (step.status === 'done') continue;
          if (i > 0) {
            run.status = 'reviewing'; publish();
            const handoff = await decision(handoffPrompt(run, step), (s) => parseHandoff(s, run, step));
            check();
            if (handoff.action === 'ask') { run.result = handoff.question; return end('needs_input'); }
            if (handoff.action === 'redirect') step.context += '\n' + handoff.context;
          }
          run.status = step.status = 'working'; publish();
          const report = await request(step.agentId, workerPrompt(run, step), step);
          check();
          step.report = report.trim().slice(-6000);
          step.status = 'done';
          step.activity = '';
          publish();
        }
        run.status = 'reviewing'; publish();
        const canRevise = attempt < MAX_ROUNDS;
        order = await decision(reviewPrompt(run, canRevise), (s) => parseReview(s, run, canRevise));
      }
    }
    execute().catch((e) => end('failed', ['invalid', 'busy', 'limit'].includes(e.code) ? e.code : 'provider'));
    return board;
  }

  function shutdown() { for (const job of live.values()) job.end('interrupted', 'interrupted'); }
  return { act, get, summary, reserved, shutdown };
}
