// Exercise the real home/desk route. Use stand-ins for the browser and model loader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { Group, Vector3 } from 'three';

test('an agent leaves its house visible and stays visible on the way back to the desk', async (t) => {
  const hooks = registerHooks({ load(url, ctx, next) {
    if (url.endsWith('/src/person.js')) return { format: 'module', shortCircuit: true, source: `
      import { Group } from 'three';
      export const createPerson = () => ({ root: new Group(), setPose() {}, walkTo(points, arrive) { this.arrive = arrive; }, setCrown(on) { this.crown = on; } });
    ` };
    if (url.endsWith('/src/ui.js')) return { format: 'module', shortCircuit: true, source: 'export const agentName = id => id;' };
    if (url.endsWith('.css')) return { format: 'module', shortCircuit: true, source: '' };
    return next(url, ctx);
  } });
  t.after(() => { hooks.deregister(); delete globalThis.document; });
  const { createCrew } = await import('../src/crew.js');
  globalThis.document = { createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, addEventListener() {} }) };
  const house = { residents: new Set() }, door = new Vector3(12, 0, 0);
  const city = { group: new Group(), houses: [house], homeRoute: () => [new Vector3(), door] };
  const desk = { seat: new Vector3(-2, 0, 0), yaw: 0, place: {}, setStatus() {}, setSubs() {} };
  const hq = { zones: new Map([['office', { desks: [desk], showCopies() {} }]]), exit: {}, court: { leave() {} }, route: () => [] };
  const crew = createCrew({ getCity: () => city, getHQ: () => hq, called: () => false });
  const sync = (status) => crew.sync([{ id: 'office', agents: [{ id: 'alex', status }] }]);
  sync('home');
  const rec = crew.people.get('alex'), root = rec.person.root;
  assert.equal(root.visible, false);
  assert.ok(house.residents.has('alex'));
  sync('working');
  assert.ok(rec.moving && !house.residents.has('alex'));
  assert.deepEqual(root.position, door);
  assert.equal(root.visible, true, 'visible before the walk ends');
  rec.person.arrive();
  assert.equal(rec.moving, false);
  assert.equal(root.visible, true);
  assert.deepEqual(root.position, desk.seat);

  // the crown of the court: only whoever has scored the most wears it, also if they arrive later
  const { ranking } = await import('../src/hq/ranking.js');
  const crowned = () => [...crew.people.values()].filter((r) => r.person.crown).map((r) => r.id);
  const score = (id, n) => { while (n--) ranking.add({ id, name: id }, 2); };
  assert.deepEqual(crowned(), []);
  score('alex', 1);
  assert.deepEqual(crowned(), ['alex']);
  score('bea', 2);
  assert.deepEqual(crowned(), [], 'overtaken: it takes it off');
  crew.sync([{ id: 'office', agents: [{ id: 'alex', status: 'working' }, { id: 'bea', status: 'home' }] }]);
  assert.deepEqual(crowned(), ['bea']);
  score('alex', 1);
  assert.deepEqual(crowned(), ['alex', 'bea'], 'level: both');
});
