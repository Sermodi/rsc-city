// Folders that you say belong to a project, wherever they are: ~/.rsc-city/folders.json, { "folder": "folder of the project" }.
// For the working copies kept far from their repository, which nobody can ask once they are deleted, and for helpers that work outside it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOME_DIR } from './state.mjs';

const FILE = path.join(HOME_DIR, 'folders.json'), TTL = 2000;
const full = (p) => { const s = typeof p === 'string' ? p.trim().replace(/^~(?=[/\\]|$)/, os.homedir()) : ''; return path.isAbsolute(s) ? path.resolve(s) : ''; };
let rules = [], stamp = '', lookAt = 0;

function read() {
  if (Date.now() < lookAt) return rules;
  lookAt = Date.now() + TTL; // it can be edited while the city is open
  let now = '';
  try { const s = fs.statSync(FILE); now = `${s.mtimeMs} ${s.size}`; } catch { /* there is none */ }
  if (now === stamp) return rules;
  stamp = now;
  if (!now) return (rules = []);
  try {
    const said = JSON.parse(fs.readFileSync(FILE, 'utf8').replace(/^\uFEFF/, ''));
    if (!said || typeof said !== 'object' || Array.isArray(said)) throw new Error('it has to be { "folder": "project" }');
    rules = Object.entries(said).map(([from, to]) => ({ from: full(from), to: full(to) })).filter((r) => r.from && r.to)
      .sort((a, b) => b.from.length - a.from.length); // the most precise one first
  } catch (err) { console.warn(`  ${FILE}: ${err.message}`); } // half written: the ones it had are kept
  return rules;
}

// the folder of the project that you gave it, or null
export function givenProject(cwd) {
  const list = read();
  if (!list.length) return null;
  const dir = path.resolve(cwd), rule = list.find((r) => dir === r.from || dir.startsWith(r.from.endsWith(path.sep) ? r.from : r.from + path.sep));
  if (!rule) return null;
  try { return fs.statSync(rule.to).isDirectory() ? rule.to : null; } catch { return null; } // a typing mistake must not make up a project
}
