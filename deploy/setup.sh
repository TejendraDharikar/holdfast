#!/usr/bin/env bash
# Turns a new Ubuntu server into a Holdfast server. Safe to run again: that is also how to update.
#
#   git clone https://github.com/TejendraDharikar/holdfast.git /opt/holdfast
#   /opt/holdfast/deploy/setup.sh example.com
#
# To update:  cd /opt/holdfast && git pull && deploy/setup.sh
set -euo pipefail

say() { echo "[setup] $*"; }
fail() { echo "[setup] $*" >&2; exit 1; }

main() {
  local home=/opt/holdfast
  [[ $EUID -eq 0 ]] || fail "Run this as root"
  [[ $(cd "$(dirname "$0")/.." && pwd) == "$home" ]] || fail "Holdfast has to be in $home"
  # shellcheck source=/dev/null
  [[ $(. /etc/os-release && echo "$ID") == ubuntu ]] || fail "This script is made for Ubuntu"
  cd "$home"
  mkdir -p /etc/holdfast

  # Remembered from the first run, so updating needs no arguments.
  if [[ $# -gt 0 ]]; then printf '%s\n' "$@" >/etc/holdfast/setup-arguments; fi
  [[ -s /etc/holdfast/setup-arguments ]] || fail "Usage: setup.sh <domain>"
  mapfile -t arguments </etc/holdfast/setup-arguments
  local domain=${arguments[0]}

  export DEBIAN_FRONTEND=noninteractive COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NEXT_TELEMETRY_DISABLED=1
  install_packages
  protect_server
  create_users
  create_settings "$domain"
  install_holdfast
  start_everything
  say "done. Dashboard: https://holdfast.$domain (password: sudo holdfast password)"
}

# Ubuntu installs updates by itself, also right after a server starts. This waits up to 5 minutes
# for that to finish instead of failing. The lock timeout only works for installing, so `update`
# is repeated, but only when it was locked.
apt_get() {
  local output try
  local options=(-o DPkg::Lock::Timeout=300 -o Acquire::Retries=3)
  if [[ $1 != update ]]; then
    apt-get "${options[@]}" "$@"
    return
  fi
  for try in {1..60}; do
    if output=$(apt-get "${options[@]}" "$@" 2>&1); then return; fi
    [[ $output == *"Could not get lock"* ]] || break
    if [[ $try == 1 ]]; then say "waiting until Ubuntu has finished its own updates"; fi
    sleep 5
  done
  echo "$output" >&2
  return 1
}

install_packages() {
  say "installing packages"
  apt_get update -q
  apt_get install -qy ca-certificates curl git ufw unattended-upgrades >/dev/null
  install -d -m 755 /etc/apt/keyrings

  if ! command -v docker >/dev/null; then
    say "installing Docker"
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
    # shellcheck source=/dev/null
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
      >/etc/apt/sources.list.d/docker.list
    apt_get update -q
    apt_get install -qy docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
  fi
  if [[ ! -e /etc/docker/daemon.json ]]; then
    # Without a limit, the build cache slowly fills the disk.
    mkdir -p /etc/docker
    echo '{ "builder": { "gc": { "enabled": true, "defaultKeepStorage": "10GB" } } }' >/etc/docker/daemon.json
    systemctl restart docker
  fi
  systemctl enable -q --now docker

  if ! has_recent_node; then
    say "installing Node.js"
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource.gpg.key -o /etc/apt/keyrings/nodesource.asc
    echo "deb [signed-by=/etc/apt/keyrings/nodesource.asc] https://deb.nodesource.com/node_22.x nodistro main" \
      >/etc/apt/sources.list.d/nodesource.list
    apt_get update -q
    apt_get install -qy nodejs >/dev/null
    hash -r
    has_recent_node || fail "Node.js 22.18 or newer is needed, but this is $(node --version)"
  fi
  corepack enable
}

has_recent_node() {
  command -v node >/dev/null &&
    node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a === 22 && b >= 18 ? 0 : 1)'
}

protect_server() {
  say "setting up the firewall and automatic security updates"
  # Whatever port SSH uses now stays open, or this would lock you out.
  local port
  for port in $(sshd -T 2>/dev/null | awk '$1 == "port" { print $2 }' | sort -u); do
    ufw allow "$port/tcp" >/dev/null
  done
  ufw allow 22/tcp >/dev/null
  ufw allow 80/tcp >/dev/null
  ufw allow 443 >/dev/null # also UDP, for HTTP/3
  ufw default deny incoming >/dev/null
  ufw --force enable >/dev/null

  printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' \
    >/etc/apt/apt.conf.d/20auto-upgrades

  if [[ -s /root/.ssh/authorized_keys ]] || compgen -G '/home/*/.ssh/authorized_keys' >/dev/null; then
    mkdir -p /etc/ssh/sshd_config.d
    echo 'PasswordAuthentication no' >/etc/ssh/sshd_config.d/10-holdfast.conf
    if sshd -t; then
      systemctl reload ssh 2>/dev/null || true
    else
      rm /etc/ssh/sshd_config.d/10-holdfast.conf
    fi
  else
    say "WARNING: no SSH key found, so signing in with a password stays possible"
  fi

  if [[ -z $(swapon --noheadings --show) ]]; then
    say "adding 4 GB of swap, for builds that need a lot of memory"
    fallocate -l 4G /swapfile
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  fi
}

create_users() {
  # "holdfast" is the group that may read the secrets in .env.
  getent group holdfast >/dev/null || groupadd --system holdfast
  local user
  for user in holdfast-worker holdfast-api; do
    id "$user" &>/dev/null ||
      useradd --system --shell /usr/sbin/nologin --home-dir /var/lib/holdfast --no-create-home "$user"
    usermod -aG holdfast "$user"
  done
  usermod -aG docker holdfast-worker
  install -d -m 750 -o holdfast-worker -g holdfast-worker /var/lib/holdfast
}

create_settings() {
  local domain=$1
  if [[ ! -e .env ]]; then
    say "creating secrets"
    node scripts/create-env.ts >/dev/null
    sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" .env
    sed -i "s#^DATABASE_URL=.*#DATABASE_URL=postgresql://holdfast:$(sed -n 's/^POSTGRES_PASSWORD=//p' .env)@127.0.0.1:5434/holdfast#" .env
  fi
  sed -i "s#^APPS_ORIGIN=.*#APPS_ORIGIN=https://$domain#" .env
  chown root:holdfast .env
  chmod 640 .env

  node deploy/caddy-config.ts "${arguments[@]}" >/etc/holdfast/caddy.json.new
  if ! cmp -s /etc/holdfast/caddy.json.new /etc/holdfast/caddy.json; then
    # Caddy keeps its last settings in a volume. Without it, it reads the new file, and the worker
    # then adds the apps' routes again. Certificates are in another volume and are kept.
    docker rm -f holdfast-caddy-1 &>/dev/null || true
    docker volume rm holdfast_caddy-config &>/dev/null || true
  fi
  mv /etc/holdfast/caddy.json.new /etc/holdfast/caddy.json
}

install_holdfast() {
  say "installing and building Holdfast"
  pnpm install --frozen-lockfile --reporter=silent
  pnpm --filter @holdfast/web build >/dev/null
  install -m 755 deploy/holdfast /usr/local/bin/holdfast
  local unit
  for unit in deploy/systemd/*; do
    sed "s#@NODE@#$(command -v node)#" "$unit" >"/etc/systemd/system/$(basename "$unit")"
  done
  systemctl daemon-reload
}

start_everything() {
  say "starting"
  systemctl enable -q holdfast-services holdfast-worker holdfast-api holdfast-web holdfast-backup.timer
  systemctl restart holdfast-services
  pnpm --silent db:migrate >/dev/null
  systemctl restart holdfast-worker holdfast-api holdfast-web
  systemctl start holdfast-backup.timer
  if [[ -e /etc/holdfast/monitoring ]] && ! holdfast monitoring on; then
    say "WARNING: monitoring did not start. Your apps don't need it. To try again: holdfast monitoring on"
  fi

  local try
  for try in {1..30}; do
    if curl -fs -o /dev/null http://127.0.0.1:4200/healthz && curl -fs -o /dev/null http://127.0.0.1:4300/login &&
      systemctl is-active -q holdfast-worker; then
      return
    fi
    sleep 1
  done
  journalctl -u 'holdfast-*' -n 50 --no-pager
  fail "Holdfast did not start within $try seconds. The last log lines are above"
}

main "$@"
