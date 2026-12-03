import { resolve } from 'node:path';
import { openDb } from './db.ts';
import { createRelayServer } from './server.ts';

try {
  const port = Number(process.env.RELAY_PORT ?? '8787');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid_port');
  const host = process.env.RELAY_HOST ?? '127.0.0.1';
  if (!['127.0.0.1', '::1'].includes(host) && process.env.RELAY_BEHIND_TLS_PROXY !== '1') throw new Error('tls_proxy_required');
  const artifact = process.env.RELAY_ARTIFACT_DIGEST;
  if (artifact && !/^[a-f0-9]{64}$/.test(artifact)) throw new Error('invalid_artifact_digest');
  const db = openDb(resolve(process.env.RELAY_DB ?? 'state/relay.sqlite'));
  const server = createRelayServer(db, Date.now, artifact);
  server.on('error', () => { process.stderr.write('relay_listen_failed\n'); db.close(); process.exitCode = 1; });
  server.listen(port, host, () => process.stdout.write('relay_ready\n'));
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => server.close(() => db.close()));
} catch { process.stderr.write('relay_start_failed: run relay-cli doctor\n'); process.exitCode = 1; }
