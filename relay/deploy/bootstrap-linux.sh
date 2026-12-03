#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
[[ $# == 0 && $EUID == 0 ]] || { echo 'Usage: sudo bash deploy/bootstrap-linux.sh' >&2; exit 2; }
for required in node curl flock sha256sum systemctl runuser useradd install cmp; do command -v "$required" >/dev/null; done
node -e 'if(+process.versions.node.split(".")[0]<24) process.exit(1); require("node:sqlite")'
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
base=/opt/subpulse-relay
etc=/etc/subpulse-relay
state=/var/lib/subpulse-relay
service=subpulse-relay.service
unit=/etc/systemd/system/$service
user=subpulse-relay
exec 9>/run/lock/subpulse-relay.deploy.lock
flock -n 9 || { echo 'deploy_busy' >&2; exit 1; }
for path in "$base" "$etc" "$state" "$unit"; do
  [[ ! -L "$path" ]] || { echo 'managed_path_is_symlink' >&2; exit 1; }
done
if [[ ! -f "$base/.managed" ]]; then
  for path in "$base" "$etc" "$state" "$unit"; do
    [[ ! -e "$path" ]] || { echo 'refusing_to_adopt_unmanaged_installation' >&2; exit 1; }
  done
  if id "$user" >/dev/null 2>&1; then echo 'refusing_to_adopt_unmanaged_service_account' >&2; exit 1; fi
  install -d -m 0755 "$base"
  printf '%s\n' subpulse-relay-v1 > "$base/.managed"
fi
if ! id "$user" >/dev/null 2>&1; then useradd --system --user-group --home-dir "$state" --shell /usr/sbin/nologin "$user"; fi
install -d -m 0755 "$base/releases"
install -d -m 0700 "$etc"
install -d -m 0700 -o "$user" -g "$user" "$state"
if [[ ! -e "$etc/relay.env" ]]; then
  printf 'RELAY_DB=%s/relay.sqlite\nRELAY_HOST=127.0.0.1\nRELAY_PORT=8787\nRELAY_BEHIND_TLS_PROXY=0\n' "$state" > "$etc/relay.env"
fi
artifact=$(cd "$root"; sha256sum package.json src/*.ts deploy/subpulse-relay.service | sha256sum | cut -d ' ' -f 1)
[[ -z ${RELAY_ARTIFACT_SHA256:-} || $RELAY_ARTIFACT_SHA256 == "$artifact" ]] || { echo 'artifact_digest_mismatch' >&2; exit 1; }
release=$base/releases/$artifact
if [[ ! -d "$release" ]]; then
  candidate=$(mktemp -d "$base/releases/.stage.XXXXXXXX")
  chmod 0755 "$candidate"
  install -d -m 0755 "$candidate/src"
  install -m 0644 "$root/package.json" "$candidate/"
  install -m 0644 "$root"/src/*.ts "$candidate/src/"
  install -m 0644 "$root/deploy/$service" "$candidate/"
  mv -T -- "$candidate" "$release"
fi
check_url=${RELAY_HEALTH_URL:-http://127.0.0.1:8787/health}
[[ $check_url =~ ^http://127\.0\.0\.1:[0-9]+/health$ ]] || { echo 'invalid_local_health_url' >&2; exit 1; }
health() { curl --noproxy '*' --silent --fail --max-time 2 -- "$check_url" | node -e '
  let body="";process.stdin.on("data",chunk=>body+=chunk);process.stdin.on("end",()=>{
    try {const result=JSON.parse(body);if(result.ok===true&&result.protocol==="subpulse-v2"&&result.schema_version===Number(process.argv[1])&&result.artifact_digest===process.argv[2])return;}catch{} process.exitCode=1;
  });' "$schema" "$artifact"; }
schema=$(node --input-type=module -e 'const src=await import(process.argv[1]); console.log(src.schemaVersion)' "file://$release/src/db.ts")
previous=$(readlink "$base/current" || true)
if [[ "$previous" == "$release" ]] && systemctl is-active --quiet "$service" && health; then
  echo "already_active artifact=$artifact schema=$schema"; exit 0
fi
configured_db=$(env -u RELAY_DB node --env-file="$etc/relay.env" -p 'process.env.RELAY_DB')
[[ "$configured_db" == "$state/relay.sqlite" ]] || { echo 'invalid_managed_database_path' >&2; exit 1; }
if [[ -n "$previous" ]]; then systemctl stop "$service"; fi
receipt=$(mktemp "$etc/.init.XXXXXXXX")
if ! runuser -u "$user" -- env RELAY_DB="$configured_db" node "$release/src/cli.ts" init > "$receipt"; then
  echo 'migration_failed: service not restarted; inspect the protected configuration and database' >&2; exit 1
fi
if node -e 'process.exit(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).initialized ? 0 : 1)' "$receipt"; then
  mv -n -- "$receipt" "$etc/bootstrap-admin.json"
  [[ ! -e "$receipt" ]] || { echo 'bootstrap_receipt_collision: inspect protected init receipts' >&2; exit 1; }
  echo "First admin: $etc/bootstrap-admin.json (root only; move to a secret store, then remove)."
else
  rm -- "$receipt"
fi
next=$base/.current.$$
ln -s -- "$release" "$next"
mv -Tf -- "$next" "$base/current"
if ! cmp -s "$release/$service" "$unit"; then install -m 0644 "$release/$service" "$unit"; fi
printf 'RELAY_ARTIFACT_DIGEST=%s\n' "$artifact" > "$etc/.artifact.$$"
mv -Tf -- "$etc/.artifact.$$" "$etc/artifact.env"
systemctl daemon-reload
systemctl enable --now "$service"
for attempt in {1..20}; do
  if systemctl is-active --quiet "$service" && health; then
    printf 'deployment_id=%s\nschema_version=%s\nstep_status=verified\n' "$artifact" "$schema" > "$etc/.deployment.$$"
    mv -Tf -- "$etc/.deployment.$$" "$etc/deployment.env"
    echo "verified artifact=$artifact schema=$schema"
    exit 0
  fi
  sleep 1
done
systemctl stop "$service"
echo "readiness_failed: service stopped; candidate=$artifact previous=${previous##*/}. Do not roll back code across an incompatible migration; see README." >&2
exit 1
