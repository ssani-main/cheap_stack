#!/usr/bin/env node
// Part of cheap_stack. ask-gemini: lets Claude Code consult Gemini 4 Neon through the Antigravity CLI (agy).
// Read-only by design: agy runs in plan mode with a short allowlist of fetch/read commands, so Gemini can search the
// web, fetch pages and read files, but not edit anything. Only Gemini 4 Neon models are accepted, and after every
// call the script reads Gemini's own log to prove which model actually answered.
//
// Usage:
//   node ask-gemini.js "question"                  new conversation
//   node ask-gemini.js -c <conversation-id> "..."   continue a conversation
//   node ask-gemini.js -d ~/some/repo "..."         let Gemini read that folder
//   echo "long prompt" | node ask-gemini.js -       prompt from stdin
// Options: -m MODEL (default gemini-4-neon-high), -t SECONDS (default 300)
// Exit codes: 0 ok, 1 call failed, 2 bad usage, 4 wrong model detected, 5 turn cut short by a blocked command
// Self-test (no agy needed): node ask-gemini.js --selftest
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');

const NEON = ['low', 'medium', 'high', 'xhigh'].map(x => `gemini-4-neon-${x}`);
const BRAIN = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
// Commands Gemini may run without approval. In headless plan mode any other command is denied, and a denial ends
// Gemini's turn, so the preamble tells it the rules first.
const ALLOWED = ['curl', 'git ls-remote', 'grep', 'rg', 'head', 'tail', 'sort', 'uniq', 'wc', 'cut', 'jq', 'cat', 'ls', 'echo'];
const PREAMBLE =
  '[Caller note: you are being consulted by another AI agent (Claude) through a headless script. Nobody can approve ' +
  'plans or commands, so do not write an implementation plan or ask for approval: do the research and answer directly. ' +
  `You may use search_web, read files, and run ONLY these commands: ${ALLOWED.join(', ')} (curl for GET requests only; ` +
  'never upload, POST or write files). Each command line must START with one of those words: no shell loops ' +
  '(for/while), no subshells, no variables. Pipes between allowed commands are fine; to fetch several URLs, make ' +
  'several separate calls. Any other command is denied and ends your turn. Do not modify files. Cite source URLs ' +
  'for factual claims.]\n\n';

function parseArgs(argv) {
  const a = { model: process.env.ASK_GEMINI_MODEL || 'gemini-4-neon-high', conv: '', dir: process.cwd(), timeout: 300, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === '-m') a.model = argv[++i];
    else if (v === '-c') a.conv = argv[++i];
    else if (v === '-d') a.dir = argv[++i].replace(/^~(?=$|\/)/, os.homedir());
    else if (v === '-t') a.timeout = parseInt(argv[++i], 10);
    else if (v === '-h' || v === '--help') a.help = true;
    else a.rest.push(v);
  }
  return a;
}

// Which models answered, from the per-step "model" field in Gemini's own log.
function checkModel(conv, want, brain = BRAIN) {
  let lines;
  try { lines = fs.readFileSync(path.join(brain, conv, '.system_generated', 'logs', 'transcript.jsonl'), 'utf8').split('\n'); }
  catch (e) { return { ok: false, note: `could not read Gemini's log (${e.code || e.message})` }; }
  const seen = {};
  for (const l of lines) {
    if (!l.trim()) continue;
    try { const m = JSON.parse(l).model; if (m) seen[m] = (seen[m] || 0) + 1; } catch { /* skip */ }
  }
  const names = Object.keys(seen);
  if (!names.length) return { ok: false, note: "no model recorded in Gemini's log" };
  if (names.length !== 1 || names[0] !== want) return { ok: false, note: 'models in log: ' + names.map(m => `${m}x${seen[m]}`).join(', ') };
  return { ok: true, note: `${want} on all ${seen[want]} model steps` };
}

// agy prints its JSON result as the last JSON line of stdout.
function lastJson(stdout) {
  const lines = String(stdout || '').trim().split('\n').reverse();
  for (const l of lines) if (l.startsWith('{')) { try { return JSON.parse(l); } catch { /* keep looking */ } }
  return null;
}

function selftest() {
  const assert = require('assert');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-gemini-selftest-'));
  const logDir = path.join(tmp, 'abc', '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const write = models => fs.writeFileSync(path.join(logDir, 'transcript.jsonl'),
    models.map(m => JSON.stringify(m ? { type: 'PLANNER_RESPONSE', model: m } : { type: 'USER_INPUT' })).join('\n'));
  write([null, 'gemini-4-neon-high', 'gemini-4-neon-high']);
  assert(checkModel('abc', 'gemini-4-neon-high', tmp).ok, 'all steps on the wanted model');
  write([null, 'gemini-4-neon-high', 'gemini-4-carbon-high']);
  assert(!checkModel('abc', 'gemini-4-neon-high', tmp).ok, 'a step on another model fails the check');
  write([null]);
  assert(!checkModel('abc', 'gemini-4-neon-high', tmp).ok, 'no model recorded fails the check');
  assert(!checkModel('missing', 'gemini-4-neon-high', tmp).ok, 'missing log fails the check');
  assert.deepStrictEqual(lastJson('[agy] note\n{"status":"SUCCESS"}\n'), { status: 'SUCCESS' });
  assert.strictEqual(lastJson('no json'), null);
  const a = parseArgs(['-m', 'gemini-4-neon-low', '-c', 'id1', '-t', '60', 'hello', 'there']);
  assert(a.model === 'gemini-4-neon-low' && a.conv === 'id1' && a.timeout === 60 && a.rest.join(' ') === 'hello there');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('selftest ok');
}

function main() {
  if (process.argv[2] === '--selftest') { selftest(); return 0; }
  const a = parseArgs(process.argv.slice(2));
  if (a.help) { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 15).map(l => l.replace(/^\/\/ ?/, '')).join('\n')); return 0; }
  if (!NEON.includes(a.model)) { console.error(`ask-gemini: '${a.model}' is not a Gemini 4 Neon model; use one of: ${NEON.join(', ')}`); return 2; }
  const prompt = (!a.rest.length || (a.rest.length === 1 && a.rest[0] === '-')) ? fs.readFileSync(0, 'utf8') : a.rest.join(' ');
  if (!prompt.trim()) { console.error('ask-gemini: empty prompt'); return 2; }
  if (!fs.existsSync(a.dir) || !fs.statSync(a.dir).isDirectory()) { console.error(`ask-gemini: no such folder: ${a.dir}`); return 2; }

  const settings = { permissions: { allow: ALLOWED.map(c => `command(${c})`) } };
  const args = ['--print', PREAMBLE + prompt, '--mode', 'plan', '--model', a.model, '--output-format', 'json',
    '--print-timeout', `${a.timeout}s`, '--settings', JSON.stringify(settings)];
  if (a.conv) args.push('--conversation', a.conv);
  const r = spawnSync('agy', args, { cwd: a.dir, encoding: 'utf8', input: '', timeout: (a.timeout + 60) * 1000, maxBuffer: 64 << 20 });
  if (r.error) {
    console.error(r.error.code === 'ENOENT' ? 'ask-gemini: agy not found in PATH (install the Antigravity CLI)'
      : r.error.code === 'ETIMEDOUT' ? `ask-gemini: agy did not exit within ${a.timeout + 60}s` : `ask-gemini: ${r.error.message}`);
    return r.error.code === 'ETIMEDOUT' ? 124 : 127;
  }
  const data = lastJson(r.stdout);
  if (!data) {
    console.error(`ask-gemini: no JSON result from agy (exit ${r.status})`);
    console.error(String(r.stderr || r.stdout).trim().slice(-2000));
    return r.status || 1;
  }
  const conv = data.conversation_id || '-';
  if (data.status !== 'SUCCESS') {
    console.error(`ask-gemini: Gemini call failed: ${String(data.error || 'unknown error').split('\n')[0]}`);
    if (data.response) console.log('--- partial reply ---\n' + data.response.trimEnd());
    console.error(`[gemini conversation: ${conv}]`);
    return r.status || 1;
  }
  const model = checkModel(conv, a.model);
  const denied = data.denied_actions || [];
  const u = data.usage || {};
  console.log(String(data.response || '').trimEnd());
  if (denied.length) console.log(`\nWARNING: Gemini's turn was cut short: a blocked action ended it (${JSON.stringify(denied)}). ` +
    'The reply above may be unfinished; continue with -c and ask it to finish without that action.');
  if (!model.ok) console.log(`\nWARNING: model check FAILED: ${model.note}. Do not treat this as a Gemini 4 Neon answer.`);
  console.log(`\n[gemini conversation: ${conv} · model ${model.ok ? 'verified' : 'UNVERIFIED'}: ${model.note} · ` +
    `${u.total_tokens ?? '?'} tokens · ${Math.round(data.duration_seconds || 0)}s]`);
  return !model.ok ? 4 : denied.length ? 5 : 0;
}

process.exitCode = main();
