#!/usr/bin/env bash
# Drives one arena to the end: wait for the base's frames, restart the worker, fork, run skill + agent, wait, report.
set -u
cd /c/Users/APC/Desktop/creative-tool
BASE=$1
D=docs/qc-arena/${BASE:0:8}; mkdir -p $D
L=$D/drive.log
q() { npx tsx --env-file=.env.local scripts/qc-arena/q.ts "$1" | tr -d '\n '; }
say() { echo "[$(date +%T)] $*" | tee -a $L; }
say "waiting for the base frames"
for i in $(seq 1 240); do
  S=$(q "select status from runs where id='$BASE'")
  case "$S" in *awaiting_frame_review*) break;; *failed*|*cancelled*) say "base $S"; exit 1;; esac
  sleep 30
done
say "base at frame review; restarting the worker"
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$_.CommandLine -match 'run worker|scripts/worker.ts' } | ForEach-Object { taskkill /PID \$_.ProcessId /T /F 2>\$null }; Start-Sleep 2; Start-Process -FilePath cmd.exe -ArgumentList '/k','cd /d C:\Users\APC\Desktop\creative-tool && npm run worker' -WindowStyle Minimized" >> $L 2>&1
sleep 10
say "forking"
npx tsx --env-file=.env.local scripts/qc-arena.ts fork $BASE >> $L 2>&1 || { say "fork failed"; exit 1; }
ids() { q "select id from runs where qc_rounds->'arena'->>'group'='$BASE' and qc_rounds->'arena'->>'arm'='$1'" | grep -o '[0-9a-f-]\{36\}'; }
APP=$(ids app); SKILL=$(ids skill); AGENT=$(ids agent)
say "app $APP skill $SKILL agent $AGENT"
npx tsx --env-file=.env.local scripts/qc-arena.ts skill $SKILL >> $D/skill.out 2>&1 &
P1=$!
npx tsx --env-file=.env.local scripts/qc-arena.ts agent $AGENT >> $D/agent.out 2>&1 &
P2=$!
st() { q "select coalesce(qc_rounds->'autoFix'->>'state','none') as v from runs where id='$1'" | grep -o '"v":"[^"]*"' | cut -d'"' -f4; }
for i in $(seq 1 1080); do  # up to 9 h
  A=$(st $APP); B=$(st $SKILL); C=$(st $AGENT)
  RB=$(kill -0 $P1 2>/dev/null && echo run || echo end); RC=$(kill -0 $P2 2>/dev/null && echo run || echo end)
  [ $((i % 10)) -eq 1 ] && say "app:$A skill:$B/$RB agent:$C/$RC"
  if [[ "$A" =~ delivered|stopped ]] && [ $RB = end ] && [ $RC = end ] && [[ ! "$B" =~ working ]] && [[ ! "$C" =~ working ]]; then break; fi
  sleep 30
done
say "done: app:$A skill:$B agent:$C"
npx tsx --env-file=.env.local scripts/qc-arena.ts report $BASE >> $L 2>&1
say "report written"
