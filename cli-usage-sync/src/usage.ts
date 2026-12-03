import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

export class CollectorError extends Error {
  readonly status?: number;

  constructor(code: string, status?: number) {
    super(code);
    this.status = status;
  }
}

export function fail(code: string): never { throw new CollectorError(code); }
export const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const pseudonym = (salt: string, domain: string, value: string) =>
  createHmac('sha256', salt).update(domain).update('\0').update(value).digest('hex');
export const isHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const isUuid = (value: unknown): value is string => typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
export const isDecimal = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]{0,39})$/.test(value);

export function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function exactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const data = object(value);
  if (data) return `{${Object.keys(data).sort().map(key => `${JSON.stringify(key)}:${canonical(data[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

export function instant(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const match = /^(\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d{1,9}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value)) || !Number.isFinite(Date.parse(`${match[1]}Z`)) ||
      !new Date(`${match[1]}Z`).toISOString().startsWith(`${match[1]}.`)) return;
  const utc = new Date(Date.parse(value)).toISOString();
  if (utc.length === 24) return `${utc.slice(0, 19)}.${(match[2] ?? '').padEnd(9, '0')}Z`;
}

export const utc = (time: number) => new Date(time).toISOString().replace(/Z$/, '000000Z');
export const sources = ['claude-cage', 'codex', 'kimi-code', 'claude-code', 'cc-switch'] as const;
export type Source = typeof sources[number];
export type LogSource = Exclude<Source, 'cc-switch'>;
export const defaultSources: readonly Source[] = sources.slice(0, 3);
export const isSource = (value: unknown): value is Source => sources.some(source => source === value);
export const ccSwitchProviders = {
  codex: 'openai', 'kimi-code': 'moonshot', agy: 'google', opencode: 'opencode', dsh: 'dsh', zcode: 'zcode',
} as const;
export type CcSwitchService = keyof typeof ccSwitchProviders;
export type ServiceKind = LogSource | CcSwitchService;
export const providers: Record<ServiceKind, string> = {
  ...ccSwitchProviders, 'claude-cage': 'anthropic', 'claude-code': 'anthropic',
};
export const isServiceKind = (value: unknown): value is ServiceKind =>
  typeof value === 'string' && Object.hasOwn(providers, value);
export const isCcSwitchService = (value: unknown): value is CcSwitchService =>
  typeof value === 'string' && Object.hasOwn(ccSwitchProviders, value);
export const ccSwitchVersion = 'cc-switch-v1';
export const meters = ['input_uncached', 'cache_read', 'cache_write_5m', 'cache_write_1h', 'output_tokens',
  'reasoning_tokens', 'request_count', 'attempt_count'] as const;
export type Meter = typeof meters[number];
export type Amounts = Record<Meter, string>;
export const billable = ['input_uncached', 'cache_read', 'cache_write_5m', 'cache_write_1h', 'output_tokens', 'reasoning_tokens'] as const;
type Rates = Partial<Record<typeof billable[number], string>>;
export type Pricing = { version: string; models: Map<string, Rates> };

export function count(value: unknown, optional = false): bigint {
  if (optional && value === undefined) return 0n;
  if (isDecimal(value)) return BigInt(value);
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  return fail('invalid_usage_count');
}

export function amounts(input: bigint, read: bigint, write: bigint, output: bigint, reasoning = 0n, requests = 1n): Amounts {
  return { input_uncached: String(input), cache_read: String(read), cache_write_5m: String(write), cache_write_1h: '0',
    output_tokens: String(output), reasoning_tokens: String(reasoning), request_count: String(requests), attempt_count: String(requests) };
}

const publicModels = new Set([
  'claude-sonnet-4-5', 'claude-sonnet-4-6', 'claude-opus-4-5', 'claude-opus-4-6', 'claude-haiku-4-5',
  'claude-sonnet-4-5-20250929', 'claude-opus-4-5-20251101', 'claude-haiku-4-5-20251001',
  'gpt-5', 'gpt-5-mini', 'gpt-5-codex', 'gpt-5.1-codex', 'gpt-5.2', 'gpt-5.2-codex', 'gpt-5.3-codex',
  'gpt-5.4', 'gpt-5.4-mini', 'kimi-k2', 'kimi-k2.5', 'kimi-k2.6', 'kimi-for-coding',
]);
export const isModelRef = (value: unknown) => value === null ||
  (typeof value === 'string' && (value === 'unknown' || publicModels.has(value) || /^model_[a-f0-9]{64}$/.test(value)));

export type Model = { ref: string; pricingKey: string };
export function model(value: unknown, salt: string): Model | null {
  if (typeof value !== 'string' || !value || value.length > 512) return null;
  const pricingKey = pseudonym(salt, 'model', value);
  return { ref: publicModels.has(value) ? value : `model_${pricingKey}`, pricingKey };
}

export function loadPricing(path: string, salt: string): Pricing {
  try {
    const raw = object(JSON.parse(readFileSync(path, 'utf8')));
    const rows = object(raw?.models);
    if (!raw || !rows || !exactKeys(raw, ['version', 'models']) || typeof raw.version !== 'string' ||
        !/^[a-zA-Z0-9._-]{1,80}$/.test(raw.version)) return fail('invalid_pricing_file');
    const models = new Map<string, Rates>();
    for (const [name, entry] of Object.entries(rows)) {
      const rate = object(entry);
      const key = model(name, salt)?.pricingKey;
      if (!key || !rate || !Object.keys(rate).every(meter => billable.some(item => item === meter)) ||
          !Object.values(rate).every(isDecimal)) return fail('invalid_pricing_file');
      models.set(key, rate as Rates);
    }
    return { version: `price_${pseudonym(salt, 'pricing', canonical(raw))}`, models };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: '', models: new Map() };
    return fail('invalid_pricing_file');
  }
}

export type Observation = { id: string; at: string; amounts: Amounts; revision: string; duplicateKey?: string } & (
  { source: LogSource; model: Model | null } |
  { source: 'cc-switch'; service: CcSwitchService; servedModel: string; reportedCost: string | null }
);
export type Upsert = Amounts & {
  event_id: string; source_seq: string; op: 'upsert'; occurred_at_utc: string;
  provider: string; service_kind: ServiceKind; account_ref: null; asked_model: null; served_model: string | null; served_tier: null;
  cost_micro_usd: string | null; pricing_status: 'priced' | 'unpriced' | 'upstream_reported';
  adapter_version: 'cli-usage-v1' | typeof ccSwitchVersion;
  meter_schema: 'split-v1'; pricing_version: string | null; priced_at_utc: string | null;
};

export function project(row: Observation, pricing: Pricing, observation: string, seq: string): Upsert {
  const base = { ...row.amounts, event_id: row.id, source_seq: seq, op: 'upsert' as const, occurred_at_utc: row.at,
    account_ref: null, asked_model: null, served_tier: null, meter_schema: 'split-v1' as const };
  if (row.source === 'cc-switch') {
    const cost = row.reportedCost;
    return { ...base, provider: ccSwitchProviders[row.service], service_kind: row.service, served_model: row.servedModel,
      cost_micro_usd: cost, pricing_status: cost === null ? 'unpriced' : 'upstream_reported', adapter_version: ccSwitchVersion,
      pricing_version: cost === null ? null : ccSwitchVersion, priced_at_utc: cost === null ? null : row.at };
  }
  const rates = row.model && pricing.models.get(row.model.pricingKey);
  let cost: string | null = null;
  if (rates && billable.every(meter => row.amounts[meter] === '0' || rates[meter] !== undefined)) {
    const numerator = billable.reduce((total, meter) => total + BigInt(row.amounts[meter]) * BigInt(rates[meter] ?? '0'), 0n);
    cost = ((numerator + 500_000n) / 1_000_000n).toString();
    if (!isDecimal(cost)) fail('pricing_cost_out_of_range');
  }
  return { ...base, provider: providers[row.source], service_kind: row.source, served_model: row.model?.ref ?? null,
    cost_micro_usd: cost, pricing_status: cost === null ? 'unpriced' : 'priced',
    adapter_version: 'cli-usage-v1', pricing_version: cost === null ? null : pricing.version,
    priced_at_utc: cost === null ? null : observation };
}
