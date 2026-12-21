#!/usr/bin/env bash
# Non-author run of the WIP-48 protections, saved-history and drill suites. Invented inputs only (see WIP-48-PROTECTIONS-INPUTS.md).
# Usage (from this folder): NODE=/path/to/node bash run-protections.sh <path to the WIP tree> <out dir>
# Node >= 20 with the permission model. Each script may read only the files listed in the inputs record.
set -u
NODE="${NODE:-node}"; TREE="$(cd "$1" && pwd)"; OUT="$2"; mkdir -p "$OUT"
"$NODE" --permission --allow-fs-read=. --allow-fs-read="$TREE" --require ./ACC2-r1/offline.cjs SEAM1-r1/scripts/drill-emit-r3.cjs "$TREE" > "$OUT/drill.jsonl" 2> "$OUT/drill.err"; d=$?
echo "drill-emit exit $d, world-paths $(wc -l < "$OUT/drill.jsonl"), stderr bytes $(wc -c < "$OUT/drill.err")"
"$NODE" --permission --allow-fs-read=. --allow-fs-read="$OUT" SEAM1-r1/scripts/invariants-r3.cjs "$OUT/drill.jsonl" wip > "$OUT/invariants.txt" 2>&1; i=$?
echo "invariants-r3 exit $i: $(tail -1 "$OUT/invariants.txt")"
"$NODE" --permission --allow-fs-read=. --allow-fs-read="$OUT" CORE1-r3/checks/invariants-lines-r3.cjs "$OUT/drill.jsonl" wip > "$OUT/invlines.txt" 2>&1
diff <(grep '^INVLINE' baselines/invlines-base.txt | sort) <(grep '^INVLINE' "$OUT/invlines.txt" | sort) > "$OUT/invlines.diff"; p=$?
echo "protections line by line vs baseline: diff exit $p ($(grep -c '^INVLINE .*| PASS$' "$OUT/invlines.txt") PASS lines)"
"$NODE" --permission --allow-fs-read=. --allow-fs-read="$TREE" --require ./REPRO2-r1/offline.cjs CORE1-r1/checks/history-core1.cjs "$TREE" > "$OUT/history.txt" 2>&1; h=$?
echo "history-core1 exit $h"
diff <(grep -E '^(HIST|INPUT) ' baselines/history-base.txt) <(grep -E '^(HIST|INPUT) ' "$OUT/history.txt") > "$OUT/history.diff"; s=$?
echo "saved history vs baseline: diff exit $s ($(grep -cE '^(HIST|INPUT) ' "$OUT/history.txt") lines)"
[ $d -eq 0 ] && [ $i -eq 0 ] && [ $p -eq 0 ] && [ $h -eq 0 ] && [ $s -eq 0 ] && echo "ALL PASS" || { echo "NOT ALL PASS"; exit 1; }
