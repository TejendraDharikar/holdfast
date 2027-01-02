#!/usr/bin/env bash
# Tries the whole server setup on a THROWAWAY Ubuntu machine. CI runs it on every push.
# Don't run it on your own computer: setup.sh changes the firewall, SSH and system services.
#
# It uses certificates signed by Caddy itself, and a local repo in place of GitHub.
set -euo pipefail
[[ ${CI:-} == true ]] || { echo "This is only for throwaway machines. Set CI=true if this is one" >&2; exit 1; }
[[ $EUID -eq 0 ]] || { echo "Run this as root" >&2; exit 1; }

DOMAIN=example.test
DASHBOARD=https://holdfast.$DOMAIN
REPO=/srv/shop
cd /opt/holdfast

step() { current=$*; echo; echo "=== $*"; }
# GitHub shows a line that starts with ::error:: on the run's page, above the full log.
fail() { echo "::error::$current: $*"; exit 1; }
trap 'echo "::error::$current: line $LINENO stopped with exit code $?"' ERR
visit() { curl -sk --max-time 10 --retry 3 --retry-all-errors --resolve "*:443:127.0.0.1" --resolve "*:80:127.0.0.1" "$@"; }
status() { visit -o /dev/null -w '%{http_code}' "$@"; }
is() { [[ $2 == "$3" ]] || fail "$1: expected '$3' but got '$2'"; echo "ok: $1"; }
# Waits until a command prints the expected text.
becomes() {
  local what=$1 expected=$2 got='' end=$((SECONDS + 180))
  shift 2
  while ((SECONDS < end)); do
    got=$("$@" 2>&1) || true
    if [[ $got == "$expected" ]]; then echo "ok: $what"; return; fi
    sleep 1
  done
  fail "$what: expected '$expected' but got '$got'"
}
sql() { docker exec -i holdfast-postgres-1 psql -U holdfast -d holdfast -Atc "$1"; }
newest_state() { sql 'select state from "Deployment" order by "queuedAt" desc limit 1'; }

commit() { # version, HTTP status after its first five seconds
  cat >"$REPO/server.js" <<JS
const started = Date.now();
require("http").createServer((request, response) => {
  response.statusCode = Date.now() - started > 5000 ? $2 : 200;
  response.end("$1");
}).listen(3000);
JS
  printf 'FROM node:22-alpine\nCOPY server.js /\nCMD ["node", "/server.js"]\n' >"$REPO/Dockerfile"
  git -C "$REPO" add -A
  git -C "$REPO" -c user.name=test -c user.email=test@example.com commit -qm "$1"
}
push_webhook() {
  local body signature
  body='{"ref":"refs/heads/main","after":"'$(git -C "$REPO" rev-parse HEAD)'","deleted":false,"repository":{"full_name":"test/shop"}}'
  signature=$(printf %s "$body" | openssl dgst -sha256 -hmac "$(holdfast webhook-secret)" | sed 's/.* //')
  status -X POST -H 'Content-Type: application/json' -H 'X-GitHub-Event: push' \
    -H "X-GitHub-Delivery: $RANDOM" -H "X-Hub-Signature-256: sha256=$signature" \
    --data "$body" "$DASHBOARD/webhooks/github"
}

step "Set up the server"
deploy/setup.sh "$DOMAIN" --internal-certificates
sed -i 's/^WATCH_SECONDS=.*/WATCH_SECONDS=15/' .env # shorter, so this doesn't take all day
systemctl restart holdfast-worker

step "Use a local repo in place of GitHub"
git init -q -b main "$REPO"
cat >/var/lib/holdfast/.gitconfig <<GIT
[url "file://$REPO"]
  insteadOf = https://github.com/test/shop.git
[safe]
  directory = *
GIT
commit v1 200
holdfast add test/shop

step "First release"
becomes "v1 is live" live newest_state
is "visitors get v1 over HTTPS" "$(visit "https://shop.$DOMAIN/")" v1
is "HTTP leads to HTTPS" "$(status "http://shop.$DOMAIN/")" 308
is "the dashboard answers" "$(status "$DASHBOARD/login")" 200
if curl -sk --max-time 10 --resolve "*:443:127.0.0.1" "https://unknown.$DOMAIN/" >/dev/null; then
  fail "an unknown name got a certificate"
fi
echo "ok: unknown names get no certificate"

step "A signed push releases a new version"
commit v2 200
is "the webhook is accepted" "$(push_webhook)" 202
becomes "visitors get v2" v2 visit "https://shop.$DOMAIN/"
becomes "v2 is live" live newest_state

step "A version that breaks is rolled back"
commit v3 500
is "the webhook is accepted" "$(push_webhook)" 202
becomes "v3 is rolled back" rolled_back newest_state
is "visitors get v2 again" "$(visit "https://shop.$DOMAIN/")" v2
is "an incident is saved" "$(sql 'select count(*) from "Incident"')" 1

step "Monitoring"
holdfast monitoring on
metric() { curl -s http://127.0.0.1:9090/api/v1/query --data-urlencode "query=$1" | node -pe 'JSON.parse(fs.readFileSync(0)).data.result[0]?.value[1] ?? "nothing"'; }
alerts() { curl -s http://127.0.0.1:9090/api/v1/alerts | node -pe 'JSON.parse(fs.readFileSync(0)).data.alerts.some((a) => a.state === "firing" && a.labels.alertname === "AppDown") ? "AppDown" : "none"'; }
becomes "all four sources are read" 4 metric 'sum(up)'
becomes "the app is up" 1 metric 'probe_success{app="shop"}'
becomes "the worker is running" 1 metric holdfast_worker_up
becomes "Grafana answers" 200 status http://127.0.0.1:4400/api/health
app_container=$(docker ps -q --filter name=holdfast-shop-)
docker stop "$app_container" >/dev/null
becomes "a stopped app raises an alert" AppDown alerts
docker start "$app_container" >/dev/null
becomes "the alert goes away" none alerts

step "Who can reach what"
# Made-up names and ports must not each become an entry in the metrics.
for host in a.evil.test b.evil.test "holdfast.$DOMAIN:1" "shop.$DOMAIN:2"; do
  curl -sk -o /dev/null --resolve "holdfast.$DOMAIN:443:127.0.0.1" -H "Host: $host" "https://holdfast.$DOMAIN/" || true
done
is "strangers can't fill the metrics" "$(curl -s http://127.0.0.1:2019/metrics | grep -cE 'evil\.test|host="[^"]*:[0-9]' || true)" 0
is "the metrics aren't public" "$(status "$DASHBOARD/metrics")" 404
# Everything that listens on more than this machine. Only SSH, HTTP and HTTPS may be ours.
open=$(ss -Hltnp | awk '$4 !~ /^(127\.|\[::1\])/' | grep -E 'node|caddy|docker-proxy|prometheus|grafana|blackbox' | grep -vE ':(80|443) ' || true)
is "Holdfast opens only ports 80 and 443" "$open" ""
api_can_use_docker=no
if runuser -u holdfast-api -- docker ps &>/dev/null; then api_can_use_docker=yes; fi
is "the API can't use Docker" "$api_can_use_docker" no
is "only the group can read the secrets" "$(stat -c '%U:%G %a' .env)" "root:holdfast 640"
if journalctl -u 'holdfast-*' --no-pager | grep -qF -e "$(holdfast password)" -e "$(holdfast webhook-secret)"; then
  fail "a secret is in the logs"
fi
echo "ok: no secrets in the logs"

step "Back up, lose the database, restore"
holdfast backup
backup=$(find /var/backups/holdfast -name '*.dump' | sort | tail -n 1)
sql 'truncate "App" cascade' >/dev/null
is "the apps are gone" "$(sql 'select count(*) from "App"')" 0
holdfast restore "$backup"
is "the apps are back" "$(sql 'select count(*) from "App"')" 1
becomes "the dashboard's API is back" 200 status "$DASHBOARD/login"

step "Run the setup again, as an update does"
before=$(sha256sum .env)
deploy/setup.sh
is "the settings are unchanged" "$(sha256sum .env)" "$before"
becomes "visitors still get v2" v2 visit "https://shop.$DOMAIN/"
becomes "monitoring still reads all four sources" 4 metric 'sum(up)'

step "Stop everything and start it again, as a reboot does"
systemctl stop holdfast-web holdfast-api holdfast-worker holdfast-services docker.socket docker
systemctl start docker holdfast-services holdfast-worker holdfast-api holdfast-web
becomes "visitors get v2" v2 visit "https://shop.$DOMAIN/"
becomes "the dashboard answers" 200 status "$DASHBOARD/login"
echo
echo "Everything worked"
