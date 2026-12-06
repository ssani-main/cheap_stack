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
// Exit codes: 0 ok, 1 call failed (agy error, timeout, agy missing), 2 bad usage, 4 wrong model detected,
// 5 turn cut short by a blocked command
// Self-test (no agy needed): node ask-gemini.js --selftest
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');

const NEON = ['low', 'medium', 'high', 'xhigh'].map(x => `gemini-4-neon-${x}`);
const BRAIN = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
// Commands Gemini may run without approval. agy matches by the start of the command line, so options are not
// restricted: commands that can run other programs or write files through an option are left out (git ls-remote
// --upload-pack, rg --pre, sort -o, uniq's output file). curl stays because research needs it; it could write a file
// with -o, which the preamble forbids. In headless plan mode any other command is denied, and a denial ends Gemini's
// turn, so the preamble tells it the rules first.
const ALLOWED = ['curl', 'grep', 'head', 'tail', 'wc', 'cut', 'jq', 'cat', 'ls', 'echo'];
const PREAMBLE =
  '[Caller note: you are being consulted by another AI agent (Claude) through a headless script. Nobody can approve ' +
  'plans or commands, so do not write an implementation plan or ask for approval: do the research and answer directly. ' +
  `You may use search_web, read files, and run ONLY these commands: ${ALLOWED.join(', ')} (curl for GET requests only; ` +
  'never upload, POST or write files). Each command line must START with one of those words: no shell loops ' +
  '(for/while), no subshells, no variables. Pipes between allowed commands are fine; to fetch several URLs, make ' +
  'several separate calls. Any other command is denied and ends your turn. Do not modify files. Cite source URLs ' +
  'for factual claims.]\n\n';

// Options come first; the first word that isn't an option starts the prompt, so "what does -d do" stays a prompt.
// Returns { error } on bad usage instead of throwing.
function parseArgs(argv) {
  const a = { model: process.env.ASK_GEMINI_MODEL || 'gemini-4-neon-high', conv: '', dir: process.cwd(), timeout: 300, rest: [] };
  let i = 0;
  for (; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--') { i++; break; }
    if (v === '-h' || v === '--help') { a.help = true; continue; }
    if (!['-m', '-c', '-d', '-t'].includes(v)) break;
    const val = argv[++i];
    if (val === undefined) return { error: `${v} needs a value` };
    if (v === '-m') a.model = val;
    else if (v === '-c') a.conv = val;
    else if (v === '-d') a.dir = val.replace(/^~(?=$|[\\/])/, os.homedir());
    else a.timeout = /^\d+$/.test(val) ? parseInt(val, 10) : NaN;
  }
  a.rest = argv.slice(i);
  if (!(a.timeout > 0)) return { error: '-t needs a whole number of seconds above 0' };
  if (a.conv && !/^[0-9a-f-]{8,64}$/i.test(a.conv)) return { error: `-c '${a.conv}' doesn't look like a conversation ID` };
  return a;
}

// Which models answered the latest turn, from the per-step "model" field in Gemini's own log. Only the steps after the
// last user message count, so a conversation that used another Neon level earlier still passes.
function checkModel(conv, want, brain = BRAIN) {
  let lines;
  try { lines = fs.readFileSync(path.join(brain, conv, '.system_generated', 'logs', 'transcript.jsonl'), 'utf8').split('\n'); }
  catch (e) { return { ok: false, note: `could not read Gemini's log (${e.code || e.message})` }; }
  const steps = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    try { steps.push(JSON.parse(l)); } catch { /* skip */ }
  }
  let start = 0;
  steps.forEach((s, i) => { if (s.type === 'USER_INPUT') start = i + 1; });
  const seen = {};
  for (const s of steps.slice(start)) if (s.model) seen[s.model] = (seen[s.model] || 0) + 1;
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
  write([null, 'gemini-4-neon-low', null, 'gemini-4-neon-high']);
  assert(checkModel('abc', 'gemini-4-neon-high', tmp).ok, 'only the latest turn counts');
  write([null]);
  assert(!checkModel('abc', 'gemini-4-neon-high', tmp).ok, 'no model recorded fails the check');
  assert(!checkModel('missing', 'gemini-4-neon-high', tmp).ok, 'missing log fails the check');
  assert.deepStrictEqual(lastJson('[agy] note\n{"status":"SUCCESS"}\n'), { status: 'SUCCESS' });
  assert.strictEqual(lastJson('no json'), null);
  const a = parseArgs(['-m', 'gemini-4-neon-low', '-c', '2b57b458-6e1c', '-t', '60', 'hello', 'there']);
  assert(a.model === 'gemini-4-neon-low' && a.conv === '2b57b458-6e1c' && a.timeout === 60 && a.rest.join(' ') === 'hello there');
  assert.strictEqual(parseArgs(['what', 'does', '-d', 'do']).rest.join(' '), 'what does -d do', 'options stop at the prompt');
  assert(parseArgs(['-d']).error && parseArgs(['-t', 'abc', 'x']).error && parseArgs(['-t', '0', 'x']).error, 'bad values');
  assert(parseArgs(['-c', '--settings', 'x']).error, '-c must look like an ID');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('selftest ok');
}

function main() {
  if (process.argv[2] === '--selftest') { selftest(); return 0; }
  const a = parseArgs(process.argv.slice(2));
  if (a.help) {
    const lines = fs.readFileSync(__filename, 'utf8').split('\n').slice(1);
    const header = lines.slice(0, lines.findIndex(l => !l.startsWith('//')));
    console.log(header.map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
    return 0;
  }
  if (a.error) { console.error(`ask-gemini: ${a.error} (see --help)`); return 2; }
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
    return 1;
  }
  const data = lastJson(r.stdout);
  if (!data) {
    console.error(`ask-gemini: no JSON result from agy (exit ${r.status})`);
    console.error(String(r.stderr || r.stdout).trim().slice(-2000));
    return 1;
  }
  const conv = data.conversation_id || '-';
  if (data.status !== 'SUCCESS') {
    console.error(`ask-gemini: Gemini call failed: ${String(data.error || 'unknown error').split('\n')[0]}`);
    if (data.response) console.log('--- partial reply ---\n' + data.response.trimEnd());
    console.error(`[gemini conversation: ${conv}]`);
    return 1;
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
