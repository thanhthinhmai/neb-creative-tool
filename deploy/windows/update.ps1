<#
  Update Creative-tool on the VPS to the latest code:
    powershell -ExecutionPolicy Bypass -File deploy\windows\update.ps1 [-Force] [-SkipBackup]

  1. stops if the worker is in the middle of a job (a restart would cut a generation short) - -Force to go on
  2. dumps the database (npm run backup:db) - -SkipBackup to skip
  3. git pull, npm ci, db:migrate (numbered migrations in drizzle/), next build
  4. restarts the app and the worker, then checks /api/health
  The app is down for the length of the build (a few minutes).
#>
param([switch]$Force, [switch]$SkipBackup)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $Root
function Step($t) { Write-Host "`n== $t" -ForegroundColor Cyan }
function Fail($t) { Write-Host "   XX  $t" -ForegroundColor Red; exit 1 }

Step 'Is the worker busy?'
npx tsx --env-file=.env.local scripts/worker-busy.ts
if ($LASTEXITCODE -eq 2 -and -not $Force) { Fail 'The worker is working on the jobs above. Wait until it is idle, or run again with -Force.' }
if ($LASTEXITCODE -eq 1) { Fail 'Could not read the worker state (is the database up?).' }

if (-not $SkipBackup) {
  Step 'Database backup'
  npm run backup:db
  if ($LASTEXITCODE -ne 0) { Fail 'The backup failed: nothing was updated. Fix it, or run with -SkipBackup.' }
}

Step 'Getting the new code'
git pull --ff-only
if ($LASTEXITCODE -ne 0) { Fail 'git pull failed (local changes on the VPS?). Nothing was updated.' }
git log -1 --format='   now at %h  %s  (%cr)'

Step 'Packages'
npm ci
if ($LASTEXITCODE -ne 0) { Fail 'npm ci failed.' }

Step 'Database tables'
npm run db:migrate
if ($LASTEXITCODE -ne 0) { Fail 'db:migrate failed.' }

Step 'Building'
pm2 stop web | Out-Null
npx next build
if ($LASTEXITCODE -ne 0) {
  Write-Host '   The build failed: starting the previous version again.' -ForegroundColor Yellow
  pm2 start web | Out-Null
  Fail 'Build failed. Fix the code (or git checkout the previous commit) and run again.'
}

Step 'Restarting'
pm2 restart web worker --update-env | Out-Null
pm2 save | Out-Null
for ($i = 0; $i -lt 30; $i++) {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 5
    if ($r.StatusCode -eq 200) { Write-Host "`nUpdated and running." -ForegroundColor Green; exit 0 }
  } catch { Start-Sleep -Seconds 2 }
}
Fail 'The app does not answer after the update: pm2 logs web'
