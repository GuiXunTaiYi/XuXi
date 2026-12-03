# SubPulse Relay

Relay runs on Node.js 24+ using built-in SQLite. Install development dependencies with `pnpm install --frozen-lockfile` and run `pnpm test`.

For a local setup, create a private state directory and set `RELAY_DB` to a SQLite file in it. Set `RELAY_HOST=127.0.0.1` and `RELAY_PORT=8787`, or use the values in `.env.example`. Export variables in your shell or pass an environment file with Node's `--env-file` flag.

```sh
umask 077
export RELAY_DB="$PWD/state/relay.sqlite"
mkdir -p "$(dirname "$RELAY_DB")"
node src/cli.ts init > state/bootstrap-admin.json
node src/main.ts
```

The first initialization receipt contains an administrator credential. Store it securely and remove the receipt after capture. Avoid redirecting a repeated initialization over the original receipt. Provide the credential through `RELAY_ADMIN_TOKEN` when running administrator commands with `node src/cli.ts`. Pair writers and readers with separate one-time codes and review or revoke principals as needed.

For Linux with systemd, review `deploy/bootstrap-linux.sh` and its unit before using the installer. The installer provisions a dedicated user and service and checks the local health endpoint. Keep the listener on loopback behind a TLS reverse proxy. Use `https://relay.example.com` as the public origin in examples. Set `RELAY_BEHIND_TLS_PROXY=1` for the TLS proxy configuration.

Check `GET /health` for service availability and use a securely supplied scoped credential on `GET /v1/me` to verify authorization. Run `DB_PATH="$RELAY_DB" BACKUP_DIR=/path/to/private/backups bash scripts/backup-sqlite.sh --dry-run` to preview backups, then repeat without the flag. Keep verified backups off-host under restricted permissions and rehearse restoration before upgrades.
