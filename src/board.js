// Window of a project: on the left the team (who is who and what they are doing now), on the right
// the board. A card is assigned with its button or by dragging it onto a worker.
import { availableForTeam, coordinating, mountCoordination } from './coordination.js';
import './coordination.css';
import { icon } from './icons.js';
import { STATUS_LABEL, timeAgo } from './kit.js';
import { agentName, readOnlyBadge } from './ui.js';
import { tagChip } from './tags.js';
import { accountChip, hidesNew, mayWrite, newChip } from './accounts.js';
import { openShell, api, wayOf } from './modals.js';
import { logo, providerOf, readOnlyAgent, writableProviders } from './providers.js';
import { askInstall } from './install.js';
import { COLUMNS, boardOf, queueOf } from './tasks.js';
import { say, tn, ts } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ORDER = { help: 0, working: 1, done: 2, idle: 3, home: 4 };
const free = (a) => ['done', 'idle', 'home'].includes(a.status);
const prefs = (p) => { try { return JSON.parse(localStorage.getItem('rsc-prefs-' + p) || '{}'); } catch { return {}; } };

let live = null; // { id, render }
export function refreshBoard(projects) {
  if (!live) return;
  const p = projects.find((x) => x.id === live.id);
  if (p) live.render(p);
}

export function openBoardModal(project, options) {
  const { demo, where, onAgent, onNewAgent, onTag, onStarted, toast } = options;
  const canCoordinate = !project.readOnly && !demo && !hidesNew();
  let coordination;
  const m = openShell(project.readOnly ? 'board observed' : 'board', `
    <header class="mhead">
      <div class="mtitle"><div class="mname"><b>${esc(project.name)}</b><span class="count"></span>${project.readOnly ? readOnlyBadge() : ''}</div>
      <div class="msub">${project.readOnly ? say('Open a session to view its history and tool activity.') : say('What each agent does shows up by itself. Write tasks and hand them out: drag one onto somebody or press “Assign”. If they are busy, it waits in their queue.')}</div></div>
      <div class="mactions"><button class="x" title="${say('Close (Esc)')}">${icon('x', { size: 16 })}</button></div>
    </header>
    ${canCoordinate ? `<nav class="coord-nav" aria-label="${say('Project views')}"><button data-view="board" aria-pressed="true">${icon('board')} ${say('Task board')}</button>
      <button data-view="coordination" aria-pressed="false">${icon('branch')} ${say('Project conversation')}</button></nav>` : ''}
    <div class="bbody">
      <aside class="team"><h4>${say('Team')} ${project.readOnly ? '' : `<button class="mini" data-a="newagent">${icon('plus', { size: 12 })} ${say('Agent')}</button>`}</h4><ul></ul></aside>
      ${project.readOnly ? '' : `<section class="bcols">${COLUMNS.map((c) => `<div class="bcol" data-col="${c.id}" style="--k:${c.color}"><h4>${c.label}<span></span></h4>
        ${c.id === 'todo' ? `<form class="badd"><textarea rows="2" maxlength="2000" placeholder="${say('New task…')}" aria-label="${say('New task')}"></textarea><div><input maxlength="28" placeholder="${say('Tag')}" aria-label="${say('Tag')}"><button class="mini ok">${icon('plus', { size: 12 })} ${say('Add')}</button></div></form>` : ''}
        <div class="cards"></div></div>`).join('')}</section>`}
    </div>${canCoordinate ? `<section class="coord-panel" aria-label="${say('Project conversation')}" hidden></section>` : ''}`, () => { live = null; coordination?.close(); closePicker(); });
  const $ = (s) => m.querySelector(s);
  let p = project, drag = null, picker = null, last = '', editing = false;

  if (canCoordinate) coordination = mountCoordination($('.coord-panel'), project);
  function view(chat) {
    if (!coordination) return;
    $('.bbody').hidden = chat;
    $('.coord-panel').hidden = !chat;
    $('.msub').hidden = chat;
    for (const b of m.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', String(chat === (b.dataset.view === 'coordination')));
    if (chat) coordination.open(); else coordination.hide();
  }

  // agy is missing: how to install it and, when it is there, the same again
  const lookAgy = async () => (await (await api(`/api/project/caps?project=${encodeURIComponent(p.path)}&provider=antigravity`)).json()).missing;
  async function act(action, data = {}, again) {
    if (p.readOnly) return false;
    try {
      if (demo) dispatchEvent(new CustomEvent('rsc-demo-task', { detail: { project: p.id, action, ...data } }));
      else return await api('/api/task', { project: p.path, action, ...data });
      return { ok: true };
    } catch (e) { if (e.missing) askInstall(e.missing, { look: lookAgy, found: again, toast }); else toast(e.message, 'help'); return false; }
  }
  async function give(id, agent, provider = 'claude') {
    closePicker();
    if (agent?.coordinating) return toast(say('This agent is busy with a team request.'), 'help');
    if (readOnlyAgent(agent || { provider }, p)) return toast(say('{name} can only be watched for now', { name: agent ? agentName(agent.id) : providerOf(provider).name }), 'help'); // a watched agent never runs the task: it would sit in its queue forever
    // in the queue it goes out later, when you may not be here: it asks now, however it would get there today
    if (agent && !(await mayWrite(agent, { way: demo || !free(agent) ? null : () => wayOf(agent) }))) return;
    const r = await act('start', { id, agentId: agent?.id, provider: agent?.provider || provider, mode: 'auto', ...prefs(agent?.provider || provider) }, () => give(id, agent, provider));
    if (r && !agent && provider === 'claude') onStarted?.();
    if (r) toast(!agent ? say('A new agent is coming for this task') : (r.state || (free(agent) ? 'doing' : 'queued')) === 'queued' ? say("In {name}'s queue: it starts when {name} finishes", { name: agentName(agent.id) }) : say('{name} is on it', { name: agentName(agent.id) }), 'done');
  }

  function giveTo(id, agentId) {
    const agent = p.agents.find((a) => a.id === agentId);
    if (agent) give(id, agent);
  }

  const waiting = (a) => { const q = queueOf(p, a.id); return q.length ? `<p class="wait" title="${esc(q.map((t, i) => `${i + 1}. ${t.text}`).join('\n'))}">${icon('queue', { size: 12 })} <b>${say('{n} in the queue', { n: q.length })}</b> ${esc(q[0].text)}</p>` : ''; };

  function render(next) {
    const modeChanged = !!next.readOnly !== !!p.readOnly;
    p = next;
    if (modeChanged || canCoordinate !== (!p.readOnly && !demo && !hidesNew())) { openBoardModal(next, options); return; }
    coordination?.update(next);
    if (drag || editing) return; // nothing moves under the mouse or while you type
    const cols = boardOf(p);
    const team = [...p.agents].sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.lastActivity - a.lastActivity);
    const teamHtml = team.map((a) => {
      const readOnly = readOnlyAgent(a, p);
      return `<li data-agent="${esc(a.id)}" class="${a.status}${readOnly ? ' observed' : a.coordinating ? ' reserved' : free(a) ? ' free' : ''}" tabindex="0" title="${say('Open its chat')}">
        <img src="${logo(a.provider)}" alt="${providerOf(a.provider).name}"><div>
        <p><b>${esc(agentName(a.id))}</b>${readOnly ? readOnlyBadge() : `<button class="tagedit" data-a="tag">${a.tag ? tagChip(a.tag) : `${icon('tag', { size: 11 })} ${say('Tag')}`}</button>`}${accountChip(a.account)}<span class="pill ${a.status}">${STATUS_LABEL[a.status]}</span></p>
        <p class="now">${esc(!readOnly && free(a) ? where(a.id) || ts(a.activity) : ts(a.activity))}</p>
        <p class="what">${esc(a.title || a.prompt || '')}</p>
        ${a.subagents?.length ? `<p class="subs">${icon('screen', { size: 11 })} ${tn(a.subagents.length, '{n} subagent', '{n} subagents')}</p>` : ''}
        ${waiting(a)}
        ${canCoordinate && p.coordination?.leadId === a.id ? `<p class="coord-lead-mark">${icon('branch', { size: 12 })} ${say('Coordinator')}</p>` :
          canCoordinate && !coordinating(p.coordination?.status) && availableForTeam(p, a) ? `<button class="coord-assign" data-a="coordinator">${icon('branch', { size: 12 })} ${say('Set as coordinator')}</button>` : ''}
        <small>${readOnly ? providerOf(a.provider).name + ' · ' : ''}${esc(timeAgo(Date.now() - a.lastActivity))}</small></div></li>`;
    }).join('') || `<li class="none">${p.readOnly ? say('No recent sessions.') : say('Nobody yet. Assign a task or create an agent.')}</li>`;
    const colHtml = p.readOnly ? [] : COLUMNS.map((c) => cols[c.id].map((k) => `<article class="bcard ${k.auto ? 'auto' : ''}" data-id="${esc(k.id)}" ${k.agent ? `data-agent="${esc(k.agent.id)}"` : ''} ${k.auto || c.id === 'doing' || c.id === 'help' ? '' : 'draggable="true"'}>
        <p class="t">${esc(k.text)}</p>
        ${k.error ? `<p class="err">${icon('warn', { size: 11 })} ${esc(ts(k.error))}</p>` : ''}
        ${k.queue ? `<p class="q">${icon('queue', { size: 12 })} ${say('Queued · #{n}', { n: k.queue })}</p>` : ''}
        ${k.note ? `<p class="n">${esc(k.note)}</p>` : ''}
        <footer>${k.agent ? `<button class="who" data-a="chat" title="${say('Open its chat')}"><img src="${logo(k.agent.provider)}" alt=""> ${esc(agentName(k.agent.id))}</button>` : ''}${tagChip(k.agent?.tag || k.tag)}${accountChip(k.agent?.account, true)}
          <span class="acts">${c.id === 'todo' ? `${!k.queue ? `<button class="mini ok" data-a="give">${say('Assign')}</button>` : k.ready ? `<button class="mini ok" data-a="now">${say('Start now')}</button>` : ''}${k.queue ? `<button data-a="todo" title="${say('Take out of the queue')}">${icon('back', { size: 12 })}</button>` : ''}<button data-a="edit" title="${say('Edit')}">${icon('edit', { size: 12 })}</button>` : ''}
          ${!k.auto && c.id === 'todo' ? `<button data-a="done" title="${say('Mark as done')}">${icon('check', { size: 13 })}</button>` : ''}
          ${!k.auto && c.id === 'done' ? `<button data-a="todo" title="${say('Back to “To do”')}">${icon('back', { size: 12 })}</button>` : ''}
          ${k.auto || c.id === 'doing' || c.id === 'help' ? '' : `<button data-a="del" title="${say('Delete the card')}">${icon('trash', { size: 12 })}</button>`}</span></footer>
      </article>`).join('') || `<p class="empty">${{ todo: say('Nothing pending'), doing: say('Nobody working'), help: say('Nobody is waiting for you'), done: say('Nothing yet') }[c.id]}</p>`);
    const key = teamHtml + colHtml.join('');
    if (key === last) return;
    last = key;
    $('.team ul').innerHTML = teamHtml;
    if (!p.readOnly) COLUMNS.forEach((c, i) => { const el = $(`[data-col="${c.id}"]`); el.querySelector('.cards').innerHTML = colHtml[i]; el.querySelector('h4 span').textContent = cols[c.id].length; });
    $('.count').textContent = tn(p.agents.length, '{n} agent', '{n} agents');
  }

  // ---------- who to assign it to ----------
  const turn = (a) => { const n = queueOf(p, a.id).filter((t) => !t.held).length; return free(a) && !n ? where(a.id) || say('Free') : say('To its queue (#{n})', { n: n + 1 }); };
  function closePicker() { picker?.remove(); picker = null; }
  function pick(id, anchor) {
    closePicker();
    const ok = [...p.agents].filter((a) => !readOnlyAgent(a, p) && !a.coordinating).sort((a, b) => free(b) - free(a) || queueOf(p, a.id).length - queueOf(p, b.id).length), r = anchor.getBoundingClientRect();
    picker = document.createElement('div');
    picker.className = 'tagpop bpick';
    picker.innerHTML = `<h5>${say('Who gets it?')}</h5>
      ${writableProviders.map(([k, x]) => `<button data-new="${k}"><img src="${x.logo}" alt=""><b>${say('New agent')}</b>${newChip(k)}<small>${x.name}</small></button>`).join('')}
      ${ok.map((a) => `<button data-who="${esc(a.id)}"><img src="${logo(a.provider)}" alt=""><b>${esc(agentName(a.id))}</b>${tagChip(a.tag)}${accountChip(a.account)}<small>${esc(turn(a))}</small></button>`).join('')}
      <p>${say('Whoever is free starts as soon as you choose. Whoever is busy takes it when they finish, in the same conversation.')}</p>`;
    m.appendChild(picker);
    picker.style.left = Math.min(innerWidth - 312, r.left) + 'px';
    const box = m.getBoundingClientRect(); // the window has a transform: fixed elements hang from it
    picker.style.top = Math.max(box.top + 12, Math.min(box.bottom - picker.offsetHeight - 12, r.bottom + 6)) + 'px';
    picker.style.left = parseFloat(picker.style.left) - box.left + 'px'; picker.style.top = parseFloat(picker.style.top) - box.top + 'px'; picker.style.position = 'absolute';
    picker.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.new) return give(id, null, b.dataset.new);
      giveTo(id, b.dataset.who);
    });
    picker.querySelector('button').focus();
  }

  // ---------- events ----------
  const form = $('.badd'), text = form?.querySelector('textarea'), tag = form?.querySelector('input');
  form?.addEventListener('keydown', (e) => { if (e.key !== 'Escape') e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = text.value.trim();
    if (v && await act('add', { text: v, tag: tag.value })) { text.value = ''; tag.value = ''; }
    text.focus();
  });
  m.addEventListener('click', (e) => {
    if (picker && !picker.contains(e.target)) closePicker();
    const viewButton = e.target.closest('[data-view]');
    if (viewButton) return view(viewButton.dataset.view === 'coordination');
    const a = e.target.closest('[data-a]')?.dataset.a, card = e.target.closest('.bcard'), who = e.target.closest('[data-agent]')?.dataset.agent;
    if (p.readOnly) { if (who) onAgent(who); return; }
    if (a === 'coordinator') { view(true); coordination?.select(who); return; }
    if (a === 'newagent') return onNewAgent(p);
    if (a === 'tag') return onTag(who, e.target.closest('[data-a]'));
    if (a === 'give') return pick(card.dataset.id, e.target);
    if (a === 'now') return giveTo(card.dataset.id, who);
    if (a === 'edit') return edit(card);
    if (a === 'done' || a === 'todo') return act('move', { id: card.dataset.id, state: a });
    if (a === 'del') return act('delete', { id: card.dataset.id });
    if (who && !editing) onAgent(who);
  });
  m.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('.team li[data-agent]')) onAgent(e.target.dataset.agent); });
  function edit(card) {
    const t = card.querySelector('.t'), old = p.tasks.find((x) => x.id === card.dataset.id).text, box = document.createElement('textarea');
    editing = true; card.draggable = false; box.value = old; box.maxLength = 2000; box.rows = 4; t.replaceWith(box); box.focus();
    let over = false;
    const end = (save) => { if (over) return; over = true; editing = false; last = ''; if (save && box.value.trim() && box.value.trim() !== old) act('edit', { id: card.dataset.id, text: box.value }); render(p); };
    box.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); end(true); } if (e.key === 'Escape') end(false); });
    box.addEventListener('blur', () => end(true));
  }
  m.addEventListener('dragstart', (e) => { const c = e.target.closest?.('.bcard'); if (!c?.draggable || p.readOnly) return; drag = c.dataset.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', drag); m.classList.add('dragging'); });
  const spot = (e) => e.target.closest?.('.team li[data-agent]:not(.observed):not(.reserved), [data-col="todo"], [data-col="doing"], [data-col="done"]');
  m.addEventListener('dragover', (e) => { const s = drag && spot(e); m.querySelectorAll('.over').forEach((x) => x !== s && x.classList.remove('over')); if (s) { e.preventDefault(); s.classList.add('over'); } });
  const dropped = () => { drag = null; m.classList.remove('dragging'); m.querySelectorAll('.over').forEach((x) => x.classList.remove('over')); };
  m.addEventListener('dragend', () => { dropped(); render(p); });
  m.addEventListener('drop', (e) => {
    const s = drag && spot(e), id = drag;
    if (!s) return;
    e.preventDefault(); dropped(); // do not wait for dragend: if the card is repainted first, it never arrives
    if (s.dataset.agent) giveTo(id, s.dataset.agent);
    else if (s.dataset.col === 'doing') pick(id, s.querySelector('h4'));
    else if ((p.tasks.find((t) => t.id === id)?.state || '').replace('queued', 'todo') !== s.dataset.col) act('move', { id, state: s.dataset.col });
  });

  live = { id: project.id, render };
  render(project);
  if (coordinating(project.coordination?.status) || project.coordination?.waiting || project.coordination?.status === 'needs_input') view(true);
}
