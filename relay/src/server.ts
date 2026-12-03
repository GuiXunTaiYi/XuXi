import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { authenticate, createPair, listPrincipals, redeem, revoke } from './auth.ts';
import { bad, fail, Fault, iso, keys, record } from './contract.ts';
import { schemaVersion, version } from './db.ts';
import { ingest, rebuild, sourceFor, sourceIssue } from './ledger.ts';
import { claim, preview, range, usage, weekly } from './query.ts';
import { createRefreshCoordinator } from './refresh.ts';
import type { RefreshOptions } from './refresh.ts';

const maxBody = 256 * 1024;
const idleTimeout = 15_000;
async function body(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') fail(415, 'json_required');
  if (Number(req.headers['content-length'] ?? 0) > maxBody) fail(413, 'body_too_large');
  const parts: Buffer[] = [];
  let size = 0;
  await new Promise<void>((resolve, reject) => {
    req.on('data', (part: Buffer) => {
      size += part.length;
      if (size <= maxBody) parts.push(part);
      else { req.pause(); reject(new Fault(413, 'body_too_large')); }
    });
    req.once('end', resolve);
    req.once('error', reject);
    req.once('aborted', reject);
  });
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown; } catch { return bad(); }
}
function send(res: ServerResponse, status: number, data: object, now: number) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    ...(status === 413 || status === 503 ? { Connection: 'close' } : {}) });
  res.end(JSON.stringify({ ...data, server_time_utc: iso(now) }));
}
const writes = new Set(['/v1/pair/redeem', '/v1/pair/codes', '/v1/usage/rebuilds', '/v1/usage/batches', '/v1/usage/source-status',
  '/v1/admin/principals/revoke', '/v1/admin/allocations', '/v1/usage/allocations/preview',
  '/v1/usage/refresh', '/v1/usage/refresh-complete']);
const reads = new Set(['/health', '/v1/me', '/v1/admin/principals', '/v1/usage/summary', '/v1/usage/coverage', '/v1/usage/unassigned',
  '/v1/usage/weekly', '/v1/usage/refresh-wait']);
export function createRelayServer(db: DatabaseSync, clock = Date.now, artifact_digest?: string, refreshOptions?: RefreshOptions) {
  let inFlight = 0;
  const refresh = createRefreshCoordinator(db, clock, refreshOptions);
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 8_000, connectionsCheckingInterval: 1_000, maxHeaderSize: 8_192 }, async (req, res) => {
    if (inFlight >= 16) { send(res, 503, { error: 'busy' }, clock()); return; }
    inFlight++;
    let counted = true;
    const releaseSlot = () => {
      if (!counted) return;
      counted = false;
      inFlight--;
    };
    try {
      if (req.headers.origin || req.headers.referer || !req.url?.startsWith('/') || req.url.startsWith('//')) fail(403, 'request_not_allowed');
      const url = new URL(req.url!, 'http://relay.invalid');
      const path = url.pathname;
      const reading = req.method === 'GET' && reads.has(path);
      const writing = req.method === 'POST' && writes.has(path);
      if (!reading && !writing) fail(404, 'not_found');
      if (url.search && !['/v1/usage/summary','/v1/usage/coverage','/v1/usage/unassigned','/v1/usage/weekly'].includes(path)) bad();
      if (path === '/health') {
        const schema_version = version(db);
        const initialized = schema_version === schemaVersion && Boolean(db.prepare('SELECT 1 FROM workspaces LIMIT 1').get());
        send(res, initialized ? 200 : 503, { ok: initialized, protocol: 'subpulse-v2', schema_version, artifact_digest }, clock());
        return;
      }
      if (path !== '/v1/pair/redeem') authenticate(db, req.headers.authorization, clock());
      const input = writing ? await body(req) : null;
      const now = clock();
      if (path === '/v1/pair/redeem') { send(res, 201, redeem(db, input, now), clock()); return; }
      const principal = authenticate(db, req.headers.authorization, now);
      if (path === '/v1/usage/refresh' || path === '/v1/usage/refresh-wait') {
        if (req.aborted || res.destroyed) return;
        const aborted = new AbortController();
        const cancel = () => aborted.abort();
        const requestClose = () => { if (!req.complete) cancel(); };
        req.once('aborted', cancel);
        req.once('close', requestClose);
        res.once('close', cancel);
        const desktop = path === '/v1/usage/refresh-wait';
        const park = () => {
          releaseSlot();
          if (desktop) res.setTimeout(Math.max(35_000, (refreshOptions?.waitMs ?? 25_000) + 5_000));
        };
        const refreshResult = await (desktop
          ? refresh.wait(principal, aborted.signal, park, callback => { res.once('finish', callback); })
          : refresh.trigger(principal, input, aborted.signal, park)).finally(() => {
          if (desktop && !counted && !res.destroyed) res.setTimeout(idleTimeout);
          req.off('aborted', cancel);
          req.off('close', requestClose);
          res.off('close', cancel);
        });
        if (aborted.signal.aborted || res.destroyed || refreshResult === null) return;
        if (refreshResult === 'idle' || refreshResult === 'superseded') {
          res.writeHead(204, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
            ...(refreshResult === 'superseded' ? { Connection: 'close' } : {}) });
          res.end();
        } else send(res, 200, refreshResult, clock());
        return;
      }
      let result: object;
      switch (path) {
        case '/v1/me': {
          const source = principal.allowed_source_id ? sourceFor(db, principal, principal.allowed_source_id) : null;
          result = { ...principal, active_epoch: source?.active_epoch ?? null, staging_epoch: source?.staging_epoch ?? null };
          break;
        }
        case '/v1/pair/codes': result = createPair(db, principal, input, now); break;
        case '/v1/admin/principals': result = { principals: listPrincipals(db, principal) }; break;
        case '/v1/admin/principals/revoke': {
          const raw = record(input); keys(raw, ['principal_id']); result = revoke(db, principal, raw.principal_id, now); break;
        }
        case '/v1/admin/allocations': result = claim(db, principal, input); break;
        case '/v1/usage/allocations/preview': result = preview(db, principal, input, now); break;
        case '/v1/usage/rebuilds': result = rebuild(db, principal, input, now); break;
        case '/v1/usage/source-status': result = sourceIssue(db, principal, input, now); break;
        case '/v1/usage/batches': result = ingest(db, principal, input, now); break;
        case '/v1/usage/refresh-complete': result = refresh.complete(principal, input); break;
        case '/v1/usage/weekly': result = weekly(db, principal, url.searchParams, now); break;
        default: {
          const summary = usage(db, principal, range(url.searchParams, now), now);
          if (path === '/v1/usage/coverage') result = { sources: summary.sources, from: summary.from, to: summary.to };
          else if (path === '/v1/usage/unassigned') result = { unassigned: summary.unassigned, from: summary.from, to: summary.to };
          else result = summary;
        }
      }
      send(res, 200, result, clock());
    } catch (error) {
      if (!res.headersSent && !res.destroyed) send(res, error instanceof Fault ? error.status : 500,
        { error: error instanceof Fault ? error.message : 'internal_error' }, clock());
    } finally { releaseSlot(); }
  });
  server.setTimeout(idleTimeout, socket => socket.destroy());
  const close = server.close.bind(server);
  // The close event only fires after HTTP connections have drained.
  server.close = callback => { refresh.close(); return close(callback); };
  server.on('close', refresh.close);
  return server;
}
