#!/usr/bin/env bash
# Resume a template test after a pause: drive-resume.sh <baseRunId> <first arm: app|agent|skill> "<test name>"
# Each arm: auto-fix on (arena autoFix back to true), runner if any, wait, export, video to Telegram; 5 min rest between arms.
set -u
cd /c/Users/APC/Desktop/creative-tool
BASE=$1; FIRST=$2; NAME=$3
L0=${LOG:-docs/qc-arena/template2-drive.log}
q() { npx tsx --env-file=.env.local scripts/qc-arena/q.ts "$1" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write(r.length?String(Object.values(r[0])[0]??''):'')"; }
say() { echo "[$(date +%T)] $*" >> $L0; }
busy() { q "select count(*) from jobs where run_id='$1' and status in ('queued','running')"; }
afs() { q "select coalesce(qc_rounds->'autoFix'->>'state','none') from runs where id='$1'"; }
id() { q "select id from runs where qc_rounds->'arena'->>'group'='$BASE' and qc_rounds->'arena'->>'arm'='$1'"; }
start_af() {
  q "update runs set qc_rounds = jsonb_set(jsonb_set(qc_rounds, '{arena,autoFix}', 'true'), '{arena,startedAt}', to_jsonb(now())) - 'autoFix' where id='$1' returning id" >/dev/null
  npx tsx --env-file=.env.local -e "import('./lib/queue/autoFix').then(m=>m.autoFixRun('$1')).then(()=>process.exit(0))" >> $L0 2>&1
}
wait_af() { # run, label, runner pid (optional)
  W=0
  for i in $(seq 1 600); do
    S=$(afs $1); B=$(busy $1); R=end; [ -n "${3:-}" ] && kill -0 $3 2>/dev/null && R=run
    [ $((i % 20)) -eq 1 ] && say "$2: auto-fix $S, jobs $B, runner $R"
    N=$(q "select coalesce(qc_rounds->'autoFix'->>'note','') from runs where id='$1'")
    if [[ "$S" =~ working ]] && [ "$B" = "0" ] && [ "$R" = end ] && [[ "$N" =~ "waiting for a free account" ]]; then W=$((W+1)); else W=0; fi
    if [ $W -ge 60 ]; then
      q "update runs set qc_rounds = jsonb_set(jsonb_set(qc_rounds, '{arena,autoFix}', 'false'), '{autoFix}', (qc_rounds->'autoFix') || jsonb_build_object('state','stopped','note','every account resting for 30 min ('||(qc_rounds->'autoFix'->>'note')||') — stopped by the test driver','at',now())) where id='$1' returning id" >/dev/null
      say "$2: every account resting for 30 min — stopped this arm"; S=stopped; break
    fi
    if [[ ! "$S" =~ working ]] && [ "$B" = "0" ] && [ "$R" = end ]; then break; fi
    sleep 30
  done
  say "$2 finished: auto-fix $S"
}
deliver() { # run, label
  E=$(q "select coalesce(export_url,'') from projects where run_id='$1'")
  [ -z "$E" ] && { say "exporting $1 (no export)"; npx tsx --env-file=.env.local scripts/qc-arena/export-one.ts $1 docs/qc-arena/${BASE:0:8}/tmp.mp4 >> $L0 2>&1; rm -f docs/qc-arena/${BASE:0:8}/tmp.mp4; }
  npx tsx --env-file=.env.local scripts/qc-arena/send-video.ts $1 "QC test $NAME · $2" >> $L0 2>&1 && say "$2: video sent to Telegram" || say "$2: video NOT sent to Telegram"
}
mkdir -p docs/qc-arena/${BASE:0:8}
APP=$(id app); AGENT=$(id agent); SKILL=$(id skill)
go=0
if [ "$FIRST" = app ]; then go=1; say "1) app QC: start (resumed)"; start_af $APP; wait_af $APP "1) app QC"; deliver $APP "Nhánh ① QC app"; say "resting 5 min"; sleep 300; fi
if [ "$FIRST" = app ] || [ "$FIRST" = agent ]; then
  say "2) app QC + agent: start"; start_af $AGENT
  npx tsx --env-file=.env.local scripts/qc-arena.ts agent $AGENT >> docs/qc-arena/template2-agent.out 2>&1 &
  P=$!; wait_af $AGENT "2) app QC + agent" $P; deliver $AGENT "Nhánh ② QC app + agent"; say "resting 5 min"; sleep 300
fi
say "3) app QC + Claude: start"; start_af $SKILL
npx tsx --env-file=.env.local scripts/qc-arena.ts skill $SKILL >> docs/qc-arena/template2-skill.out 2>&1 &
P=$!; wait_af $SKILL "3) app QC + Claude" $P; deliver $SKILL "Nhánh ③ QC app + Claude"
npx tsx --env-file=.env.local scripts/qc-arena.ts report $BASE >> $L0 2>&1
say "report written in docs/qc-arena/${BASE:0:8}"
