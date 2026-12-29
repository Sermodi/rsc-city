// The Claude accounts on the page, when there is more than one: their name and colour, which one you are looking at, and the question
// before writing to a session of another account. With a single account, nothing of this shows.
import { hash } from './kit.js';
import { icon } from './icons.js';
import { say } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const COLORS = ['#ffd60a', '#4cc9f0', '#ff8fab', '#b8f35d', '#e0aaff', '#7ae7c7']; // none looks like the one of a program (providers.js)

// always the same colour for the same account, unless another one has it
export function colorsOf(keys) {
  const out = new Map(), used = new Set();
  for (const key of [...keys].sort()) {
    let i = hash(key) % COLORS.length;
    for (let k = 0; used.has(i) && k < COLORS.length; k++) i = (i + 1) % COLORS.length;
    used.add(i); out.set(key, COLORS[i]);
  }
  return out;
}

let list = [], colors = new Map();
export function seeAccounts(accounts = []) {
  list = accounts.length > 1 ? accounts : [];
  colors = colorsOf(list.map((a) => a.key));
}
export const nameOf = (a) => a.name || (a.key === 'terminal' ? say('Terminal') : say('Main'));
// brief: only the mark, with its name when you point at it
export const accountChip = (a, brief = false) => (a && colors.has(a.key)
  ? `<span class="acc" style="--k:${colors.get(a.key)}" title="${say('Claude account: {name}', { name: esc(nameOf(a)) })}">${icon('user', { size: 13 })}${brief ? '' : `<span>${esc(nameOf(a))}</span>`}</span>` : '');

// ---------- which one you are looking at ----------
const KEY = 'rsc-account';
let chosen = '';
try { chosen = localStorage.getItem(KEY) || ''; } catch { /* no storage: this visit only */ }
export const accountShown = () => (colors.has(chosen) ? chosen : ''); // the one you chose may not be there any more
export function showAccount(key) { chosen = key; try { localStorage.setItem(KEY, key); } catch { /* this visit only */ } }
// a session the city starts is from the account of the terminal: looking at another one, you would not see it
export const hidesNew = () => !!accountShown() && !list.find((a) => a.key === accountShown()).terminal;
// the account a new Claude agent starts with
export const newChip = (provider) => (provider === 'claude' ? accountChip(list.find((a) => a.terminal)) : '');
// what has no account (Codex, Antigravity) always shows
export const inAccount = (agent) => !accountShown() || !agent.account || agent.account.key === accountShown();
export const accountButtons = () => (list.length ? [{ key: '' }, ...list].map((a) => `<button data-account="${esc(a.key)}" class="${a.key === accountShown() ? 'on' : ''}" aria-pressed="${a.key === accountShown()}"${a.key ? ` style="--k:${colors.get(a.key)}"` : ''}>${a.key ? `${icon('user', { size: 13 })} <span>${esc(nameOf(a))}</span>` : say('All')}</button>`).join('') : '');

// ---------- writing to a session of another account ----------
const agreed = new Set(); // sessions you have already said yes to
// what the city sends goes out with the account of the terminal, whoever the session is from
export const fromAnother = (agent) => !!agent?.account && !agent.account.terminal;
export const inItsWindow = (way) => way === 'inbox' || way === 'queue'; // an open window takes the message, with its own account
export const accountWarning = (agent) => say('This session is from another account ({name}): what you send from here goes out with the account of the terminal.', { name: nameOf(agent.account) });

let asking = null;
// → whether it can be sent. It asks once for each session. way(): how the message would get there
export async function mayWrite(agent, { way } = {}, ask = askAccount) {
  if (!fromAnother(agent) || agreed.has(agent.id)) return true;
  try { if (inItsWindow(await way?.())) return true; } catch { /* without knowing, it asks */ }
  if (asking) return false; // the question is already on screen
  asking = ask(agent);
  try { if (!(await asking)) return false; } finally { asking = null; }
  agreed.add(agent.id);
  return true;
}
function askAccount(agent) {
  return new Promise((ok) => {
    document.exitPointerLock?.(); // playing, the mouse is caught
    const d = document.createElement('dialog');
    d.className = 'install';
    d.setAttribute('aria-labelledby', 'account-title');
    d.innerHTML = `<header><h3 id="account-title">${say('Send it with the account of the terminal?')}</h3></header>
      <p>${esc(accountWarning(agent))}</p>
      <p>${say('It counts towards the limits of that account, and that account receives the conversation.')}</p>
      <footer><button class="btn" data-a="no">${say('Cancel')}</button><button class="btn main" data-a="yes">${icon('send', { size: 16 })} ${say('Send it')}</button></footer>`;
    const answer = (yes) => { ok(yes); d.close(); d.remove(); }; // at once: the notice that it closed comes later, and you may already be sending again
    d.addEventListener('keydown', (e) => e.stopPropagation()); // Esc closes this and not what is underneath
    for (const how of ['cancel', 'close']) d.addEventListener(how, () => answer(false)); // Esc
    d.addEventListener('click', (e) => { const a = e.target.closest('button')?.dataset.a; if (e.target === d || a) answer(a === 'yes'); });
    document.body.append(d);
    d.showModal();
    d.querySelector('[data-a="no"]').focus(); // the Enter with which you sent it does not say yes
  });
}
