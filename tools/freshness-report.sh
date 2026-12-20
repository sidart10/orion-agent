#!/usr/bin/env bash
# Staleness report for the agent-facing docs. Flags:
#   - memory files whose `verify-by:` date has passed
#   - reference docs (docs/architecture, docs/development, docs/design/reference) whose
#     "Last verified against code: **YYYY-MM-DD**" stamp is older than MAX_AGE_DAYS (or missing)
#   - reference docs / AGENTS.md that describe the removed Claude Agent SDK as current
#     (any mention on a line without a removed/ADR-008/Spec 9 qualifier)
# Exit code is 0 either way — this is a report, not a gate.
# Usage: tools/freshness-report.sh   (MAX_AGE_DAYS=90 tools/freshness-report.sh to override)
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

MAX_AGE_DAYS="${MAX_AGE_DAYS:-60}"
MEMORY_DIR="$HOME/.claude/projects/-Users-sid-Desktop-orion-butler/memory"
TODAY=$(date +%F)
CUTOFF=$(date -v-"${MAX_AGE_DAYS}"d +%F 2>/dev/null || date -d "-${MAX_AGE_DAYS} days" +%F)
COUNT=0

echo "# Freshness report — $TODAY (cutoff $CUTOFF, ${MAX_AGE_DAYS} days)"
echo ""
echo "## Memory files with verify-by < today"
for f in "$MEMORY_DIR"/*.md; do
  [ -f "$f" ] || continue
  vb=$(awk '/^[[:space:]]*verify-by:/ {sub(/^[[:space:]]*verify-by:[[:space:]]*/, ""); print; exit}' "$f" 2>/dev/null | tr -d "\"'" | awk '{print $1}')
  [ -z "$vb" ] && continue
  if [[ "$vb" < "$TODAY" ]]; then
    echo "- ${f#"$MEMORY_DIR"/} (verify-by: $vb)"
    COUNT=$((COUNT + 1))
  fi
done

echo ""
echo "## Reference docs last verified before $CUTOFF (or never)"
while IFS= read -r f; do
  lv=$(grep -oE 'Last verified against code: \*\*[0-9]{4}-[0-9]{2}-[0-9]{2}\*\*' "$f" 2>/dev/null | head -1 | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}' || true)
  if [ -z "$lv" ] || [[ "$lv" < "$CUTOFF" ]]; then
    echo "- $f (last verified: ${lv:-never})"
    COUNT=$((COUNT + 1))
  fi
done < <(find docs/architecture docs/development docs/design/reference -name "*.md" -type f 2>/dev/null | sort)

echo ""
echo "## Lines that mention the removed Claude Agent SDK without a removal qualifier"
SDK_HITS=$(grep -nE "Claude Agent SDK|claude-agent-sdk" AGENTS.md \
    $(find docs/architecture docs/development docs/design/reference -name "*.md" -type f 2>/dev/null) 2>/dev/null \
  | grep -viE "remov|ADR-008|Spec 9|absence|no longer|former|legacy|was |pre-Pi|deleted|retired" || true)
if [ -n "$SDK_HITS" ]; then
  while IFS= read -r line; do
    echo "- $line" | cut -c1-200
    COUNT=$((COUNT + 1))
  done <<< "$SDK_HITS"
fi

echo ""
echo "Total stale: $COUNT"
