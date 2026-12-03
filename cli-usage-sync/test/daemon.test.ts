import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { runCli } from '../src/cli.ts';
import { sync } from '../src/collector.ts';
import { daemon } from '../src/daemon.ts';
import { refreshComplete, refreshWait } from '../src/protocol.ts';
import { schedule } from '../src/schedule.ts';
import { backlog, openLocal, paired } from '../src/state.ts';
import { CollectorError } from '../src/usage.ts';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }));
vi.mock('../src/state.ts', () => ({ openLocal: vi.fn(), paired: vi.fn(), backlog: vi.fn() }));
vi.mock('../src/collector.ts', () => ({ sync: vi.fn() }));
vi.mock('../src/protocol.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/protocol.ts')>(), refreshWait: vi.fn(), refreshComplete: vi.fn(),
}));

const mockWait = vi.mocked(refreshWait);
const mockComplete = vi.mocked(refreshComplete);
const mockSync = vi.mocked(sync);
const mockDelay = vi.mocked(delay);
const mockOpen = vi.mocked(openLocal);
const complete = { caught_up: true, known_gap: false, active_epoch: 1, batches: 1, replayed_batches: 0, events: 0, sources: [] };
const job = { request_id: '00000000-0000-4000-8000-000000000001', expires_at_utc: '2026-01-01T00:00:25.000000000Z',
  remaining_ttl_ms: 25_000, server_time_utc: '2026-01-01T00:00:00.000000000Z' };
const interval = 60_000;
let wall: number, mono: number, open: number, shutdown: AbortController;
const time = (ms: number, monotonicMs = ms) => { wall += ms; mono += monotonicMs; };
const run = () => daemon('state', 'home', interval, shutdown.signal);
const stop = () => { shutdown.abort(); return null; };

beforeEach(() => {
  vi.resetAllMocks();
  wall = 1_000_000;
  mono = 0;
  open = 0;
  shutdown = new AbortController();
  vi.spyOn(Date, 'now').mockImplementation(() => wall);
  vi.spyOn(performance, 'now').mockImplementation(() => mono);
  mockOpen.mockImplementation(() => {
    open++;
    return { [Symbol.dispose]: () => { open--; } } as ReturnType<typeof openLocal>;
  });
  vi.mocked(paired).mockReturnValue({ relay: 'https://relay.invalid', token: 'a'.repeat(43), installation_id: 'fixture' } as ReturnType<typeof paired>);
  vi.mocked(backlog).mockReturnValue(0);
  mockDelay.mockImplementation(async ms => { time(ms!); });
  mockComplete.mockResolvedValue(true);
  mockSync.mockResolvedValue(complete);
  mockWait.mockImplementation(async () => stop());
});
afterEach(() => vi.restoreAllMocks());

test('loads pairing once, closes SQLite before the first poll and aborts its only idle request on shutdown', async () => {
  mockWait.mockImplementationOnce(async () => {
    expect(open).toBe(0);
    expect(mockOpen.mock.calls).toEqual([['state', 'read']]);
    return null;
  }).mockImplementationOnce(async (_local, signal) => {
    expect(open).toBe(0);
    signal.addEventListener('abort', () => expect(signal.aborted).toBe(true), { once: true });
    stop();
    throw new CollectorError('relay_transport_failed');
  });
  await run();
  expect(mockWait).toHaveBeenCalledTimes(2);
  expect(mockOpen.mock.calls).toEqual([['state', 'read']]);
  expect(paired).toHaveBeenCalledTimes(1);
  expect(mockSync).not.toHaveBeenCalled();
  expect(mockDelay).not.toHaveBeenCalled();
});

test('drains and closes the DB before acknowledgment and resets the fallback after both kinds of successful sync', async () => {
  const collectionTimes: number[] = [];
  mockSync.mockImplementation(async () => {
    expect(open).toBe(1);
    collectionTimes.push(mono);
    time(2_000);
    return complete;
  });
  mockWait.mockImplementationOnce(async () => { time(20_000); return job; })
    .mockImplementationOnce(async () => { time(40_000); return null; })
    .mockImplementationOnce(async () => { time(20_000); return null; })
    .mockImplementationOnce(async () => { time(59_999); return null; });
  mockComplete.mockImplementationOnce(async (_local, receipt) => {
    expect(open).toBe(0);
    expect(backlog).toHaveBeenCalledTimes(1);
    expect(receipt).toEqual({ request_id: job.request_id, status: 'completed' });
    return true;
  });
  await run();
  expect(collectionTimes).toEqual([20_000, 82_000]);
  expect(mockOpen.mock.calls).toEqual([['state', 'read'], ['state', 'sync'], ['state', 'sync']]);
  expect(open).toBe(0);
});

test.each(['collector_busy', 'outbox_pending', 'snapshot_incomplete', 'unexpected'])('returns a safe failure receipt for %s', async reason => {
  mockWait.mockResolvedValueOnce(job);
  if (reason === 'outbox_pending') vi.mocked(backlog).mockReturnValue(1);
  else if (reason === 'snapshot_incomplete') mockSync.mockResolvedValueOnce({ ...complete, caught_up: false, staging_epoch: 2, ok: false });
  else mockSync.mockRejectedValueOnce(new CollectorError(reason));
  await run();
  expect(mockComplete).toHaveBeenCalledWith(expect.anything(), {
    request_id: job.request_id, status: 'failed', error_code: reason === 'collector_busy' ? 'collector_busy' : 'sync_failed',
  }, expect.anything());
  expect(open).toBe(0);
});

test('retries a lost completion and handles redelivery without collecting twice', async () => {
  mockWait.mockResolvedValueOnce(job).mockResolvedValueOnce(job);
  mockComplete.mockRejectedValueOnce(new CollectorError('relay_transport_failed'));
  await run();
  expect(mockSync).toHaveBeenCalledTimes(1);
  expect(mockDelay.mock.calls.map(([ms]) => ms)).toEqual([1_000]);
  expect(mockComplete).toHaveBeenCalledTimes(3);
});

test('a successful completion retry resets the next poll failure to the initial backoff', async () => {
  const error = new CollectorError('relay_transport_failed');
  mockWait.mockResolvedValueOnce(job).mockRejectedValueOnce(error);
  mockComplete.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
  await run();
  expect(mockComplete).toHaveBeenCalledTimes(3);
  expect(mockDelay.mock.calls.map(([ms]) => ms)).toEqual([1_000, 2_000, 1_000]);
});

test.each([[401, 'invalid_credential'], [403, 'insufficient_scope']] as const)('stops on genuine Relay auth error %s', async (status, code) => {
  mockWait.mockRejectedValueOnce(new CollectorError(code, status));
  await expect(run()).rejects.toMatchObject({ message: code, status });
  expect(mockWait).toHaveBeenCalledTimes(1);
  expect(mockDelay).not.toHaveBeenCalled();
  expect(open).toBe(0);
});

test('backs off 1s to 60s after transient errors and resets on both idle and job responses', async () => {
  const errors = [new CollectorError('relay_rejected', 403), new CollectorError('relay_transport_failed'),
    new CollectorError('relay_rejected', 503), ...Array(5).fill(new CollectorError('relay_transport_failed'))];
  for (const error of errors) mockWait.mockRejectedValueOnce(error);
  mockWait.mockResolvedValueOnce(null).mockRejectedValueOnce(errors[0]).mockResolvedValueOnce(job).mockRejectedValueOnce(errors[0]);
  // Keep the simulated fallback interval beyond the retry sequence.
  await daemon('state', 'home', 30 * interval, shutdown.signal);
  expect(mockDelay.mock.calls.map(([ms]) => ms)).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 1000, 1000]);
});

test('a wake during backoff reconnects immediately and runs a due fallback based on wall time', async () => {
  const error = new CollectorError('relay_transport_failed');
  mockWait.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
  mockDelay.mockImplementationOnce(async () => { time(10_000, 100); })
    .mockImplementationOnce(async () => { time(70_000, 100); });
  await run();
  expect(mockDelay.mock.calls.map(([ms]) => ms)).toEqual([1000, 1000]);
  expect(mockWait).toHaveBeenCalledTimes(3);
  expect(mockSync).toHaveBeenCalledTimes(1);
  expect(mockOpen.mock.calls).toEqual([['state', 'read'], ['state', 'sync']]);
});

test('a failed periodic collection does not busy-loop and a sync auth failure reports failure then stops', async () => {
  mockWait.mockImplementationOnce(async () => { time(interval); return null; }).mockResolvedValueOnce(job);
  mockSync.mockRejectedValueOnce(new CollectorError('collector_busy')).mockRejectedValueOnce(new CollectorError('invalid_credential', 401));
  await expect(run()).rejects.toThrow('invalid_credential');
  expect(mockSync).toHaveBeenCalledTimes(2);
  expect(mockWait).toHaveBeenCalledTimes(2);
  expect(mockComplete).toHaveBeenCalledWith(expect.anything(), {
    request_id: job.request_id, status: 'failed', error_code: 'sync_failed',
  }, expect.anything());
});

test('periodic retry backs off without blocking polls and starts a new interval only on success', async () => {
  const attempts: number[] = [];
  mockSync.mockImplementation(async () => {
    attempts.push(mono);
    if (attempts.length <= 2) throw new CollectorError('collector_busy');
    return complete;
  });
  mockWait.mockImplementationOnce(async () => { time(interval); return null; })
    .mockImplementationOnce(async () => { expect(open).toBe(0); time(1_000); return null; })
    .mockImplementationOnce(async () => { expect(open).toBe(0); time(2_000); return null; })
    .mockImplementationOnce(async () => { time(interval - 1); return null; })
    .mockImplementationOnce(async () => { time(1); return null; });
  await run();
  expect(attempts).toEqual([60_000, 61_000, 63_000, 123_000]);
});

test('an on-demand failure at the fallback deadline sends its receipt and retries on the periodic backoff', async () => {
  const attempts: number[] = [];
  mockSync.mockImplementation(async () => {
    attempts.push(mono);
    if (attempts.length === 1) throw new CollectorError('collector_busy');
    return complete;
  });
  mockWait.mockImplementationOnce(async () => { time(interval); return job; })
    .mockImplementationOnce(async () => { time(1_000); return null; });
  mockComplete.mockImplementationOnce(async (_local, receipt) => {
    expect(attempts).toEqual([interval]);
    expect(receipt.status).toBe('failed');
    return true;
  });
  await run();
  expect(attempts).toEqual([interval, interval + 1_000]);
});

test('daemon arguments enforce the documented minute range and SIGTERM ends a parked CLI', async () => {
  expect(await runCli(['--help'])).toMatchObject({ help: expect.stringContaining('daemon [--interval-minutes <1..1440>]') });
  for (const args of [['--interval-minutes'], ...['0', '1441', '1.5', '1e2', '15 ', '9007199254740992'].map(value => ['--interval-minutes', value]),
    ['--unknown-flag', '15'], ['--interval-minutes', '15', 'extra']]) {
    await expect(runCli(['daemon', ...args])).rejects.toThrow('invalid_command');
  }
  expect(mockOpen).not.toHaveBeenCalled();
  for (const args of [[], ['--interval-minutes', '1'], ['--interval-minutes', '1440']]) {
    mockWait.mockImplementationOnce(async (_local, signal) => {
      process.emit('SIGTERM', 'SIGTERM');
      expect(signal.aborted).toBe(true);
      return null;
    });
    expect(await runCli(['daemon', ...args], { directory: 'state', home: 'home' })).toEqual({ ok: true });
  }
});

test('scheduler templates run one low-priority, unlimited daemon on user login', () => {
  const templates = schedule('state directory');
  const windows = templates.windows_schtasks_powershell;
  for (const [name, value] of Object.entries({
    LogonType: 'InteractiveToken', RunLevel: 'LeastPrivilege', MultipleInstancesPolicy: 'IgnoreNew', Priority: '8',
    WakeToRun: 'false', DisallowStartIfOnBatteries: 'false', StopIfGoingOnBatteries: 'false', ExecutionTimeLimit: 'PT0S',
    StartWhenAvailable: 'true',
  })) expect(windows).toContain(`<${name}>${value}</${name}>`);
  expect(windows).toContain('<LogonTrigger><Enabled>true</Enabled><UserId>__OWNER_SID__</UserId></LogonTrigger>');
  expect(windows).toContain('-WindowStyle Hidden');
  expect(windows).toContain('schtasks.exe /Create /F /TN SubPulse-CLI-Usage /XML "$taskFile"');
  expect(windows).not.toContain('<CalendarTrigger>');
  const encoded = /-EncodedCommand (\S+)<\/Arguments>/.exec(windows)?.[1];
  expect(Buffer.from(encoded!, 'base64').toString('utf16le')).toContain('daemon --interval-minutes 30');
  expect(templates.linux_systemd_service).toContain('Type=simple\nNice=10\nRestart=on-failure\nRestartSec=10');
  expect(templates.linux_systemd_service).toContain('daemon --interval-minutes 30\n[Install]\nWantedBy=default.target');
});
