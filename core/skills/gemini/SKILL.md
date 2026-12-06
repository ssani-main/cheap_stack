---
name: gemini
description: Talk to Google's Gemini 4 Neon through the Antigravity CLI (agy) with the ask-gemini tool. Use when the user says "ask Gemini", "check with Gemini", "get Gemini's opinion", or wants a second opinion from another model on a design, a bug diagnosis, a code review or a plan. Also use after doing any substantial web research yourself, to have Gemini check it for gaps. Also use to continue an earlier Gemini conversation by its ID.
---

<!-- part of cheap_stack -->

# Talking to Gemini

`node ~/.claude/cheap_stack/tools/ask-gemini.js` sends a message to Gemini 4 Neon through the Antigravity CLI (`agy`)
and prints the reply, then a footer:

    [gemini conversation: <id> · model verified: gemini-4-neon-high on all 9 model steps · <n> tokens · <s>s]

**Only Gemini 4 Neon.** The tool accepts only `gemini-4-neon-{low,medium,high,xhigh}`. After every call it reads
Gemini's own log (the `model` field of each step) to prove which model answered. If the footer says `UNVERIFIED`
(exit 4), don't present the answer as Gemini 4 Neon's; tell the user.

## Research: Claude leads, Gemini looks for gaps

1. **Do the research yourself first.** Use primary sources, give a link for every claim, and say what is uncertain.
   Gemini is not the lead researcher.
2. **Then ask Gemini to look for gaps.** Send it the question and your draft answer, and ask what is missing, outdated
   or wrong. Gemini is good at coverage: in a blind four-question test it found local and official procedures and
   practical extras that Claude missed.
3. **Treat any Gemini number without a link as a guess.** In the same test it stated speed and size figures with no
   source, and once cited a page for a claim the page doesn't make. Before using a Gemini figure or claim, open its
   source yourself. If there is no source, verify it or drop it.
4. **In the final answer, say which points came from Gemini's review** and which of them you verified.

```bash
cat <<'EOF' | node ~/.claude/cheap_stack/tools/ask-gemini.js -
Review this research answer for gaps. Question: <question>
Draft answer: <your answer with links>
List (1) anything important that is missing, (2) anything outdated or wrong, each with a source URL.
Don't rewrite the answer.
EOF
```

## How to call it

```bash
node ~/.claude/cheap_stack/tools/ask-gemini.js "question"                # new conversation
node ~/.claude/cheap_stack/tools/ask-gemini.js -c <id> "follow-up"       # continue the same conversation
node ~/.claude/cheap_stack/tools/ask-gemini.js -d <repo> "question"      # Gemini can read files in that folder
cat <<'EOF' | node ~/.claude/cheap_stack/tools/ask-gemini.js -d <repo> - # long prompts: use stdin
...
EOF
```

Options: `-m <model>` (default `gemini-4-neon-high`; also `-low`, `-medium`, `-xhigh`), `-t <seconds>` (default 300).

- Simple calls take 5–60 s; research calls take 2–5 minutes. Give the Bash call a timeout of at least `-t` + 60
  seconds, or run it in the background.
- Keep the conversation ID from the footer and pass it with `-c` for follow-ups. Gemini keeps the earlier context.
- Gemini's tools are `search_web`, file reading, and `run_command` limited to an allowlist of read commands (curl,
  grep, head, tail, wc, cut, jq, cat, ls, echo). Any other command is denied, and a
  denial **ends Gemini's turn**: the tool prints a WARNING and exits 5. Continue with `-c <id>` and ask it to finish
  without that command.
- Gemini often mentions an `implementation_plan.md` it saved in its own folder. That's harmless; ignore it.
- The user can open any conversation themselves with `agy -r <id>`, but not while a call on it is running.
- On Windows the whole prompt goes on the command line, which is limited to about 30,000 characters.

## Rules

- **Read-only.** The tool always uses plan mode plus the allowlist. Don't work around it (no direct
  `agy --dangerously-skip-permissions`) unless the user explicitly asks in that session.
- **Privacy.** Everything sent goes to Google. Never send secrets, credentials files, `.env` files, keys or passwords.
  Ask before sending code the user doesn't own (client or employer code) unless they already said it's fine.
- **Brief it properly.** Gemini starts with no context. Say what the project is, what you have already concluded or
  ruled out, and the exact question. When you want an independent view, give it the code, not your conclusion.
- **Verify what it says.** Treat the reply like any agent report: check claims against the code or the source before
  acting on them or passing them on as fact.
- **Quota.** Each call uses the user's Antigravity allowance (about 10,000 tokens of overhead per call). `agy usage`
  shows what's left. Don't loop it.

## Errors

The tool exits non-zero with `ask-gemini: <reason>`.
- `agy not found` → the Antigravity CLI isn't installed or isn't on PATH; tell the user.
- `print timeout` → raise `-t` or narrow the question.
- `not a Gemini 4 Neon model` → use one of the four Neon models.
- `Blocked: … looks like it contains a secret` → cheap_stack's secret blocker also runs inside `agy`. Remove the
  secret from what you send. The blocked conversation stays blocked, so start a new one (drop `-c`).
- Exit 2 → bad usage (a missing option value, a `-t` that isn't a whole number, a `-c` that isn't an ID).
- Login or quota errors → tell the user; they fix it in Antigravity (`agy usage`).
