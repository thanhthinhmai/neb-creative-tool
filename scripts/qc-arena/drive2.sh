#!/usr/bin/env bash
# Round 2: same base, arms one after another (Flow's hourly limit), skill/agent instead of the auto-fix.
set -u
cd /c/Users/APC/Desktop/creative-tool
BASE=$1; ROUND=${2:-2}; GROUP="$BASE:r$ROUND"
D=docs/qc-arena/${BASE:0:8}-r$ROUND; mkdir -p $D; L=$D/drive.log
q() { npx tsx --env-file=.env.local scripts/qc-arena/q.ts "$1" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write(r.length?String(Object.values(r[0])[0]??''):'')"; }
say() { echo "[$(date +%T)] $*" >> $L; }
busy() { q "select count(*) from jobs where run_id='$1' and status in ('queued','running')"; }
say "round $ROUND: forking $BASE"
npx tsx --env-file=.env.local scripts/qc-arena.ts fork $BASE --round=$ROUND --gens=10 --no-start >> $L 2>&1 || { say "fork failed"; exit 1; }
id() { q "select id from runs where qc_rounds->'arena'->>'group'='$GROUP' and qc_rounds->'arena'->>'arm'='$1'"; }
APP=$(id app); SKILL=$(id skill); AGENT=$(id agent)
say "app $APP skill $SKILL agent $AGENT"

say "A (app QC + auto-fix/autopilot): start"
npx tsx --env-file=.env.local -e "import('./lib/queue/autoFix').then(m=>m.autoFixRun('$APP')).then(()=>process.exit(0))" >> $L 2>&1
for i in $(seq 1 480); do
  S=$(q "select coalesce(qc_rounds->'autoFix'->>'state','none') from runs where id='$APP'")
  [ $((i % 20)) -eq 1 ] && say "A: $S, jobs $(busy $APP)"
  if [[ "$S" =~ delivered|stopped ]] && [ "$(busy $APP)" = "0" ]; then break; fi
  sleep 30
done
say "A finished: $S"

say "B (app QC + skill): start"
npx tsx --env-file=.env.local scripts/qc-arena.ts skill $SKILL >> $D/skill.out 2>&1
for i in $(seq 1 60); do [ "$(busy $SKILL)" = "0" ] && break; sleep 30; done
say "B finished"

say "C (app QC + agent): start"
npx tsx --env-file=.env.local scripts/qc-arena.ts agent $AGENT >> $D/agent.out 2>&1
for i in $(seq 1 60); do [ "$(busy $AGENT)" = "0" ] && break; sleep 30; done
say "C finished"

for R in $APP $SKILL $AGENT; do
  E=$(q "select coalesce(export_url,'') from projects where run_id='$R'")
  [ -z "$E" ] && { say "exporting $R (no export)"; npx tsx --env-file=.env.local scripts/qc-arena/export-one.ts $R $D/tmp-$R.mp4 >> $L 2>&1; rm -f $D/tmp-$R.mp4; }
done
npx tsx --env-file=.env.local scripts/qc-arena.ts report $BASE --round=$ROUND >> $L 2>&1
say "report written"
