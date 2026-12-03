import { afterEach, expect, test, vi } from 'vitest';
import { isRefreshAuthError, refreshComplete, refreshWait } from '../src/protocol.ts';

const local = { relay: 'https://relay.example.test', token: 'a'.repeat(43), installation_id: 'fixture' };
const time = '2026-12-02T01:00:00.000000000Z';
const job = { request_id: 'ca761d8e-5f2d-4a38-904a-4a9e6b656b46', expires_at_utc: '2026-12-02T01:00:25.000000000Z',
  remaining_ttl_ms: 25_000, server_time_utc: time };
afterEach(() => vi.unstubAllGlobals());

test('round-trips an idle poll, a job and its completion without redirecting the Bearer credential', async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(job))
    .mockResolvedValueOnce(Response.json({ acknowledged: true, request_id: job.request_id, server_time_utc: time }));
  vi.stubGlobal('fetch', fetcher);
  const signal = new AbortController().signal;
  expect(await refreshWait(local, signal)).toBeNull();
  expect(await refreshWait(local, signal)).toEqual(job);
  const receipt = { request_id: job.request_id, status: 'failed', error_code: 'collector_busy' } as const;
  expect(await refreshComplete(local, receipt, signal)).toBe(true);
  expect(fetcher).toHaveBeenNthCalledWith(1, `${local.relay}/v1/usage/refresh-wait`, expect.objectContaining({
    redirect: 'error', headers: { Accept: 'application/json', Authorization: `Bearer ${local.token}` },
  }));
  expect(fetcher).toHaveBeenNthCalledWith(3, `${local.relay}/v1/usage/refresh-complete`, expect.objectContaining({
    method: 'POST', redirect: 'error', body: JSON.stringify(receipt),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${local.token}` },
  }));
});

test('distinguishes exact Relay 401/403 JSON codes from proxy responses and rejects malformed success payloads', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const signal = new AbortController().signal;
  const waitError = () => refreshWait(local, signal).catch(error => error);
  for (const [status, error] of [[401, 'invalid_credential'], [403, 'insufficient_scope']] as const) {
    fetcher.mockResolvedValueOnce(Response.json({ error }, { status }));
    expect(isRefreshAuthError(await waitError())).toBe(true);
  }
  for (const response of [new Response('proxy denied', { status: 403 }), Response.json({ error: 'unavailable' }, { status: 503 }),
    Response.json({ error: 'insufficient_scope' }, { status: 401 })]) {
    fetcher.mockResolvedValueOnce(response);
    expect(isRefreshAuthError(await waitError())).toBe(false);
  }
  for (const payload of [{ ...job, request_id: 'unknown' }, { ...job, remaining_ttl_ms: 0 },
    { ...job, expires_at_utc: time }, { ...job, server_time_utc: null }]) {
    fetcher.mockResolvedValueOnce(Response.json(payload));
    await expect(refreshWait(local, signal)).rejects.toThrow('invalid_relay_response');
  }
});

test('refresh-wait composes its 35-second network timeout with shutdown', async () => {
  const timeout = AbortSignal.timeout;
  const fakeTimeout = new AbortController();
  const requested: number[] = [];
  const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    requested.push(ms);
    return ms === 35_000 ? fakeTimeout.signal : timeout(ms);
  });
  try {
    vi.stubGlobal('fetch', (_url: string, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
    }));
    const shutdown = new AbortController();
    const stopped = refreshWait(local, shutdown.signal);
    shutdown.abort();
    await expect(stopped).rejects.toThrow('relay_transport_failed');
    const timedOut = refreshWait(local, new AbortController().signal);
    fakeTimeout.abort();
    await expect(timedOut).rejects.toThrow('relay_transport_failed');
    expect(requested).toEqual([35_000, 35_000]);
  } finally {
    spy.mockRestore();
  }
});
