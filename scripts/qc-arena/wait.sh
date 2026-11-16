#!/usr/bin/env bash
# Wait until every arm is finished (app: auto-fix delivered/stopped; skill/agent: arena.finishedAt and auto-fix not working), then report.
cd /c/Users/APC/Desktop/creative-tool
BASE=$1; L=docs/qc-arena/${BASE:0:8}/drive.log
for i in $(seq 1 1080); do
  R=$(npx tsx --env-file=.env.local scripts/qc-arena/q.ts "select string_agg((qc_rounds->'arena'->>'arm')||':'||coalesce(qc_rounds->'autoFix'->>'state','none')||':'||case when qc_rounds->'arena'->>'finishedAt' is null then 'open' else 'fin' end, ' ' order by 1) v from runs where qc_rounds->'arena'->>'group'='$BASE' and qc_rounds->'arena'->>'arm'<>'base'" | node -e "process.stdout.write(JSON.parse(require('fs').readFileSync(0,'utf8'))[0].v||'')")
  [ $((i % 20)) -eq 1 ] && echo "[$(date +%T)] $R" >> $L
  if echo "$R" | grep -Eq 'app:(delivered|stopped)' && echo "$R" | grep -Eq 'skill:(delivered|stopped|done|none):fin' && echo "$R" | grep -Eq 'agent:(delivered|stopped|done|none):fin'; then break; fi
  sleep 30
done
echo "[$(date +%T)] all arms finished: $R" >> $L
npx tsx --env-file=.env.local scripts/qc-arena.ts report $BASE >> $L 2>&1
echo "[$(date +%T)] report written" >> $L
