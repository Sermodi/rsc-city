// The window of the ranking of the court: who has scored the most, with a crown for the first three places.
import { icon } from './icons.js';
import { openShell } from './modals.js';
import { ranking, CROWNS } from './hq/ranking.js';
import { say, tn } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// find(id) → { agent, project } or null · onAgent(id): opens its chat
export function openRankingModal({ find, onAgent }) {
  const stop = ranking.onChange(() => render());
  const m = openShell('ranking', `
    <header class="mhead">
      <div class="mtitle"><div class="mname">${icon('ball', { size: 20 })}<b>${say('Baskets on the court')}</b></div>
      <div class="msub">${say('Since you opened this page. Only those who are free play, so this is not about who works the most.')}</div></div>
      <button class="x" title="${say('Close (Esc)')}">${icon('x', { size: 16 })}</button>
    </header>
    <ol class="ranks"></ol>`, stop);
  const list = m.querySelector('.ranks');
  function render() {
    if (list.querySelector('button:active')) { setTimeout(render, 200); return; } // painting now would lose the click
    const focused = document.activeElement?.dataset?.id;
    list.innerHTML = ranking.list().map((e) => {
      const f = find(e.id), you = e.id === 'you';
      return `<li><button data-id="${esc(e.id)}" ${f ? `title="${say('Open its chat')}"` : 'disabled'}>
        <span class="place">${CROWNS[e.place] ? `<span style="color:${CROWNS[e.place]}">${icon('crown', { size: 24 })}</span>` : e.place}</span>
        <span class="who"><b>${esc(e.name)}</b><small>${you ? '' : esc(f ? f.project.name : say('No longer in the city'))}</small></span>
        <span class="got"><b>${tn(e.baskets, '{n} basket', '{n} baskets')}</b><small>${tn(e.points, '{n} point', '{n} points')}</small></span>
      </button></li>`;
    }).join('') || `<li class="hint">${say('Nobody has scored yet')}</li>`;
    if (focused) [...list.querySelectorAll('button')].find((b) => b.dataset.id === focused)?.focus(); // it is painted again with every basket
  }
  list.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) onAgent(b.dataset.id); });
  render();
}
