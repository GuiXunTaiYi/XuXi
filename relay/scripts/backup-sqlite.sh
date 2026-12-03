#!/usr/bin/env bash
set -euo pipefail
umask 077

dry_run=0
if [[ $# -eq 1 && $1 == --dry-run ]]; then
  dry_run=1
elif [[ $# -ne 0 ]]; then
  echo 'Usage: DB_PATH=... BACKUP_DIR=... [RETENTION_DAYS=30] backup-sqlite.sh [--dry-run]' >&2
  exit 2
fi

: "${DB_PATH:?Set DB_PATH to the source SQLite file}"
: "${BACKUP_DIR:?Set BACKUP_DIR to the destination directory}"
retention=${RETENTION_DAYS:-30}
[[ $retention =~ ^(0|[1-9][0-9]{0,4})$ ]] || { echo 'Invalid RETENTION_DAYS' >&2; exit 2; }
[[ -f $DB_PATH && ! -L $DB_PATH && -r $DB_PATH ]] || { echo 'Source must be a readable SQLite file' >&2; exit 2; }
source_dir=$(cd -- "$(dirname -- "$DB_PATH")" && pwd -P)
source_db="$source_dir/$(basename -- "$DB_PATH")"
[[ ! -L $BACKUP_DIR && ( ! -e $BACKUP_DIR || -d $BACKUP_DIR ) ]] || {
  echo 'Backup destination must be a physical directory' >&2
  exit 2
}
if (( dry_run )); then
  printf 'Would create and verify a SQLite backup with %s days of retention (0 disables pruning).\n' "$retention"
  exit 0
fi

for required in sqlite3 sha256sum; do command -v "$required" >/dev/null; done
mkdir -p -- "$BACKUP_DIR"
backup_dir=$(cd -- "$BACKUP_DIR" && pwd -P)
stamp=$(date -u '+%Y%m%dT%H%M%SZ')
stage=$(mktemp -d "$backup_dir/.relay-$stamp.XXXXXXXX")
cleanup() {
  rm -f -- "$stage/backup.sqlite" "$stage/backup.sqlite-wal" "$stage/backup.sqlite-shm" \
    "$stage/backup.sqlite-journal" "$stage/backup.sha256"
  rmdir -- "$stage"
}
trap cleanup EXIT
(
  cd -- "$stage"
  # The dot command sees only a fixed relative filename. No caller input is parsed as SQLite shell syntax.
  sqlite3 -batch -bail -init /dev/null -readonly "$source_db" '.timeout 10000' '.backup backup.sqlite'
  [[ $(sqlite3 -batch -bail -init /dev/null backup.sqlite 'PRAGMA journal_mode=DELETE;') == delete ]] || {
    echo 'Could not make the backup a standalone database file' >&2
    exit 1
  }
  check=(sqlite3 -batch -bail -init /dev/null -readonly backup.sqlite)
  integrity=$("${check[@]}" 'PRAGMA integrity_check;')
  foreign_key_errors=$("${check[@]}" 'PRAGMA foreign_key_check;')
  [[ $integrity == ok ]] || { echo 'SQLite integrity check failed' >&2; exit 1; }
  [[ -z $foreign_key_errors ]] || { echo 'SQLite foreign key check failed' >&2; exit 1; }
  version=$("${check[@]}" 'PRAGMA user_version;')
  printf 'user_version=%s\n' "$version"
  for table in workspaces sources principals ingest_batches usage_events weekly_quota_snapshots; do
    has_table=$("${check[@]}" "SELECT count(*) FROM sqlite_schema WHERE type='table' AND name='$table';")
    if [[ $has_table == 1 ]]; then
      rows=$("${check[@]}" "SELECT count(*) FROM \"$table\";")
      printf '%s=%s\n' "$table" "$rows"
    fi
  done
  # A backup is a single file. Refuse to publish it if SQLite still needs sidecars.
  for sidecar in backup.sqlite-{wal,shm,journal}; do
    [[ ! -s $sidecar ]] || { echo 'Backup requires a SQLite sidecar' >&2; exit 1; }
    rm -f -- "$sidecar"
  done
  sha256sum backup.sqlite > backup.sha256
  cat backup.sha256
)
name=${stage##*/}
destination="$backup_dir/${name#.}"
[[ ! -e $destination && ! -L $destination ]]
mv -T -- "$stage" "$destination"
trap - EXIT
printf 'Verified backup: %s\n' "$destination"

if (( retention > 0 )); then
  find "$backup_dir" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended \
    -regex '.*/relay-[0-9]{8}T[0-9]{6}Z\.[[:alnum:]]{8}' -mtime "+$((retention - 1))" -print0 |
  while IFS= read -r -d '' expired; do
    [[ -f $expired/backup.sqlite && ! -L $expired/backup.sqlite &&
       -f $expired/backup.sha256 && ! -L $expired/backup.sha256 ]] || continue
    # Leave any manually modified backup directory alone.
    [[ $(find "$expired" -mindepth 1 -maxdepth 1 | wc -l) -eq 2 ]] || continue
    rm -f -- "$expired/backup.sqlite" "$expired/backup.sha256"
    rmdir -- "$expired" || [[ ! -d $expired ]]
  done
fi
