import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { requireScope } from './auth.ts';
import type { Principal } from './auth.ts';
import { bad, fail, Fault, id, iso, keys, record } from './contract.ts';
import { sourceFor } from './ledger.ts';

export type RefreshOptions = {
  waitMs?: number; phoneWaitMs?: number; cooldownMs?: number; ttlMs?: number; graceMs?: number;
  desktopLimit?: number; phoneLimit?: number; workspacePhoneLimit?: number;
};
type Outcome = 'completed' | 'failed';
type Owner = { workspace: string; principal: string };
type Job = Owner & {
  request: string; expires: number; delivered: boolean;
  status?: Outcome; finished?: number; listeners: Set<() => void>;
};
type Poll = Owner & { wake: (job?: Job) => void };
type Grace = Owner & { until: number };

export function createRefreshCoordinator(db: DatabaseSync, clock: () => number, {
  waitMs = 25_000, phoneWaitMs = 6_000, cooldownMs = 30_000, ttlMs = 25_000, graceMs = 5_000,
  desktopLimit = 64, phoneLimit = 64, workspacePhoneLimit = 16,
}: RefreshOptions = {}) {
  const parked = new Map<string, Poll>();
  const grace = new Map<string, Grace>();
  const active = new Map<string, Job>();
  // Keep cooldown independently of the capped receipt cache.
  const cooldown = new Map<string, number>();
  const receipts = new Map<string, number>();
  const phones = new Map<string, number>();
  const shutdown = new Set<() => void>();
  let phoneCount = 0;
  let closed = false;

  const writer = (principal: Principal) => sourceFor(db, principal, principal.allowed_source_id).source_id;
  const owner = (principal: Principal): Owner => ({ workspace: principal.workspace_id, principal: principal.principal_id });
  const matches = (entry: Owner | undefined, principal: Principal) =>
    entry?.workspace === principal.workspace_id && entry.principal === principal.principal_id;
  const receiptKey = (principal: Principal, source: string, request: string) =>
    JSON.stringify([principal.workspace_id, principal.principal_id, source, request]);

  function clean(now: number) {
    for (const [source, entry] of grace) if (entry.until <= now) grace.delete(source);
    for (const [source, job] of active) if (job.expires <= now) active.delete(source);
    for (const [source, until] of cooldown) if (until <= now) cooldown.delete(source);
    for (const [key, until] of receipts) if (until <= now) receipts.delete(key);
  }

  function markGrace(source: string, who: Owner) {
    if (closed) return;
    grace.delete(source);
    if (grace.size >= desktopLimit) grace.delete(grace.keys().next().value!);
    grace.set(source, { ...who, until: clock() + graceMs });
  }

  function pollResult(job: Job, now: number, onFinish: (callback: () => void) => void) {
    onFinish(() => { job.delivered = true; });
    return { request_id: job.request, expires_at_utc: iso(job.expires), remaining_ttl_ms: job.expires - now };
  }

  async function wait(principal: Principal, signal: AbortSignal, park: () => void, onFinish: (callback: () => void) => void) {
    const source = writer(principal);
    const now = clock();
    if (closed) return fail(503, 'busy');
    const older = parked.get(source);
    older?.wake();
    grace.delete(source);
    const pending = active.get(source);
    if (pending && matches(pending, principal) && pending.expires > now) return pollResult(pending, now, onFinish);
    if (parked.size >= desktopLimit) return fail(503, 'busy');
    park();
    return new Promise<ReturnType<typeof pollResult> | 'idle' | 'superseded' | null>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        shutdown.delete(stop);
        if (parked.get(source) === entry) parked.delete(source);
      };
      const cancel = () => { cleanup(); resolve(null); };
      const stop = () => { cleanup(); reject(new Fault(503, 'busy')); };
      const entry: Poll = { ...owner(principal), wake(job) {
        cleanup();
        resolve(job ? pollResult(job, clock(), onFinish) : 'superseded');
      } };
      parked.set(source, entry);
      timer = setTimeout(() => {
        cleanup();
        onFinish(() => markGrace(source, owner(principal)));
        resolve('idle');
      }, waitMs);
      shutdown.add(stop);
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
    });
  }

  async function trigger(principal: Principal, input: unknown, signal: AbortSignal, park: () => void) {
    requireScope(principal, 'usage:read');
    const raw = record(input);
    keys(raw, ['source_id']);
    const workspace = principal.workspace_id;
    const target = raw.source_id === undefined ? undefined : id(raw.source_id);
    if (target && !db.prepare('SELECT 1 FROM sources WHERE workspace_id=? AND source_id=?').get(workspace, target))
      return fail(404, 'source_not_found');
    if (closed) return fail(503, 'busy');
    const now = clock();
    clean(now);
    const availability = db.prepare(`SELECT 1 FROM principals WHERE principal_id=? AND workspace_id=? AND allowed_source_id=?
      AND scope='usage:write:self' AND revoked_at_utc IS NULL AND (expires_at_utc IS NULL OR expires_at_utc>?)`);
    const candidates = target ? [target] : new Set([...parked.keys(), ...grace.keys(), ...active.keys()]);
    const cooling: string[] = [];
    const joining: [string, Job][] = [];
    const fresh: [string, Owner][] = [];
    for (const source of candidates) {
      const job = active.get(source);
      const presence = parked.get(source) ?? grace.get(source) ?? (job?.delivered ? job : undefined);
      if (!presence || presence.workspace !== workspace ||
          !availability.get(presence.principal, workspace, source, iso(now))) continue;
      if (job?.principal === presence.principal) joining.push([source, job]);
      else if (cooldown.has(source)) cooling.push(source);
      else fresh.push([source, presence]);
    }
    const cooled = cooling.map(source_id => ({ source_id, status: 'cooldown' }));
    if (!joining.length && !fresh.length) {
      if (!cooling.length) return { status: 'offline', sources: [] };
      return { status: 'cooldown', sources: cooled,
        retry_after_sec: Math.ceil(Math.min(...cooling.map(source => cooldown.get(source)! - now)) / 1000) };
    }
    if (phoneCount >= phoneLimit || (phones.get(workspace) ?? 0) >= workspacePhoneLimit ||
        active.size + cooldown.size + fresh.length > 256) return fail(503, 'busy');
    if (signal.aborted) return null;
    // Newly targeted sources share an ID. Already-running sources keep theirs.
    const request = fresh.length ? randomUUID() : joining[0]![1].request;
    for (const [source, who] of fresh) {
      const job: Job = { ...who, request, expires: now + ttlMs, delivered: false, listeners: new Set() };
      joining.push([source, job]);
      active.set(source, job);
      parked.get(source)?.wake(job);
    }
    park();
    phoneCount++;
    phones.set(workspace, (phones.get(workspace) ?? 0) + 1);
    try {
      const finished = await new Promise<boolean>((resolve, reject) => {
        const finish = (value: boolean) => { cleanup(); resolve(value); };
        const check = () => { if (joining.every(([, job]) => job.status !== undefined)) finish(true); };
        const cancel = () => finish(false);
        const stop = () => { cleanup(); reject(new Fault(503, 'busy')); };
        const cleanup = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', cancel);
          shutdown.delete(stop);
          for (const [, job] of joining) job.listeners.delete(check);
        };
        const timer = setTimeout(() => finish(true), phoneWaitMs);
        for (const [, job] of joining) job.listeners.add(check);
        shutdown.add(stop);
        signal.addEventListener('abort', cancel, { once: true });
      });
      if (!finished) return null;
      const status = joining.some(([, job]) => !job.status) ? 'timeout' :
        joining.some(([, job]) => job.status === 'failed') ? 'failed' : 'completed';
      const sources = joining.map(([source_id, job]) => ({
        source_id, status: job.status ?? 'timeout', ...(job.finished === undefined ? {} : { completed_at_utc: iso(job.finished) }),
      }));
      return { status, request_id: request, sources: [...sources, ...cooled] };
    } finally {
      phoneCount--;
      const remaining = phones.get(workspace)! - 1;
      if (remaining) phones.set(workspace, remaining);
      else phones.delete(workspace);
    }
  }

  function complete(principal: Principal, input: unknown) {
    const source = writer(principal);
    const raw = record(input);
    keys(raw, ['request_id', 'status', 'error_code']);
    const request_id = id(raw.request_id);
    if (!/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(request_id)) return bad();
    const { status, error_code } = raw;
    if (status !== 'completed' && status !== 'failed') return bad();
    if (error_code !== undefined && (typeof error_code !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(error_code))) return bad();
    const now = clock();
    clean(now);
    const key = receiptKey(principal, source, request_id);
    if (receipts.has(key)) return { acknowledged: true, request_id };
    const job = active.get(source);
    if (!job || !job.delivered || job.request !== request_id || !matches(job, principal)) return { acknowledged: false, request_id };
    active.delete(source);
    cooldown.set(source, now + cooldownMs);
    job.status = status;
    job.finished = now;
    if (receipts.size >= 256) receipts.delete(receipts.keys().next().value!);
    receipts.set(key, now + 5 * 60_000);
    markGrace(source, owner(principal));
    for (const check of job.listeners) check();
    return { acknowledged: true, request_id };
  }

  function close() {
    closed = true;
    for (const stop of shutdown) stop();
    grace.clear();
    active.clear();
    cooldown.clear();
    receipts.clear();
  }

  return { wait, trigger, complete, close };
}
