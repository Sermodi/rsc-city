import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

test('a local team uses the selected sessions, holds them until stop and never takes permissions from the request', { skip: process.platform === 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(fileURLToPath(new URL('../.test-team-', import.meta.url)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'work'), bin = path.join(dir, 'bin');
  for (const folder of [bin, 'work/.git', 'other/.git', 'claude/p']) fs.mkdirSync(path.resolve(dir, folder), { recursive: true });
  Object.assign(process.env, { HOME: dir, PATH: bin, RSC_CITY_HOME: dir + '/city', RSC_CITY_CLAUDE_DIR: dir + '/claude',
    RSC_CITY_CODEX_DIR: dir + '/codex', RSC_CITY_ANTIGRAVITY_DIR: dir + '/agy', RSC_CITY_COPILOT_DIR: dir + '/copilot' });
  for (const id of ['lead-agent', 'work-agent', 'away-agent']) {
    const cwd = id === 'away-agent' ? dir + '/other' : project;
    const msg = { type: 'assistant', timestamp: new Date().toISOString(), cwd, message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Ready' }] } };
    fs.writeFileSync(dir + '/claude/p/' + id + '.jsonl', JSON.stringify(msg) + '\n');
  }
  fs.writeFileSync(bin + "/package.json", JSON.stringify({ type: "commonjs" }));
  const fake = `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2);
const say = (e) => console.log(JSON.stringify(e));
const codex = args.includes('exec'), agy = args.includes('--conversation');
if (!codex && !agy && !args.includes('-p')) { say([]); process.exit(0); }
const id = args[args.indexOf(codex ? 'resume' : agy ? '--conversation' : '--resume') + 1];
const input = fs.readFileSync(0, 'utf8'), text = agy ? JSON.parse(input).message.content : input;
fs.appendFileSync('calls', JSON.stringify({id, args}) + '\\n');
if (codex) {
  say({type:'thread.started', thread_id:id});
  say({type:'item.completed',item:{type:'agent_message',text:'Codex report'}});
  if (text !== 'truncated') say({type:'turn.completed'});
} else if (agy) {
  say({event:'init',conversation_id:id});
  say({event:'step_update',step_update:{step_type:'agent_response',text_delta:'Agy report',step_index:1}});
  say({event:'result',result:{status:'SUCCESS'}});
} else if (text.includes('Hold still')) {
  setTimeout(()=>{}, 30000);
} else {
  const result = text.startsWith('RSC CITY PLAN') ? {action:'assign',steps:[{agentId:'work-agent',goal:'Submit',context:'Form',check:'Confirm'}]}
    : text.startsWith('RSC CITY REVIEW') ? {action:'finish',result:'All set',tests:['Submit → confirmed'],pending:[]} : null;
  say({type:'system',subtype:'init',session_id:text === 'wrong' ? 'other-id' : id});
  say({type:'assistant',message:{content:[{type:'text',text:result ? JSON.stringify(result) : 'Worker report'}]}});
  say({type:'result',subtype:'success'});
}`;
  for (const cmd of ['claude', 'codex', 'agy']) fs.writeFileSync(bin + '/' + cmd, fake, { mode: 0o755 });
  const { handleApi, hangUp, TOKEN } = await import('../server/api.mjs');
  const server = http.createServer(async (req, res) => { if (!await handleApi(req, res)) res.writeHead(404).end(); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => { hangUp(); server.close(); server.closeAllConnections(); });
  const api = (route, body, token = TOKEN) => fetch('http://127.0.0.1:' + server.address().port + '/api/' + route, {
    headers: { 'x-rsc-token': token }, ...(body && { method: 'POST', body: JSON.stringify(body) }),
  });
  const route = 'coordination?project=' + encodeURIComponent(project);
  const start = { action: 'start', project, leadId: 'lead-agent', team: ['work-agent'], text: 'One request', mode: 'bypass', cwd: dir };
  assert.equal((await api(route, null, 'wrong')).status, 403);
  assert.equal((await api(route)).status, 200);
  assert.equal((await api(route, { ...start, project: dir + '/unknown' })).status, 404);
  assert.equal((await api(route, { ...start, team: ['away-agent'] })).status, 409);
  const first = await (await api(route, start)).json();
  assert.equal(first.runs[0].status, 'planning');
  const current = async () => (await (await api(route)).json()).runs[0];
  for (let i = 0; i < 150 && !['done', 'failed'].includes((await current()).status); i++) await wait(30);
  assert.equal((await current()).result, 'All set', JSON.stringify(await current()));
  const calls = () => fs.readFileSync(project + '/calls', 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(calls().map((c) => c.id), ['lead-agent', 'work-agent', 'lead-agent']);
  assert.ok(calls().every((c) => !c.args.includes('bypass')));
  const second = await (await api(route, { ...start, text: 'Hold still' })).json();
  for (let i = 0; i < 100 && calls().length < 4; i++) await wait(20);
  assert.equal(calls().length, 4);
  const state = await (await api('state')).json();
  assert.ok(!JSON.stringify(state).includes('Hold still'));
  assert.equal(state.projects.find((p) => p.path === project).coordination.status, 'planning');
  for (const action of ['agent/send', 'agent/stop', 'agent/delete', 'task']) {
    assert.equal((await api(action, { id: 'work-agent', agentId: 'work-agent', provider: 'claude', project, action: 'start' })).status, 409);
  }
  const cancel = { action: 'cancel', project, runId: second.runs[0].id };
  assert.equal((await api(route, { ...cancel, runId: first.runs[0].id })).status, 409);
  assert.equal((await api(route, cancel)).status, 200);
  assert.equal((await current()).status, 'stopped');
  const { isRunning } = await import('../server/agents.mjs');
  for (let i = 0; i < 100 && isRunning('lead-agent'); i++) await wait(20);
  assert.equal(isRunning('lead-agent'), false);
  const { teamTurn } = await import('../server/team-turn.mjs');
  const run = (provider, message) => teamTurn({ provider, id: 'work-agent', cwd: project }, message, new AbortController().signal, () => {});
  assert.equal(await run('codex', 'work'), 'Codex report');
  assert.equal(await run('antigravity', 'work'), 'Agy report');
  await assert.rejects(run('codex', 'truncated'));
  await assert.rejects(run('claude', 'wrong'));
});
