#!/usr/bin/env bash
# Template test: Rays product with a template; arms one after another, auto-fix + autopilot on every arm:
#   1) app QC  2) app QC + agent  3) app QC + Claude (social-qc skill); 5 min rest between arms.
set -u
cd /c/Users/APC/Desktop/creative-tool
TEMPLATE=$1; PROJECT=$2
L0=${LOG:-docs/qc-arena/template-drive.log}; mkdir -p docs/qc-arena
q() { npx tsx --env-file=.env.local scripts/qc-arena/q.ts "$1" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write(r.length?String(Object.values(r[0])[0]??''):'')"; }
say() { echo "[$(date +%T)] $*" >> $L0; }
busy() { q "select count(*) from jobs where run_id='$1' and status in ('queued','running')"; }
afs() { q "select coalesce(qc_rounds->'autoFix'->>'state','none') from runs where id='$1'"; }

say "preparing the base from template $TEMPLATE with the product of $PROJECT"
OUT=$(npx tsx --env-file=.env.local scripts/qc-arena.ts prepare-template $TEMPLATE --project=$PROJECT --gens=10 2>&1); echo "$OUT" >> $L0
BASE=$(echo "$OUT" | grep -o 'base run [0-9a-f-]\{36\}' | grep -o '[0-9a-f-]\{36\}')
[ -z "$BASE" ] && { say "prepare failed"; exit 1; }
say "base $BASE: waiting for its frames"
for i in $(seq 1 240); do
  S=$(q "select status from runs where id='$BASE'")
  case "$S" in awaiting_frame_review) break;; failed|cancelled) say "base $S"; exit 1;; esac
  sleep 30
done
say "base at frame review: forking"
npx tsx --env-file=.env.local scripts/qc-arena.ts fork $BASE --gens=10 --autofix-all --no-start >> $L0 2>&1 || { say "fork failed"; exit 1; }
id() { q "select id from runs where qc_rounds->'arena'->>'group'='$BASE' and qc_rounds->'arena'->>'arm'='$1'"; }
APP=$(id app); AGENT=$(id agent); SKILL=$(id skill)
say "app $APP agent $AGENT skill $SKILL"
start_af() { q "update runs set qc_rounds = jsonb_set(qc_rounds, '{arena,startedAt}', to_jsonb(now())) where id='$1' returning id" >/dev/null; npx tsx --env-file=.env.local -e "import('./lib/queue/autoFix').then(m=>m.autoFixRun('$1')).then(()=>process.exit(0))" >> $L0 2>&1; }
wait_af() { # run, label, runner pid (optional)
  W=0
  for i in $(seq 1 600); do
    S=$(afs $1); B=$(busy $1); R=end; [ -n "${3:-}" ] && kill -0 $3 2>/dev/null && R=run
    # Every account resting (e.g. Flow flagged for 24 h): after 30 min of only waiting, stop this arm and go on.
    N=$(q "select coalesce(qc_rounds->'autoFix'->>'note','') from runs where id='$1'")
    if [[ "$S" =~ working ]] && [ "$B" = "0" ] && [ "$R" = end ] && [[ "$N" =~ "waiting for a free account" ]]; then W=$((W+1)); else W=0; fi
    if [ $W -ge 60 ]; then
      q "update runs set qc_rounds = jsonb_set(jsonb_set(qc_rounds, '{arena,autoFix}', 'false'), '{autoFix}', (qc_rounds->'autoFix') || jsonb_build_object('state','stopped','note','every account resting for 30 min ('||(qc_rounds->'autoFix'->>'note')||') — stopped by the test driver','at',now())) where id='$1' returning id" >/dev/null
      say "$2: every account resting for 30 min — stopped this arm"; S=stopped; break
    fi
    [ $((i % 20)) -eq 1 ] && say "$2: auto-fix $S, jobs $B, runner $R"
    if [[ ! "$S" =~ working ]] && [ "$B" = "0" ] && [ "$R" = end ]; then break; fi
    sleep 30
  done
  say "$2 finished: auto-fix $S"
}

say "1) app QC: start"; start_af $APP; wait_af $APP "1) app QC"
say "resting 5 min"; sleep 300
say "2) app QC + agent: start"; start_af $AGENT
npx tsx --env-file=.env.local scripts/qc-arena.ts agent $AGENT >> docs/qc-arena/template-agent.out 2>&1 &
P=$!; wait_af $AGENT "2) app QC + agent" $P
say "resting 5 min"; sleep 300
say "3) app QC + Claude: start"; start_af $SKILL
npx tsx --env-file=.env.local scripts/qc-arena.ts skill $SKILL >> docs/qc-arena/template-skill.out 2>&1 &
P=$!; wait_af $SKILL "3) app QC + Claude" $P

D=docs/qc-arena/${BASE:0:8}
for R in $APP $AGENT $SKILL; do
  E=$(q "select coalesce(export_url,'') from projects where run_id='$R'")
  [ -z "$E" ] && { say "exporting $R (no export)"; npx tsx --env-file=.env.local scripts/qc-arena/export-one.ts $R $D/tmp.mp4 >> $L0 2>&1; rm -f $D/tmp.mp4; }
done
npx tsx --env-file=.env.local scripts/qc-arena.ts report $BASE >> $L0 2>&1
say "report written in $D"
