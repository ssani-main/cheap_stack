---
name: wrap
description: Use when the user says "update whats necessary" (any spelling), "take notes", "so we can continue tomorrow / at home / next time", "lets stop here", or before /clear, to save the session state; and when they ask "what did we do yesterday / last time", "do you remember", "where did we leave off", "go back to where we left off", to resume it.
---

# Wrap

Save and resume work in the places the cheap_stack profile names under "Session notes". Never create a new notes file just
for wrap. No profile: use the project's existing notes (NOTES.md, project memory, a local CLAUDE.local.md), and mention once
that `/cheap-setup` can set this up. No notes place at all: say the block is not saved, and offer to start a
`CLAUDE.local.md`. Never write session state into a tracked, shared file (a committed CLAUDE.md, a README) without asking.

## Save ("update whats necessary", "take notes")

Often said mid-work. Do the steps, then carry on with whatever else the same prompt asks.

1. **Time**, only when the profile's "Time tracking" names a command for this project. Log each block not yet logged.
   Start = the time taken when this block began, never earlier than the last logged end. Skip time the user was away
   (separate blocks). Look at what is already logged first, because the tool may have no overlap check, so the same
   minutes are never logged twice. Check the tool confirmed the entry.
2. **Notes, edit-only, in the places from the profile.** Status icon ✅ done, ▶ in progress, ⏸ paused. Write the state line
   the profile asks for (for example branch + commit, pushed or not, deployed where, who was told) and point to the START
   HERE file. New note file only for a new work item. Edit in place with the Edit tool, never truncate-and-rewrite.
   Systems the profile lists as read-only get no updates: draft the text in chat for the user to post.
   Rule sections ("Hard rules", CLAUDE.md) get only lessons that will still hold in 6 months and change a future decision.
   If a script, hook or check could enforce it, propose that instead of adding text.
3. **Running things:** list background shells, local stacks, browser sessions and subagents. Stop them only when the prompt
   says shut down, kill or close everything, or done for today / going home. "Lets stop here" means stop working, not kill
   processes. Never kill a shell running a remote deploy, import or database write: list it and ask.
4. **Git:** show branch and status. Commit or push only when the same prompt asks, and then by the project's own rules.
5. **Reply** with a resume block in chat, not in a file:
   ```
   Done:    <what changed this block>
   State:   <the profile's state line, e.g. branch/commit; pushed? deployed where? who was told?>
   Running: <what is still running, or nothing>
   Next:    <first step next time>
   Notes:   <file paths updated>
   Time:    <entries logged, or "not tracked">
   ```
6. **Gemini walkthrough**, only when the profile's "Session notes" says `Gemini walkthrough: yes` or the prompt asks for
   it, and only when the `gemini` skill is installed. If that line names exceptions (`yes, except <projects>`) and the
   session worked on one of them, skip it without asking and write `Walkthrough: skipped (<project>, per profile)`;
   the quota line below still comes. Gemini 4 Neon reads the whole session log and explains it in
   detail, so the user gets an account from a second model, not Claude's own summary. Run it before writing the reply.
   The log goes to Google: if the session touched someone else's code or data and the user hasn't said that's fine, ask
   first. Run these lines as they are, unindented, with a 600000 ms Bash timeout:

```bash
set -o pipefail; D=~/.claude/cheap_stack/tmp/walkthrough-$(date +%s); mkdir -p "$D"; trap 'rm -rf "$D"' EXIT
node ~/.claude/cheap_stack/tools/session_digest.js | bash ~/.claude/cheap_stack/tools/mask_secrets.sh > "$D/session.md" &&
[ -s "$D/session.md" ] && cat <<'EOF' | node ~/.claude/cheap_stack/tools/ask-gemini.js -t 480 -d "$D" -
session.md in this folder is the log of a Claude Code session (user prompts, Claude's replies, tool calls, shortened
tool results; times in UTC). Explain to the user, in detail and in <reply language from the profile>, everything
that was done since the session began: per request, what they asked, what Claude did step by step and why, what
came out, which files, commits or systems changed, and what is still open or risky. Simple version first, then the
technical detail. Use only what the log shows; say where it is cut short or unclear. Don't invent steps.
EOF
```

   **Reply order:** the resume block from step 5, Gemini's explanation in full, a short "Checked:" line with anything it
   got wrong or left out (you were there; correct it, don't hide it), then `Ask Gemini more: agy -r <conversation id>`.
   If the footer says UNVERIFIED, the digest failed or the call failed, say so; the save above still counts.
   Whenever this step applied (also when it was skipped by an exception, the user declined, or the call failed), run `agy usage` and
   end the wrap part of the reply with the Gemini rows only, reset times in local time
   (`date -d <iso> '+%a %d %b %H:%M'`), e.g.
   `Gemini:  95% of weekly left (resets Sun 13 Dec 14:57) · 99% of 5-hour left (resets 16:16)`.
   If `agy usage` fails, write `Gemini:  quota unknown (<error>)`. Then carry on with the rest of the prompt.

## Resume ("what did we do yesterday?")

1. If the profile tracks time for this project, take the start time (`date +%H:%M`) first.
2. Read the notes from the profile's places (project memory is usually already loaded), then the matching START HERE notes.
3. Check the claims that matter against git, not the notes alone: `git fetch`, then `git log --oneline --since=<date>`,
   `git status`, and for "pushed" items `git branch -r --contains <sha>`. If pushes are squashed or rebased, a missing SHA
   is not proof it wasn't pushed: compare the commit subject or the diff on the remote branch. Never re-push to "fix" it.
4. Reply: where we stopped, what is verified vs still open, the next step. Several open items: list them by number and let
   the user pick. Don't redo finished work.
