<#
  First-time set-up of Creative-tool on a Windows VPS (Windows Server 2019+ / Windows 10+).
  Run in PowerShell as Administrator, from the project folder, signed in as the Windows user
  the app will run as (the one that will see the Chrome windows):

    powershell -ExecutionPolicy Bypass -File deploy\windows\setup.ps1 -Domain app.example.com -Email you@example.com [-RestoreDump C:\path\creative-....dump]

  Before: install Node.js 24 LTS, Git, Google Chrome, PostgreSQL 16 (EDB installer, remember the
  "postgres" password) and put caddy.exe in C:\caddy (https://caddyserver.com/download, Windows amd64).
  See deploy\windows\README.md for the whole order.

  It is safe to run again: every step checks what is already there.
#>
param(
  [Parameter(Mandatory = $true)][string]$Domain,
  [Parameter(Mandatory = $true)][string]$Email,
  [string]$RestoreDump = '',
  [string]$PgBin = 'C:\Program Files\PostgreSQL\16\bin',
  [string]$CaddyDir = 'C:\caddy',
  [string]$BackupDir = 'D:\backups\creative\db'
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $Root

function Step($t) { Write-Host "`n== $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "   OK  $t" -ForegroundColor Green }
function Warn($t) { Write-Host "   !!  $t" -ForegroundColor Yellow }
function Fail($t) { Write-Host "   XX  $t" -ForegroundColor Red; exit 1 }

# -- 1. What must be installed --
Step 'Checking what is installed'
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Fail 'Run PowerShell as Administrator.' }
foreach ($cmd in @('node', 'npm', 'git')) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { Fail "$cmd is not installed (or not on the PATH)." }
}
$nodeMajor = [int]((node -v).TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 22) { Fail "Node.js 22 or newer is needed (found $(node -v))." }
Ok "Node $(node -v), npm $(npm -v), $(git --version)"
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
if (Test-Path $chrome) { Ok 'Google Chrome' } else { Warn "Chrome not found at $($chrome): install it, or set CHROME_PATH in .env.local." }
if (-not (Test-Path (Join-Path $PgBin 'psql.exe'))) { Fail "PostgreSQL not found in $PgBin (install PostgreSQL 16, or pass -PgBin)." }
Ok "PostgreSQL tools in $PgBin"
if (-not (Test-Path (Join-Path $CaddyDir 'caddy.exe'))) { Fail "caddy.exe not found in $CaddyDir." }
Ok 'Caddy'
if (-not (Get-Command pm2 -ErrorAction SilentlyContinue)) {
  Write-Host '   installing pm2...'
  npm install -g pm2 | Out-Null
}
$pm2 = (Get-Command pm2).Source
Ok "PM2 ($pm2)"

# -- 2. Database and .env.local --
Step 'Database'
$envFile = Join-Path $Root '.env.local'
$psql = Join-Path $PgBin 'psql.exe'
if (Test-Path $envFile) {
  Ok '.env.local already exists: kept as it is (its DATABASE_URL is used).'
} else {
  $pgPass = Read-Host -AsSecureString 'Password of the PostgreSQL "postgres" user (set during its install)'
  $env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($pgPass))
  # A long random password for the app's own database user, URL-safe.
  $appPass = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
  $exists = & $psql -h 127.0.0.1 -U postgres -tAc "select 1 from pg_roles where rolname='creative'"
  if ($exists -eq '1') {
    & $psql -h 127.0.0.1 -U postgres -c "alter role creative with login password '$appPass'" | Out-Null
  } else {
    & $psql -h 127.0.0.1 -U postgres -c "create role creative with login password '$appPass'" | Out-Null
  }
  $db = & $psql -h 127.0.0.1 -U postgres -tAc "select 1 from pg_database where datname='creative'"
  if ($db -ne '1') { & $psql -h 127.0.0.1 -U postgres -c 'create database creative owner creative' | Out-Null }
  Remove-Item Env:\PGPASSWORD
  Ok 'database "creative" and user "creative" ready'

  $tpl = Get-Content (Join-Path $PSScriptRoot 'env.production.example') -Raw
  $tpl = $tpl.Replace('postgres://creative:CHANGE_ME@', "postgres://creative:$appPass@")
  $tpl = $tpl.Replace('APP_URL=https://app.example.com', "APP_URL=https://$Domain")
  $tpl = $tpl.Replace('PG_BIN=C:\Program Files\PostgreSQL\16\bin', "PG_BIN=$PgBin")
  $tpl = $tpl.Replace('BACKUP_DIR=D:\backups\creative\db', "BACKUP_DIR=$BackupDir")
  [IO.File]::WriteAllText($envFile, $tpl, (New-Object Text.UTF8Encoding $false))
  # Only this user (and Administrators) can read it.
  icacls $envFile /inheritance:r /grant:r "$($env:USERNAME):(R,W)" /grant:r 'Administrators:F' | Out-Null
  Ok '.env.local written. Fill in ELEVENLABS_API_KEY and ETSY_API_KEY from the old computer.'
}
New-Item -ItemType Directory -Force $BackupDir | Out-Null

# -- 3. Code --
Step 'Installing packages (npm ci)'
npm ci
if ($LASTEXITCODE -ne 0) { Fail 'npm ci failed.' }

if ($RestoreDump) {
  Step "Restoring the database from $RestoreDump"
  if (-not (Test-Path $RestoreDump)) { Fail "No file $RestoreDump" }
  $url = ((Get-Content $envFile) | Where-Object { $_ -match '^DATABASE_URL=' }) -replace '^DATABASE_URL=', ''
  $u = [Uri]$url
  $env:PGPASSWORD = [Uri]::UnescapeDataString($u.UserInfo.Split(':')[1])
  & (Join-Path $PgBin 'pg_restore.exe') -h 127.0.0.1 -p $u.Port -U creative -d creative --clean --if-exists --no-owner --no-acl --single-transaction --exit-on-error $RestoreDump
  $code = $LASTEXITCODE
  Remove-Item Env:\PGPASSWORD
  if ($code -ne 0) { Fail 'pg_restore failed: nothing was changed.' }
  Ok 'database restored'
}

Step 'Database tables (migrations)'
npm run db:migrate -- --without-backup
if ($LASTEXITCODE -ne 0) { Fail 'db:migrate failed.' }

Step 'Building (next build)'
npx next build
if ($LASTEXITCODE -ne 0) { Fail 'The build failed.' }

# -- 4. Caddy (HTTPS) as a Windows service --
Step "Caddy for https://$Domain"
New-Item -ItemType Directory -Force (Join-Path $CaddyDir 'logs') | Out-Null
$caddyfile = (Get-Content (Join-Path $PSScriptRoot 'Caddyfile') -Raw).Replace('app.example.com', $Domain).Replace('admin@example.com', $Email).Replace('C:\caddy', $CaddyDir)
[IO.File]::WriteAllText((Join-Path $CaddyDir 'Caddyfile'), $caddyfile, (New-Object Text.UTF8Encoding $false))
& (Join-Path $CaddyDir 'caddy.exe') validate --config (Join-Path $CaddyDir 'Caddyfile') --adapter caddyfile
if ($LASTEXITCODE -ne 0) { Fail 'The Caddyfile is not valid.' }
if (-not (Get-Service caddy -ErrorAction SilentlyContinue)) {
  $bin = "`"$(Join-Path $CaddyDir 'caddy.exe')`" run --config `"$(Join-Path $CaddyDir 'Caddyfile')`" --adapter caddyfile"
  sc.exe create caddy start= auto binPath= $bin DisplayName= 'Caddy (Creative-tool HTTPS)' | Out-Null
  sc.exe failure caddy reset= 86400 actions= restart/5000/restart/5000/restart/5000 | Out-Null
}
Restart-Service caddy
Ok 'Caddy service running'
foreach ($p in @(80, 443)) {
  if (-not (Get-NetFirewallRule -DisplayName "Creative-tool HTTP $p" -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName "Creative-tool HTTP $p" -Direction Inbound -Protocol TCP -LocalPort $p -Action Allow | Out-Null
  }
}
Ok 'firewall: 80 and 443 open (3000 and 5432 stay closed: they listen on 127.0.0.1 only)'

# -- 5. App and worker under PM2, started at log-on --
Step 'Starting the app and the worker (PM2)'
& $pm2 start (Join-Path $PSScriptRoot 'ecosystem.config.cjs') --update-env
& $pm2 save
& $pm2 install pm2-logrotate | Out-Null
& $pm2 set pm2-logrotate:max_size 20M | Out-Null
& $pm2 set pm2-logrotate:retain 14 | Out-Null

# The worker opens Chrome windows: it must run in this user's desktop session, so PM2 starts at
# this user's log-on (with automatic log-on after a reboot - see README), not as a service.
$task = 'Creative-tool PM2'
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$pm2`" resurrect" -WorkingDirectory $Root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -RunLevel Limited -Force | Out-Null
Ok "scheduled task '$task' starts PM2 when $env:USERNAME signs in"

# -- 6. Check --
Step 'Checking'
$up = $false
for ($i = 0; $i -lt 30; $i++) {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 5
    if ($r.StatusCode -eq 200) { $up = $true; break }
  } catch { Start-Sleep -Seconds 2 }
}
if ($up) { Ok 'the app answers on 127.0.0.1:3000 and the database is reachable' } else { Warn 'the app does not answer yet: pm2 logs web' }
Write-Host "`nDone. Open https://$Domain (DNS must point here). Next steps: deploy\windows\README.md" -ForegroundColor Cyan
