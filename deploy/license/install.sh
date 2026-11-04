#!/usr/bin/env sh
# On the license VPS, in the folder copied from deploy/license (with dist/ and .env):
#   sh install.sh
# Installs Docker when missing, opens ports 80 and 443 in ufw when it is on,
# starts everything and checks it.
set -eu
cd "$(dirname "$0")"

[ -f .env ] || { echo "XX  .env missing: copy .env.example to .env and fill it in"; exit 1; }
[ -f dist/license-server.cjs ] || { echo "XX  dist/license-server.cjs missing: run npm run license:bundle on your computer and copy dist/"; exit 1; }

SUDO=""
[ "$(id -u)" -eq 0 ] || SUDO="sudo"

if ! command -v docker >/dev/null 2>&1; then
  echo "== installing Docker"
  curl -fsSL https://get.docker.com | $SUDO sh
fi

if command -v ufw >/dev/null 2>&1 && $SUDO ufw status | grep -q "Status: active"; then
  $SUDO ufw allow 80/tcp >/dev/null
  $SUDO ufw allow 443/tcp >/dev/null
  echo "OK  ufw: 80 and 443 open"
fi

mkdir -p backup
$SUDO docker compose up -d
echo "== waiting for the license server"
DOMAIN=$(grep '^DOMAIN=' .env | cut -d= -f2-)
i=0
until $SUDO docker compose exec -T license node -e "fetch('http://127.0.0.1:3300/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; do
  i=$((i + 1)); [ $i -gt 30 ] && { echo "XX  not up: docker compose logs license"; exit 1; }
  sleep 2
done
echo "OK  license server and database up"

code=$(curl -s -o /dev/null -w '%{http_code}' "https://$DOMAIN/api/license/releases" || true)
if [ "$code" = "403" ]; then echo "OK  https://$DOMAIN reaches the license server"
else echo "!!  https://$DOMAIN answered $code: check the A record points at this VPS, then: docker compose logs caddy"; fi
