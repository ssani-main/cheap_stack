#!/bin/bash
# Installs the Antigravity CLI (agy) edition of cheap_stack into ~/.gemini/config/.
# Safe to run again: unchanged files are skipped, changed ones are backed up first.
# Usage: bash antigravity/install.sh [--force]
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
CORE="$(cd "$SRC/../core" && pwd)"
DEST="${ANTIGRAVITY_HOME:-$HOME/.gemini}"
TS="$(date +%Y%m%d-%H%M%S)"
FORCE=""; [ "${1:-}" = "--force" ] && FORCE=1

NODE="$(command -v node || true)"
[ -z "$NODE" ] && [ -x /c/node/node.exe ] && NODE=/c/node/node.exe
[ -z "$NODE" ] && { echo "Node.js 16 or newer is required (the secret-blocking hook and the statusline run on it)."; exit 1; }
"$NODE" -e 'process.exit(+process.versions.node.split(".")[0] >= 16 ? 0 : 1)' || { echo "Node.js 16 or newer is required."; exit 1; }
winpath() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) HOOK_NODE="$(winpath "$NODE")" ;; *) HOOK_NODE="node"; command -v node >/dev/null || HOOK_NODE="$NODE" ;; esac

put() {
  mkdir -p "$(dirname "$2")"
  if [ -f "$2" ] && cmp -s "$1" "$2"; then echo "  same     $2"; return; fi
  if [ -f "$2" ] && [ -z "$FORCE" ] && ! grep -q 'cheap_stack' "$2"; then
    echo "  SKIP     $2 exists and is not from cheap_stack (move it away, or run with --force)"; return
  fi
  [ -f "$2" ] && cp "$2" "$2.bak-$TS" && echo "  backup   $2.bak-$TS"
  cp "$1" "$2" && echo "  install  $2"
}

echo "Installing cheap_stack (Antigravity edition) into $DEST"
for d in "$SRC"/skills/*/; do
  s="$(basename "$d")"
  put "$d/SKILL.md" "$DEST/config/skills/$s/SKILL.md"
done

put "$SRC/tools/agy-statusline.js" "$DEST/config/tools/agy-statusline.js"
put "$SRC/tools/agy-statusline.cmd" "$DEST/config/tools/agy-statusline.cmd"
chmod +x "$DEST/config/tools/agy-statusline.js" 2>/dev/null || true

# An empty GEMINI.md counts as missing, so the template still gets installed.
[ -f "$DEST/GEMINI.md" ] && [ ! -s "$DEST/GEMINI.md" ] && rm "$DEST/GEMINI.md" && echo "  remove   $DEST/GEMINI.md (was empty)"
if [ ! -f "$DEST/GEMINI.md" ]; then
  put "$SRC/templates/GEMINI.md" "$DEST/GEMINI.md"
else
  echo "  keep     $DEST/GEMINI.md (already exists; template at $SRC/templates/GEMINI.md)"
fi

# The same secret blocker as the Claude Code edition. agy runs it as a PreInvocation hook (see core/hooks/).
put "$CORE/hooks/block-secrets-in-prompt.js" "$DEST/config/hooks/block-secrets-in-prompt.js"
echo "Registering the secret-blocking hook in $DEST/config/hooks.json"
"$NODE" - "$(winpath "$DEST/config")" "$HOOK_NODE" "$TS" <<'JS'
const fs = require('fs'), path = require('path');
const [dir, node, ts] = process.argv.slice(2);
const file = path.join(dir, 'hooks.json');
const q = p => (/\s/.test(p) ? `"${p}"` : p);
const cmd = `${q(node.replace(/\\/g, '/'))} ${q(path.join(dir, 'hooks', 'block-secrets-in-prompt.js').replace(/\\/g, '/'))}`;
const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/^﻿/, '').trim() : '';
let h;
try {
  h = JSON.parse(raw || '{}');
  if (!h || typeof h !== 'object' || Array.isArray(h)) throw new Error('it must hold a JSON object');
} catch (e) {
  console.error(`  ERROR    ${file} is not plain JSON (${e.message}). Fix it, or add this by hand:`);
  console.error(`           "cheap-stack-secrets": { "PreInvocation": [ { "type": "command", "command": ${JSON.stringify(cmd)}, "timeout": 10 } ] }`);
  process.exit(1);
}
const want = { PreInvocation: [{ type: 'command', command: cmd, timeout: 10 }] };
if (JSON.stringify(h['cheap-stack-secrets']) === JSON.stringify(want)) { console.log('  same     hook already registered'); process.exit(0); }
if (fs.existsSync(file)) { fs.copyFileSync(file, `${file}.bak-${ts}`); console.log(`  backup   ${file}.bak-${ts}`); }
h['cheap-stack-secrets'] = want;
fs.writeFileSync(file, JSON.stringify(h, null, 2) + '\n');
console.log(`  install  hook: ${cmd}`);
JS
"$NODE" "$DEST/config/hooks/block-secrets-in-prompt.js" --selftest

echo
echo "Done. Start a new Antigravity CLI (agy) session to load the skills and the hook."
echo "Optional live quota statusline:"
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    echo "  /statusline $(cygpath -w "$DEST/config/tools/agy-statusline.cmd")"
    ;;
  *)
    echo "  /statusline $DEST/config/tools/agy-statusline.js"
    ;;
esac
