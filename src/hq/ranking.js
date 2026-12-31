// Who has scored the most on the court since you opened the page. It lives outside the court, which is built again
// every time the plan of the HQ changes.
export function createRanking() {
  const all = new Map(); // id → { id, name, baskets, points }
  const listeners = new Set();
  // by baskets and then by points; with the same of both, the same place
  function list() {
    const out = [...all.values()].sort((a, b) => b.baskets - a.baskets || b.points - a.points).map((e) => ({ ...e }));
    out.forEach((e, i) => { const up = out[i - 1]; e.place = up && up.baskets === e.baskets && up.points === e.points ? up.place : i + 1; });
    return out;
  }
  return {
    list,
    add({ id, name }, points) {
      const e = all.get(id) || { id, name, baskets: 0, points: 0 };
      e.name = name; e.baskets++; e.points += points;
      all.set(id, e);
      for (const fn of listeners) fn();
    },
    // first, alone or level with somebody
    leads: (id) => list().some((e) => e.id === id && e.place === 1),
    // returns how to stop listening
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

export const ranking = createRanking();
export const CROWNS = { 1: '#ffd24a', 2: '#cfd8e6', 3: '#d0814a' }; // gold, silver and copper
