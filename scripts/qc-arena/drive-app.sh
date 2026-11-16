#!/usr/bin/env bash
# Re-measure the app arm alone after a change: drive-app.sh <baseRunId> <round> "<test name>"
# Fork one app arm (own group base:rN), auto-fix + autopilot, wait, export, video to Telegram, report row.
set -u
cd /c/Users/APC/Desktop/creative-tool
BASE=$1; ROUND=$2; NAME=$3
L0=${LOG:-docs/qc-arena/app-r$ROUND-drive.log}
q() { npx tsx --env-file=.env.local scripts/qc-arena/q.ts "$1" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write(r.length?String(Object.values(r[0])[0]??''):'')"; }
say() { echo "[$(date +%T)] $*" >> $L0; }
say "base run $BASE: app arm round $ROUND ($NAME)"
APP=$(npx tsx --env-file=.env.local -e "import('./lib/social/arena').then(m=>m.forkForArm('$BASE','app',10,{group:'$BASE:r$ROUND',autoFix:true})).then(id=>{process.stdout.write(id);process.exit(0)})")
say "app $APP: start"
npx tsx --env-file=.env.local -e "import('./lib/queue/autoFix').then(m=>m.autoFixRun('$APP')).then(()=>process.exit(0))" >> $L0 2>&1
for i in $(seq 1 720); do
  S=$(q "select coalesce(qc_rounds->'autoFix'->>'state','none') from runs where id='$APP'")
  B=$(q "select count(*) from jobs where run_id='$APP' and status in ('queued','running')")
  ST=$(q "select status from runs where id='$APP'")
  [ $((i % 20)) -eq 1 ] && say "app: run $ST, auto-fix $S, jobs $B"
  if [[ "$S" =~ ^(delivered|stopped|done)$ ]] && [ "$B" = "0" ]; then break; fi
  sleep 30
done
say "app finished: auto-fix $S"
E=$(q "select coalesce(export_url,'') from projects where run_id='$APP'")
[ -z "$E" ] && { say "exporting $APP (no export)"; npx tsx --env-file=.env.local scripts/qc-arena/export-one.ts $APP docs/qc-arena/${BASE:0:8}/tmp.mp4 >> $L0 2>&1; rm -f docs/qc-arena/${BASE:0:8}/tmp.mp4; }
npx tsx --env-file=.env.local scripts/qc-arena/send-video.ts $APP "QC test $NAME · app QC sau khi sửa (lần đo lại)" >> $L0 2>&1 && say "app: video sent to Telegram" || say "app: video NOT sent to Telegram"
E=$(q "select coalesce(export_url,'') from projects where run_id='$APP'")
[ -n "$E" ] && cp "public$E" docs/qc-arena/${BASE:0:8}/A-r$ROUND.mp4
say "report written in docs/qc-arena/${BASE:0:8} (A-r$ROUND.mp4, run $APP)"
