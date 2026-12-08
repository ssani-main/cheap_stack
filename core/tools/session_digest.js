#!/usr/bin/env node
// Part of cheap_stack. Turns a Claude Code session transcript into a readable log (prompts, replies, tool calls,
// shortened tool results) so the wrap skill can hand it to Gemini for a walkthrough. Runs locally.
// Any block that looks like it holds a secret is withheld (reuses the secret hook's detector); pipe the output through
// mask_secrets.sh as a second layer before anything leaves the machine.
// Usage: node session_digest.js [--session <id>] [--out <file>]   (default: $CLAUDE_CODE_SESSION_ID, stdout)
//        node session_digest.js --selftest
const fs = require('fs'), path = require('path'), os = require('os');
const hookFile = [path.join(__dirname, '..', '..', 'hooks'), path.join(__dirname, '..', 'hooks'), path.join(os.homedir(), '.claude', 'hooks')]
  .map(d => path.join(d, 'block-secrets-in-prompt.js')).find(f => fs.existsSync(f));
if (!hookFile) { console.error('block-secrets-in-prompt.js not found. Run install.sh from the cheap_stack repo first.'); process.exit(1); }
const { findSecret } = require(hookFile);

const cut = (s, n) => (s.length > n ? s.slice(0, n) + ` [… ${s.length - n} more chars]` : s);
const clean = s => String(s).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
const WITHHELD = '[withheld: looked like it held a secret]';
// Check the whole text before cutting it: a cut can split a secret so the detector no longer sees it.
const safeCut = (s, n = Infinity) => (findSecret(s) ? WITHHELD : cut(s, n));
const text = c => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => (x.type === 'text' ? x.text : '')).join('\n') : '');

// Tool-text limits. Above MAX_CHARS the log is rebuilt with SHORT: tool output is most of a long session's size, so
// prompts and Claude's replies stay whole and only tool details shrink.
const FULL = { what: 600, old: 400, neu: 1200, write: 1500, result: 800 };
const SHORT = { what: 200, old: 150, neu: 300, write: 300, result: 150 };
const MAX_CHARS = 300000;

function toolCall(u, L) {
  const i = u.input || {};
  // Raw string values, not JSON: JSON escapes quotes (password=\"…\"), which the detector would miss.
  if (findSecret(Object.values(i).filter(v => typeof v === 'string').join('\n'))) return `[tool ${u.name}] ${WITHHELD}`;
  const what = i.command || i.file_path || i.pattern || i.prompt || i.query || i.url || JSON.stringify(i);
  const body = i.new_string != null ? `\n  - old: ${cut(i.old_string || '', L.old)}\n  + new: ${cut(i.new_string, L.neu)}`
    : i.content != null ? `\n${cut(i.content, L.write)}` : '';
  return `[tool ${u.name}]${i.description ? ` ${i.description}:` : ''} ${cut(String(what), L.what)}${body}`;
}

function digest(records, L = FULL) {
  const out = [];
  for (const r of records) {
    if (r.isSidechain || r.isMeta || !r.message || !['user', 'assistant'].includes(r.type)) continue;
    const t = (r.timestamp || '').slice(0, 16).replace('T', ' ') + ' UTC';
    const c = r.message.content;
    const blocks = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [];
    for (const b of blocks) {
      if (b.type === 'text' && r.type === 'user') {
        const p = clean(b.text);
        const who = r.isCompactSummary ? 'SESSION SUMMARY (written when the context was compacted, not a user request)' : 'USER';
        if (p && !p.startsWith('<command-') && !p.startsWith('<local-command')) out.push(`\n## ${t} ${who}\n${safeCut(p, 4000)}`);
      } else if (b.type === 'text' && String(b.text || '').trim()) out.push(`\n## ${t} CLAUDE\n${safeCut(b.text.trim())}`);
      else if (b.type === 'tool_use') out.push(toolCall(b, L));
      else if (b.type === 'tool_result') out.push(`[result${b.is_error ? ' ERROR' : ''}] ${safeCut(clean(text(b.content)), L.result)}`);
    }
  }
  const d = out.join('\n') + '\n';
  if (L === FULL && d.length > MAX_CHARS) {
    return `[Note: long session. Tool calls and results are cut shorter than usual (results to ${SHORT.result} chars) ` +
      'to keep this log readable; prompts and replies are complete.]\n' + digest(records, SHORT);
  }
  return d;
}

if (process.argv.includes('--selftest')) {
  const recs = [
    { type: 'user', message: { content: 'pull cheap_stack<system-reminder>noise</system-reminder>' }, timestamp: '2026-12-08T10:00:00Z' },
    { type: 'user', isMeta: true, message: { content: 'skill body' } },
    { type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'subagent chatter' }] } },
    { type: 'assistant', message: { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'Pulled.' },
      { type: 'tool_use', name: 'Bash', input: { command: 'git pull', description: 'Pull' } },
      { type: 'tool_use', name: 'Edit', input: { file_path: 'a.md', old_string: 'foo', new_string: 'bar' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'x'.repeat(900) }] } },
    { type: 'user', message: { content: 'my password: Hunter2Hunter2!' } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }, { type: 'text', text: '<system-reminder>noise2</system-reminder>' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'x'.repeat(795) + ' mysql://root:s3cr3tpw@db' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'X', input: { body: 'password="Abc123xyz"' } }] } },
    { type: 'user', isCompactSummary: true, message: { content: 'This session is being continued' } },
  ];
  const d = digest(recs);
  const want = ['## 2026-12-08 10:00 UTC USER\npull cheap_stack', 'CLAUDE\nPulled.', '[tool Bash] Pull: git pull', '[tool Edit] a.md\n  - old: foo\n  + new: bar','[… 100 more chars]', '[withheld', '[tool X] [withheld', 'SESSION SUMMARY'];
  for (const w of want) if (!d.includes(w)) { console.log(`FAIL: missing ${JSON.stringify(w)}\n${d}`); process.exit(1); }
  for (const bad of ['noise', 'skill body', 'subagent chatter', 'Hunter2', 's3cr3t', 'Abc123']) if (d.includes(bad)) { console.log(`FAIL: leaked ${bad}`); process.exit(1); }
  // Long session: results shrink, the user's prompt stays whole.
  const long = [{ type: 'user', message: { content: 'p'.repeat(3000) } },
    ...Array.from({ length: 500 }, () => ({ type: 'user', message: { content: [{ type: 'tool_result', content: 'r'.repeat(1000) }] } }))];
  const dl = digest(long);
  if (!dl.startsWith('[Note: long session') || !dl.includes('p'.repeat(3000)) || dl.includes('r'.repeat(151)) || dl.length > MAX_CHARS) {
    console.log(`FAIL: long-session shrink (${dl.length} chars)`); process.exit(1);
  }
  console.log('selftest ok'); process.exit(0);
}

const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const id = arg('--session') || process.env.CLAUDE_CODE_SESSION_ID;
if (!id) { console.error('No session id: pass --session <id> (Claude Code sets CLAUDE_CODE_SESSION_ID).'); process.exit(2); }
const root = path.join(os.homedir(), '.claude', 'projects');
const file = fs.readdirSync(root).map(d => path.join(root, d, `${id}.jsonl`)).find(f => fs.existsSync(f));
if (!file) { console.error(`No transcript for session ${id} under ${root}`); process.exit(1); }
const records = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
const d = digest(records);
const outFile = arg('--out');
if (outFile) { fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, d); console.log(`${outFile}: ${d.length} chars`); }
else process.stdout.write(d);
