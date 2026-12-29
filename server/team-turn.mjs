// A team needs the answer to a particular turn. A terminal inbox cannot
// guarantee that, so leave open windows alone and resume only idle sessions.
import { isRunning, send } from './agents.mjs';
import { onItsWay, wayTo } from './windows.mjs';

export const occupied = ({ id }) => isRunning(id) || onItsWay(id);

export async function teamTurn(agent, prompt, signal, progress) {
  signal.throwIfAborted();
  const route = await wayTo(agent.provider, agent.id, 0);
  signal.throwIfAborted();
  if (route || occupied(agent)) throw Object.assign(new Error('busy'), { code: 'busy' });
  return new Promise((resolve, reject) => {
    let child, escalation, session, reply = '', complete = false, failed = false, exited = false;
    function interrupt() {
      if (!child || escalation || child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGINT');
      escalation = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 3000);
      escalation.unref();
    }
    function receive(event) {
      switch (event.type) {
        case 'init':
          session = event.sessionId;
          if (session !== agent.id) { failed = true; interrupt(); }
          break;
        case 'tool': progress(event.text); break;
        case 'text': reply = event.text; break;
        case 'error': failed = true; break;
        case 'done': complete = event.ok; if (!complete) failed = true; break;
        case 'end': exited = event.code === 0; break;
      }
    }
    function finish() {
      signal.removeEventListener('abort', interrupt);
      clearTimeout(escalation);
      if (signal.aborted || failed || !exited || !complete || session !== agent.id || !reply) reject(new Error('provider'));
      else resolve(reply);
    }
    signal.addEventListener('abort', interrupt, { once: true });
    try {
      child = send({ provider: agent.provider, id: agent.id, cwd: agent.cwd, mode: agent.mode, text: prompt, fresh: false }, receive, finish);
    } catch (err) {
      signal.removeEventListener('abort', interrupt);
      reject(err);
    }
  });
}
