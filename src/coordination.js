import { fromAnother, inAccount } from './accounts.js';
import { icon } from './icons.js';
import { lang, locale, say, ts } from './i18n.js';
import { api } from './modals.js';
import { logo, providerOf, readOnlyAgent } from './providers.js';
import { agentName } from './ui.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const coordinating = (status) => ['planning', 'working', 'reviewing'].includes(status);
export function availableForTeam(project, agent) {
  return !!agent?.cwd && !agent.coordinating && !readOnlyAgent(agent, project) && !fromAnother(agent) && inAccount(agent)
    && ['claude', 'codex', 'antigravity'].includes(agent.provider)
    && ['idle', 'done', 'home'].includes(agent.status)
    && !(project.tasks || []).some((task) => task.agentId === agent.id && ['doing', 'queued'].includes(task.state));
}

export function teamRestrictions(storage) {
  const restrictions = {};
  const modes = { claude: ['plan', 'dontAsk'], codex: ['read-only'], antigravity: ['plan'] };
  for (const [provider, allowed] of Object.entries(modes)) {
    try {
      const mode = JSON.parse((storage || localStorage).getItem('rsc-prefs-' + provider))?.mode;
      if (allowed.includes(mode)) restrictions[provider] = mode;
    } catch { /* no saved preference for this provider */ }
  }
  return restrictions;
}

export function canStartTeam(project, leadId, team, text) {
  const ids = [leadId, ...team];
  return !!text.trim() && text.length <= 4000 && team.length >= 1 && team.length <= 4
    && new Set(ids).size === ids.length && ids.every((id) => availableForTeam(project, project.agents.find((a) => a.id === id)));
}

const statuses = {
  planning: say('Planning'), working: say('In progress'), reviewing: say('Reviewing'), done: say('Done'),
  needs_input: say('Needs your input'), stopped: say('Stopped'), failed: say('Failed'), interrupted: say('Interrupted'), queued: say('Queued'),
};
const errors = {
  busy: say('An agent is busy or has another window open. Wait for it to finish before starting a new request.'),
  timeout: say('An agent timed out before it delivered its work.'),
  provider: say('A provider could not complete its part of the request.'),
  invalid: say('An agent returned an unreadable response. The team stopped.'),
  limit: say('The coordinator reached the correction limit. Check the outstanding work before continuing.'),
  interrupted: say('The server restarted. Start a new request when you are ready to continue.'),
};
const badge = (status) => `<span class="coord-status" data-status="${esc(status)}">${esc(statuses[status] || status)}</span>`;
const detail = (label, value) => value ? `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>` : '';
const list = (title, items, empty) => `<section><h4>${title}</h4>${items?.length
  ? `<ul>${items.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>` : `<p class="coord-muted">${empty}</p>`}</section>`;

export function runView(run) {
  const steps = run.steps || [], completed = steps.filter((s) => s.status === 'done').length;
  const { error: reason } = run;
  return `<article class="coord-run" data-run-status="${esc(run.status)}">
    <header class="coord-run-head"><h3>${icon('chat')} ${say('Project conversation')}</h3>${run.answeredBy ? say('Answered') : badge(run.status)}</header>
    <div class="coord-goal"><strong>${say('Your request')}</strong><p>${esc(run.text)}</p></div>
    ${steps.length ? `<section class="coord-steps"><header><h4>${say('Team progress')}</h4><span>${say('{done} of {total} steps', { done: completed, total: steps.length })}</span></header>
      <progress aria-label="${say('Team progress')}" max="${steps.length}" value="${completed}"></progress>
      <ol>${steps.map((step, i) => `<li><details data-step="${i}"><summary><i aria-hidden="true">${step.status === 'done' ? icon('check', { size: 13 }) : i + 1}</i>
        <span><strong>${esc(step.goal)}</strong><small>${esc(agentName(step.agentId))}${step.attempt > 1 ? ` · ${say('Attempt {n}', { n: esc(step.attempt) })}` : ''}</small>
        ${step.activity && step.status === 'working' ? `<small class="coord-live">${esc(ts(step.activity))}</small>` : ''}</span>${badge(step.status)}</summary>
        <dl>${detail(say('Context'), step.context)}${detail(say('Acceptance check'), step.check)}${detail(say('Activity'), ts(step.activity))}${detail(say('Handoff'), step.report)}</dl>
      </details></li>`).join('')}</ol></section>` : ''}
    ${reason ? `<div class="coord-problem">${icon('alert')} <span>${esc(Object.hasOwn(errors, reason) ? errors[reason] : ts(reason))}</span></div>` : ''}
    ${run.result || run.tests?.length || run.pending?.length ? `<section class="coord-review"><h3>${icon(run.status === 'needs_input' ? 'chat' : 'task')} ${run.status === 'needs_input' ? say('Coordinator question') : say('Final review')}</h3>
      <p>${esc(run.result)}</p>
      ${run.status === 'needs_input' && !run.tests?.length ? '' : list(say('Evidence'), run.tests, say('No evidence reported.'))}
      ${list(say('Still pending'), run.pending, say('Nothing reported.'))}</section>` : ''}
  </article>`;
}

// Old saved requests have no thread id. Do not infer relationships from private prompt history.
export function threads(runs) {
  const groups = new Map();
  for (const run of runs) {
    const key = run.threadId || run.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(run);
  }
  return [...groups.values()];
}

const waiting = (r) => r.status === 'needs_input' && !r.answeredBy;
const title = (r) => r.text.replace(/\s+/g, ' ').trim().slice(0, 80);
export function relatedRequest(runs, text) {
  const terms = (s) => new Set(s.toLowerCase().match(/\p{L}{4,}|\d+/gu));
  const query = terms(text);
  let best, score = 0;
  const original = new Map(runs.map((r) => [r.id, r]));
  for (const run of runs) {
    let target = run;
    // Grouping is visual. Follow explicit replies only, never a sibling team's question.
    for (let i = 0; i < runs.length && original.has(target.answeredBy); i++) target = original.get(target.answeredBy);
    if (run.text.trim() === text.trim()) return target;
    const words = terms(run.text);
    const common = [...query].filter((word) => words.has(word)).length;
    const match = common / (query.size + words.size - common);
    if (common >= 2 && match >= 0.5 && match > score) { best = target; score = match; }
  }
  return best;
}

export function conversationOptions(runs) {
  return threads(runs).map((group) => {
    const options = group.map((r) => {
      const label = r.answeredBy ? say('Answered') : statuses[r.status];
      const date = r.createdAt ? new Date(r.createdAt).toLocaleDateString(locale) + ' · ' : '';
      return `<option value="${esc(r.id)}">${esc(date)}${esc(label)} · ${esc(title(r))}</option>`;
    }).join('');
    return group.length === 1 ? options : `<optgroup label="${esc(title(group.at(-1)))}">${options}</optgroup>`;
  }).join('');
}

export function openWork(runs, selected) {
  return runs.map((r) => {
    const worker = r.steps?.find((s) => s.status === 'working');
    const note = waiting(r) ? r.result : coordinating(r.status) ? (worker?.goal || r.text) : r.pending?.join(' · ');
    if (!note || r.answeredBy || r.dismissed || r.id === selected) return '';
    const owner = worker?.agentId || r.leadId;
    const label = waiting(r) || coordinating(r.status) ? statuses[r.status] : say('Still pending');
    return `<div class="coord-open-item"><button type="button" data-open="${esc(r.id)}"><strong>${esc(label)} · ${esc(agentName(owner))}</strong> ${esc(title(r))} · ${esc(note.slice(0, 160))}</button>${coordinating(r.status) ? ''
      : `<button type="button" class="coord-dismiss" data-dismiss="${esc(r.id)}" title="${say('Dismiss. It stays in the history')}" aria-label="${say('Dismiss. It stays in the history')}">${icon('x', { size: 14 })}</button>`}</div>`;
  }).join('');
}

export function mountCoordination(root, project) {
  root.innerHTML = `<aside class="coord-roster"><h3>${icon('branch')} ${say('Project team')}</h3>
    <label class="coord-field" for="coord-lead">${say('Coordinator')}</label><select id="coord-lead"></select>
    <fieldset><legend>${say('Teammates')}</legend><p class="coord-muted coord-tip">${say('Choose one to four agents.')}</p><div class="coord-members"></div></fieldset>
    </aside><div class="coord-desk"><header class="coord-toolbar"><label for="coord-history">${say('Conversation history')}</label>
    <select id="coord-history"></select><button class="btn" data-action="new">${icon('plus', { size: 14 })} ${say('New request')}</button></header>
    <div class="coord-scroll"><div class="coord-notice" role="alert"></div><div class="coord-open"></div><div class="coord-content"></div></div>
    <div class="coord-controls"><button class="btn danger" data-action="cancel">${icon('stop', { size: 14 })} ${say('Stop team')}</button>
    <form class="coord-compose"><label for="coord-message"></label><div class="coord-related"></div><textarea id="coord-message" rows="2" maxlength="4000"></textarea>
    <p class="coord-permissions">${say('Agents use your local command-line tools and may edit files and use quota. Saved permission restrictions apply.')}</p>
    <footer><small class="coord-prompt"></small><button class="btn" data-action="send" type="submit"></button></footer></form></div>
    <span class="coord-sr" role="status" aria-live="polite"></span></div>`;
  const $ = (s) => root.querySelector(s);
  const lead = $('#coord-lead'), history = $('#coord-history'), input = $('#coord-message'), send = $('[data-action="send"]');
  const draftKey = 'rsc-coordination-draft:' + project.path;
  let draft = {};
  try { draft = JSON.parse(sessionStorage.getItem(draftKey)) || {}; } catch { /* this tab only */ }
  const selected = new Set(Array.isArray(draft.team) ? draft.team : []);
  const drafts = new Map(Object.entries(draft.messages || {}));
  let viewing = draft.newRequest ? 'new' : 'latest', draftFor = '', state = null;
  let timer = null, visible = false, closed = false, writing = false, reading = null, notice = '', readError = '';
  const previous = new Map();
  const latest = () => state?.runs[0];
  const currentRun = () => viewing === 'new' ? null : state?.runs.find((run) => run.id === viewing) || latest();
  const liveRun = () => coordinating(latest()?.status);
  const replying = () => !!currentRun() && waiting(currentRun());
  const leadId = () => state?.leadId || project.coordination?.leadId || '';
  const member = (id) => project.agents.find((agent) => agent.id === id);
  const saveDraft = () => {
    try {
      if (!selected.size && !drafts.size && viewing !== 'new') sessionStorage.removeItem(draftKey);
      else sessionStorage.setItem(draftKey, JSON.stringify({ team: [...selected], messages: Object.fromEntries(drafts), newRequest: viewing === 'new' }));
    } catch { /* storage unavailable: the current form still works */ }
  };
  function receive(next) {
    state = next;
    // The coordinator can change in another tab while this one has an unfinished goal.
    if (selected.delete(next.leadId)) saveDraft();
  }
  function change(slot, html) {
    if (previous.get(slot) === html) return;
    previous.set(slot, html);
    const el = $(slot);
    const focused = el.contains(document.activeElement) && document.activeElement;
    const openSteps = new Set([...el.querySelectorAll('details[open]')].map((d) => d.dataset.step));
    el.innerHTML = html;
    for (const d of el.querySelectorAll('details')) d.open = openSteps.has(d.dataset.step);
    if (focused?.name === 'teammate') [...el.querySelectorAll('input')].find((b) => b.value === focused.value)?.focus({ preventScroll: true });
    if (focused?.tagName === 'SUMMARY') el.querySelector(`[data-step="${focused.parentElement.dataset.step}"] summary`)?.focus({ preventScroll: true });
  }
  function controls() {
    const match = !currentRun() && input.value.trim() && relatedRequest(state?.runs || [], input.value);
    const question = match && waiting(match);
    change('.coord-related', match ? `<button type="button" data-open="${esc(match.id)}">${question ? say('Open unanswered question') : say('View related request')} · ${esc(title(match))}</button>
      <label><input type="checkbox" name="groupWith" value="${esc(match.id)}"> ${say('Group in history only. Sessions keep their own context.')}</label>` : '');
    const reply = replying(), text = input.value;
    const team = reply ? currentRun().team : [...selected], coordinator = reply ? currentRun().leadId : leadId();
    const ready = canStartTeam(project, coordinator, team, 'x');
    send.disabled = !state || writing || liveRun() || !ready || !text.trim() || text.length > 4000;
    $('.coord-prompt').textContent = ready ? '' : reply ? say('Every member of this team must be available to continue.')
      : !availableForTeam(project, member(coordinator)) ? say('Choose an available coordinator.')
      : !team.length ? say('Choose at least one teammate.') : say('Check that your selected teammates are available.');
  }
  function render() {
    if (!visible || closed) return;
    const run = currentRun(), busy = liveRun(), reply = replying();
    const locked = !state || writing || !!run;
    const roster = project.agents.filter((a) => !readOnlyAgent(a, project) && !fromAnother(a) && inAccount(a)
      && ['claude', 'codex', 'antigravity'].includes(a.provider));
    const pickedLead = run?.leadId || leadId(), pickedTeam = run ? run.team : [...selected];
    const optionText = (a) => [agentName(a.id), providerOf(a.provider).name, a.tag].filter(Boolean).map(esc).join(' · ');
    change('#coord-lead', locked && pickedLead ? `<option value="${esc(pickedLead)}">${member(pickedLead) ? optionText(member(pickedLead)) : esc(agentName(pickedLead))}</option>` :
      `<option value="">${say('Choose a coordinator…')}</option>` + roster.map((a) => `<option value="${esc(a.id)}" ${availableForTeam(project, a) ? '' : 'disabled'}>${optionText(a)}</option>`).join(''));
    lead.value = pickedLead;
    lead.disabled = locked;
    const ids = run ? pickedTeam : [...new Set([...roster.map((a) => a.id), ...pickedTeam])].filter((id) => id !== pickedLead);
    change('.coord-members', ids.map((id) => {
      const a = member(id), checked = pickedTeam.includes(id), free = availableForTeam(project, a);
      const disabled = locked || (!checked && (!free || pickedTeam.length >= 4));
      return `<label class="coord-member"><input type="checkbox" name="teammate" value="${esc(id)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
        ${a ? `<img src="${logo(a.provider)}" alt="">` : ''}<span><strong>${esc(agentName(id))}</strong>
        <small>${a ? esc([providerOf(a.provider).name, a.tag].filter(Boolean).join(' · ')) : say('Unavailable')}${a && !free && !run ? ' · ' + say('Unavailable') : ''}</small></span></label>`;
    }).join('') || `<p class="coord-muted">${say('Create an agent from the task board to add a teammate.')}</p>`);
    $('.coord-tip').hidden = !!run;
    const runs = state?.runs || [];
    change('#coord-history', (!runs.length || !run ? `<option value="new">${say('New request')}</option>` : '') +
      conversationOptions(runs));
    history.value = run?.id || 'new';
    change('.coord-open', openWork(runs, run?.id));
    history.disabled = !state || !runs.length || writing;
    $('[data-action="new"]').hidden = !run || busy;
    $('[data-action="new"]').disabled = writing;
    const cancel = $('[data-action="cancel"]');
    cancel.hidden = !run || !busy || run.id !== latest().id;
    cancel.disabled = writing;
    const compose = !run || reply;
    $('.coord-compose').hidden = !compose;
    $('.coord-controls').hidden = !compose && cancel.hidden;
    $('.coord-compose > label').textContent = reply ? say('Your reply') : say('Project goal');
    input.placeholder = reply ? say('Answer the coordinator…') : say('What should the team deliver?');
    input.disabled = !state || writing || liveRun();
    change('[data-action="send"]', icon('send', { size: 15 }) + (reply ? say('Send reply') : say('Start team')));
    const nextDraft = reply ? run.id : 'new';
    if (draftFor !== nextDraft) { draftFor = nextDraft; input.value = drafts.get(draftFor) || ''; }
    const message = notice || readError;
    if ($('.coord-notice').textContent !== message) $('.coord-notice').textContent = message;
    $('.coord-notice').hidden = !message;
    change('.coord-content', run ? runView(run) : `<div class="coord-empty"><span>${icon('branch', { size: 27 })}</span><h3>${state ? say('Start a team request') : say('Loading project conversation…')}</h3>
      ${state ? `<p>${say('Your coordinator divides the goal into steps, reviews the handoffs and reports the evidence here.')}</p>` : ''}</div>`);
    const announcement = run ? [statuses[run.status], ...(run.steps || []).filter((s) => s.status === 'working').map((s) => s.goal)].join(' · ') : '';
    if ($('.coord-sr').textContent !== announcement) $('.coord-sr').textContent = announcement;
    controls();
  }
  async function read() {
    if (!visible || closed || writing || reading || document.hidden) return;
    const request = new AbortController();
    reading = request;
    try {
      const response = await api('/api/coordination?project=' + encodeURIComponent(project.path), undefined, { signal: request.signal });
      const next = await response.json();
      if (request.signal.aborted || closed) return;
      receive(next); readError = '';
      if (liveRun() && viewing === 'new') viewing = 'latest';
      render();
    } catch (e) {
      if (!request.signal.aborted) { readError = e.message; render(); }
    } finally { if (reading === request) reading = null; }
  }
  async function act(action, data) {
    if (closed || writing || project.readOnly) return false;
    reading?.abort(); reading = null;
    writing = true; notice = ''; readError = ''; render();
    try {
      const response = await api('/api/coordination', { project: project.path, action, ...data });
      const next = await response.json();
      if (closed) return false;
      receive(next);
      if (action === 'start' || action === 'reply') {
        drafts.delete(draftFor); input.value = ''; viewing = 'latest';
      }
      if (action === 'select') viewing = 'new';
      saveDraft();
      return true;
    } catch (e) { notice = e.message; return false; }
    finally { writing = false; render(); }
  }
  function open() {
    if (closed || visible) return;
    visible = true; render(); read();
    timer = setInterval(read, 2000);
  }
  function hide() {
    visible = false; clearInterval(timer); reading?.abort(); reading = null;
  }
  async function select(id) {
    if (!availableForTeam(project, member(id)) || liveRun()) return;
    await act('select', { leadId: id });
  }
  root.addEventListener('keydown', (e) => { if (e.key !== 'Escape') e.stopPropagation(); });
  lead.addEventListener('change', () => select(lead.value));
  root.addEventListener('click', (e) => {
    const gone = e.target.closest('[data-dismiss]');
    if (gone) { if (!writing) act('dismiss', { runId: gone.dataset.dismiss }); return; }
    const target = e.target.closest('[data-open]');
    if (!target || writing) return;
    viewing = target.dataset.open;
    render();
    $('.coord-scroll').scrollTop = 0;
  });
  history.addEventListener('change', () => { viewing = history.value; render(); });
  $('.coord-members').addEventListener('change', (e) => {
    const box = e.target;
    if (box.name !== 'teammate' || box.disabled) return;
    if (box.checked) selected.add(box.value); else selected.delete(box.value);
    saveDraft(); render();
  });
  input.addEventListener('input', () => {
    if (replying()) viewing = currentRun().id; // Keep a draft bound to this question across polling updates.
    if (input.value) drafts.set(draftFor, input.value); else drafts.delete(draftFor);
    saveDraft(); controls();
  });
  $('.coord-compose').addEventListener('submit', (e) => {
    e.preventDefault(); controls();
    if (send.disabled || $('.coord-compose').hidden) return;
    const message = { text: input.value.trim(), lang, restrictions: teamRestrictions() };
    if (replying()) act('reply', { runId: currentRun().id, ...message });
    else {
      const groupWith = $('input[name="groupWith"]:checked')?.value;
      act('start', { leadId: leadId(), team: [...selected], groupWith, ...message });
    }
  });
  $('[data-action="new"]').addEventListener('click', () => { viewing = 'new'; saveDraft(); render(); input.focus(); });
  $('[data-action="cancel"]').addEventListener('click', () => {
    if (liveRun() && currentRun()?.id === latest().id) act('cancel', { runId: latest().id });
  });
  return { open, hide, select, update(next) { project = next; render(); }, close() { closed = true; hide(); } };
}
