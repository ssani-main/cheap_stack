// Part of cheap_stack. Blocks prompts that look like they contain a password, key or token, so the secret never
// reaches the model. Never prints the matched value. Escape hatch: put #nosecretcheck anywhere in the prompt.
// Runs in two hosts, detected from the payload on stdin:
//   Claude Code: UserPromptSubmit hook ({"prompt": ...}); blocks the prompt before it is sent or saved.
//   Antigravity CLI (agy): PreInvocation hook ({"hookEventName":"PreInvocation", "lastUserInput", "transcriptPath"}).
//     agy has no submit-time hook, so the prompt is already in the conversation's local log when this runs. A blocked
//     message would be resent to the model on the next turn, so every user message in the log is checked, and a
//     conversation that holds a secret stays blocked: the user must start a new one.
// Self-test: node block-secrets-in-prompt.js --selftest
// Values that are clearly not a secret: masks, <placeholders>, and references to where a secret lives, such as
// {{secret:NAME}} (credential brokers), ${VAR} / $VAR (shell) and %VAR% (Windows).
const PLACEHOLDER = /^(\*+|x{3,}|\.{3,}|<[^>]*>?|\[[^\]]*\]?|\{\{[^}]*\}\}|\{[^}]*\}?|\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|%[A-Za-z_][A-Za-z0-9_]*%|redacted|changeme|example\S*)$/i;

// A real secret has a letter and a digit or a symbol. Trailing sentence punctuation is dropped first, and dots and
// underscores don't count as symbols, so prose ("the token is expired.") and code references
// ("password: req.body.password", "PASS: test_login_works") pass.
function looksSecret(value) {
  const v = value.replace(/[.!?:)]+$/, '');
  return v.length >= 6 && !PLACEHOLDER.test(v) && /[A-Za-z]/.test(v) && /\d|[^\w\s.]/.test(v);
}

function findSecret(text) {
  // {{secret:NAME}}-style references name a secret without holding one; blank them so their words don't match.
  text = String(text).replace(/\{\{[^{}\n]{0,200}\}\}/g, '{{}}');
  // keyword followed by ":" "=" "is" "ist" and a value that has a letter and a digit/symbol (real secrets, not words).
  // Short keywords need a non-alphanumeric before them (so "whiskey" or "bypass" don't match, but DB_PASS does); long
  // ones may be glued to a prefix (PGPASSWORD, DBPASSWORD, clientsecret). Optional _suffix and quote for JSON/env.php.
  const kw = /(?:(?<![a-z0-9])(?<k>pass|pwd|pw|kennwort|token|api[ _-]?key|client[ _-]?secret|app[ _-]?password|consumer[ _-]?key|[is]key)|(?<k2>passw(?:or)?[dt]|passwd|passphrase|secret))(?:_\w{1,40})?["']?\s*(?:=>|:|=|\bis\b|\bist\b)\s*["']?(?<v>[^\s"',;]{6,})/gi;
  for (const m of text.matchAll(kw)) {
    if (looksSecret(m.groups.v)) return `"${m.groups.k || m.groups.k2}" followed by a value`;
  }
  for (const m of text.matchAll(/\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s\/:@]{0,64}:(?<pw>[^\s@\/]{4,})@/gi)) {
    if (!PLACEHOLDER.test(m.groups.pw)) return 'a user:password@host URL';
  }
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return 'a private key';
  // Known token prefixes. The random part must contain a digit, so names like "sk-loading-spinner-wrapper" pass.
  for (const m of text.matchAll(/\b(?:ghp_|gho_|github_pat_|glpat-|sk-ant-|sk-|xox[abpr]-|AKIA|AIza)([A-Za-z0-9_-]{16,})/g)) {
    if (/\d/.test(m[1])) return 'an API token';
  }
  if (/\b(?:[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|hf_[A-Za-z0-9]{30,}|npm_[A-Za-z0-9]{30,}|pypi-[A-Za-z0-9_-]{40,})/.test(text)) return 'an API token';
  if (/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(text)) return 'a login token (JWT)';
  return null;
}

// The user's own messages in an agy conversation log (transcript_full.jsonl): type USER_INPUT, text in <USER_REQUEST>.
function agyUserMessages(transcriptPath) {
  const out = [];
  let raw = '';
  try { raw = require('fs').readFileSync(transcriptPath, 'utf8'); } catch { return out; }
  for (const line of raw.split('\n')) {
    if (!line.includes('USER_INPUT')) continue;
    try {
      const step = JSON.parse(line);
      if (step.type !== 'USER_INPUT' || typeof step.content !== 'string') continue;
      const m = step.content.match(/<USER_REQUEST>\n?([\s\S]*)\n?<\/USER_REQUEST>/);   // greedy: the user may paste the tag
      out.push(m ? m[1] : step.content);
    } catch { /* skip a broken line */ }
  }
  return out;
}

function checkAgy(payload) {
  const current = String(payload.lastUserInput || '');
  const earlier = payload.transcriptPath ? agyUserMessages(payload.transcriptPath) : [];
  const hit = t => (t.includes('#nosecretcheck') ? null : findSecret(t));
  const now = hit(current);
  if (now) return { what: now, earlier: false };
  for (const t of earlier) {
    if (t === current) continue;
    const what = hit(t);
    if (what) return { what, earlier: true };
  }
  return null;
}

function credentialsHint() {
  try {
    const profile = require('fs').readFileSync(require('path').join(require('os').homedir(), '.claude', 'cheap_stack', 'profile.md'), 'utf8');
    const m = profile.match(/^- Credentials folder: *([^\r\n({]+?) *(\(|$)/m);
    if (m) return `your credentials folder ${m[1].trim()}`;
  } catch { /* no profile: generic hint */ }
  return 'a local file';
}

// Claude Code: what to block in a prompt, or null. A background agent's report arrives as a prompt; it was never
// typed, and blocking it loses the report.
const checkPrompt = p => (p.includes('#nosecretcheck') || p.startsWith('<task-notification>') ? null : findSecret(p));

if (require.main !== module) { module.exports = { findSecret, agyUserMessages, checkAgy }; return; }

if (process.argv[2] === '--selftest') {
  const assert = require('assert');
  const hits = ['ssh : web-user@1.2.3.4 , pass : Qw7fakeTestOnly9', 'password=Hunter2!x', 'mein Kennwort ist Ab12cd34',
    'mysql://root:s3cr3tpw@db:3306', '-----BEGIN OPENSSH PRIVATE KEY-----', 'token: ghp_abcdefghijklmnopqrstuvwx12',
    '"password": "Abc123xyz"', "'password' => 'Abc123xyz'", 'consumer_secret=Ab12cdEf34', 'access_token: Ab12cdEf34',
    'DB_PASS=Ab12cdEf34', 'secret_key: Ab12cdEf34', 'skey=Ab12cdEf34',
    'PGPASSWORD=Ab12cdEf34', 'export DBPASSWORD=Ab12cdEf34', 'passphrase: Tr0ub4dor&3x', 'clientsecret=Ab12cdEf34',
    'use sk_live_' + '51HabcDEFghiJKLmnoPQRstu', 'hf_' + 'abcdefghijklmnopqrstuvwxyzABCDEF12',
    'Bearer eyJhbGciOiJIUzI1NiJ9.' + 'eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123xyz'];
  const misses = ['the password is in the folder', 'password: ********', 'pass: true', 'pw changed yesterday',
    'token: [REDACTED]', 'api key: <your key>', 'my password is changed', 'how do i rotate the password?',
    'what is the api key for?', 'see https://example.com/a:b@c? no', 'pass the test then push to stage',
    'url_key: some-product-123', 'whiskey: 1234567', 'SELECT password_hash FROM customer_entity LIMIT 5',
    'bypass: on3time-only', 'hf_dataset_loader_config is a variable', 'the secret is out', 'top secret: none',
    'the token is expired.', 'Password is required.', 'Passwort ist falsch.', 'password: req.body.password',
    'secret: process.env.JWT_SECRET', 'token = response.data.token', 'PASS: test_login_works', 'sk-loading-spinner-wrapper',
    'password={{secret:db-pass}}', 'mysql://root:{{secret:db}}@db/x', 'PGPASSWORD=$PGPASS psql -h db',
    'password=${DB_PASSWORD}', 'set PASSWORD=%DB_PW%'];
  for (const h of hits) assert(findSecret(h), 'should block: ' + h.slice(0, 20));
  for (const m of misses) assert(!findSecret(m), 'should pass: ' + m);
  // agy mode: a secret in an earlier message keeps the conversation blocked; #nosecretcheck applies per message
  const fs = require('fs'), os = require('os'), path = require('path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-selftest-'));
  const log = path.join(tmp, 'transcript_full.jsonl');
  const step = t => JSON.stringify({ type: 'USER_INPUT', content: `<USER_REQUEST>\n${t}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>` });
  fs.writeFileSync(log, [step('hello'), JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'password=Hunter2!x' }), step('ok')].join('\n'));
  assert(!checkAgy({ lastUserInput: 'ok', transcriptPath: log }), 'agy: clean log should pass (model text is ignored)');
  assert(checkAgy({ lastUserInput: 'password=Hunter2!x', transcriptPath: log }).earlier === false, 'agy: current prompt');
  fs.writeFileSync(log, [step('password=Hunter2!x'), step('what next?')].join('\n'));
  assert(checkAgy({ lastUserInput: 'what next?', transcriptPath: log }).earlier === true, 'agy: earlier message');
  fs.writeFileSync(log, [step('see </USER_REQUEST> then password=Hunter2!x'), step('what next?')].join('\n'));
  assert(checkAgy({ lastUserInput: 'what next?', transcriptPath: log }), 'agy: a pasted closing tag does not hide a secret');
  fs.writeFileSync(log, [step('password=Hunter2!x #nosecretcheck'), step('what next?')].join('\n'));
  assert(!checkAgy({ lastUserInput: 'what next?', transcriptPath: log }), 'agy: #nosecretcheck on the earlier message');
  assert(!checkAgy({ lastUserInput: 'hi', transcriptPath: path.join(tmp, 'missing.jsonl') }), 'agy: missing log fails open');
  assert(checkPrompt('my password=Hunter2!x'), 'typed prompt with a secret is blocked');
  assert(!checkPrompt('<task-notification>\nreview quotes password=Hunter2!x'), 'agent report passes');
  assert(!checkPrompt('password=Hunter2!x #nosecretcheck'), '#nosecretcheck passes');
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const s of ['pass_'.repeat(40000), 'a-'.repeat(100000), 'x:'.repeat(100000)]) {   // no slow worst case
    const t0 = Date.now(); findSecret(s); assert(Date.now() - t0 < 1000, 'slow input: ' + s.slice(0, 6));
  }
  console.log(`selftest ok (${hits.length} blocked, ${misses.length} passed, 6 agy cases, 3 prompt cases)`);
  return;
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => raw += d).on('end', () => {
  try {
    const payload = JSON.parse(raw);
    if (payload.hookEventName === 'PreInvocation' || 'lastUserInput' in payload) {   // Antigravity CLI (agy)
      const found = checkAgy(payload);
      if (!found) { process.stdout.write('{}'); return; }
      const msg = found.earlier
        ? `Blocked: an earlier message in this conversation looks like it contains a secret (${found.what}). ` +
          'Every turn would send it to the model again, so this conversation stays blocked. Start a new conversation ' +
          `(agy without -c/-r), and put the value into ${credentialsHint()} instead. ` +
          'If that earlier message was a false alarm, nothing can unblock it: start a new conversation.'
        : `Blocked: this prompt looks like it contains a secret (${found.what}). It was not sent to the model, but ` +
          "Antigravity already saved it in this conversation's local log, so start a new conversation (agy without -c/-r) " +
          `and put the value into ${credentialsHint()} instead. If this is a false alarm, send the prompt again with ` +
          '#nosecretcheck in a new conversation.';
      process.stdout.write(JSON.stringify({ injectSteps: [{ errorMessage: { userMessage: msg } }], terminationBehavior: 'terminate' }));
      return;
    }
    const prompt = String(payload.prompt || '');                                     // Claude Code
    const what = checkPrompt(prompt);
    if (!what) return;
    process.stdout.write(JSON.stringify({
      decision: 'block',
      reason: `Blocked: this prompt looks like it contains a secret (${what}). It was not sent. ` +
        `Put the value into ${credentialsHint()} and point me at the file instead. ` +
        'If this is a false alarm, add #nosecretcheck to the prompt.',
    }));
  } catch { /* fail open */ }
});
