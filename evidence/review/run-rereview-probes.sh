#!/bin/bash
# T013-REVIEW re-run log — real built CLI (dist/cli/index.js) against the
# reviewer's original probes in /tmp/t013-probe{,2,3} plus fresh controls.
# Run from doccommandlint/ ; appends to evidence/review/REVIEW_REREVIEW_LOG (raw).
set -u
CLI="node /home/hatch/workspace/p043-establishment/doccommandlint/dist/cli/index.js"
LOG="evidence/review/REVIEW_REREVIEW_LOG.txt"
: > "$LOG"
run() {
  local label="$1"; shift
  echo "===== $label =====" >> "$LOG"
  echo "\$ $*" >> "$LOG"
  "$@" >> "$LOG" 2>&1
  echo "[exit=$?]" >> "$LOG"
  echo "" >> "$LOG"
}
summ() {
  local label="$1"; local file="$2"
  echo "----- $label diagnostics -----" >> "$LOG"
  python3 -c "
import json,sys
d=json.load(open('$file'))
print('referencesExtracted:', d['referencesExtracted'])
for x in d['diagnostics']:
    print(x['ruleId'], '|', x['severity'], '|', x['confidence'], '|', x.get('registryCompleteness'), '|', x['reference'])
print('metrics:', d['metrics'])
" >> "$LOG" 2>&1
  echo "" >> "$LOG"
}

# 1. R-01 probe 1: opencode adapter + complete manifest, /init
run "R-01 probe1 (opencode+manifest) scan" bash -c "cd /tmp/t013-probe && $CLI scan --format json --out /tmp/t013-rr-out1.json; echo \"CLI-EXIT:\$?\""
summ "R-01 probe1" /tmp/t013-rr-out1.json

# 2. R-01 probe 2: gemini adapter (dynamic name) + complete manifest, /dyn
run "R-01 probe2 (gemini+manifest) scan" bash -c "cd /tmp/t013-probe2 && $CLI scan --format json --out /tmp/t013-rr-out2.json; echo \"CLI-EXIT:\$?\""
summ "R-01 probe2" /tmp/t013-rr-out2.json

# 3. R-02/R-03 probe 3: complete manifest, /team/review --json + /usr
run "R-02/R-03 probe3 scan" bash -c "cd /tmp/t013-probe3 && $CLI scan --format json --out /tmp/t013-rr-out3.json; echo \"CLI-EXIT:\$?\""
summ "R-02/R-03 probe3" /tmp/t013-rr-out3.json

# 4. Controls: adapter-only and manifest-only (probe1 cfgs)
run "R-01 control adapter-only" bash -c "cd /tmp/t013-probe && $CLI scan --config cfg-adapter-only.json --format json --out /tmp/t013-rr-outA.json; echo \"CLI-EXIT:\$?\""
summ "control adapter-only" /tmp/t013-rr-outA.json
run "R-01 control manifest-only" bash -c "cd /tmp/t013-probe && $CLI scan --config cfg-manifest-only.json --format json --out /tmp/t013-rr-outM.json; echo \"CLI-EXIT:\$?\""
summ "control manifest-only" /tmp/t013-rr-outM.json

echo "LOG WRITTEN TO $LOG"
