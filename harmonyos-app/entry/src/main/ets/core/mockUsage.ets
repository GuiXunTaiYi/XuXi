import { CoverageStatus, SourceCoverage, Subscription, UsageAllocationItem, WeeklyQuotaSnapshot } from './types';
import { QuotaReading, QuotaWindowKind, demoQuotaPeriodKey } from './quota';

export type UsageScenarioId = 'normal' | 'stalled' | 'unassigned' | 'unpriced';

export interface MockUsage {
  start: string;
  end: string;
  sources: SourceCoverage[];
  items: UsageAllocationItem[];
  codexWeeklyQuota: WeeklyQuotaSnapshot;
}

const HOUR = 3_600_000;
const DAY = 86_400_000;
const GRID_EPOCH_MS = Date.parse('2026-11-25T04:00:00Z');
const PERIODS = ['第 1 周', '第 2 周', '第 3 周', '本周'];

function windowDurationMs(window: QuotaWindowKind): number {
  if (window === 'five_hour') return 5 * HOUR;
  if (window === 'monthly') return 30 * DAY;
  return 7 * DAY;
}

function makeQuotaReading(subscriptionId: string, window: QuotaWindowKind, remainingAtEpoch: number,
  startedAgoAtEpoch: number, nowMs: number, readAgoMs: number = 3 * 60_000): QuotaReading {
  const duration = windowDurationMs(window);
  const anchorReset = Math.round((GRID_EPOCH_MS - startedAgoAtEpoch + duration) / HOUR) * HOUR;
  const pace = (1 - remainingAtEpoch) / (GRID_EPOCH_MS - (anchorReset - duration));
  const observed = nowMs - readAgoMs;
  const reset = anchorReset + (Math.floor((observed - anchorReset) / duration) + 1) * duration;
  const start = reset - duration;
  const remainingFraction = Math.max(0, Math.round((1 - pace * (observed - start)) * 100) / 100);
  return {
    subscriptionId: subscriptionId,
    window: window,
    remainingFraction: remainingFraction,
    windowStartUtc: new Date(start).toISOString(),
    resetAtUtc: new Date(reset).toISOString(),
    observedAtUtc: new Date(observed).toISOString()
  };
}

/**
 * Generates MOCK weekly/monthly quota readings for every matching active
 * subscription. Usage can also request an example five-hour reading for Claude.
 */
export function buildMockQuotas(id: UsageScenarioId, subscriptions: Subscription[], nowMs: number, includeFiveHour: boolean = false,
  dismissedQuotas: string[] = []): QuotaReading[] {
  if (!Number.isFinite(nowMs)) return [];
  const active = subscriptions.filter((s) => !s.deletedAtUtc && s.status === 'active');
  const readings: QuotaReading[] = [];

  for (const sub of active) {
    const lower = sub.name.toLowerCase();
    if (lower.includes('claude')) {
      readings.push(makeQuotaReading(sub.id, 'weekly', 0.64, 3.6 * DAY, nowMs));
      if (includeFiveHour) readings.push(makeQuotaReading(sub.id, 'five_hour', 0.9, 2 * HOUR, nowMs));
    } else if (lower.includes('chatgpt') || lower.includes('codex') || lower.includes('openai')) {
      const readAgoMs = id === 'stalled' ? 9 * DAY + 4 * HOUR : 3 * 60_000;
      readings.push(makeQuotaReading(sub.id, 'weekly', 0.18, 4 * DAY, nowMs, readAgoMs));
    } else if (lower.includes('kimi')) {
      readings.push(makeQuotaReading(sub.id, 'weekly', 0.56, 2.8 * DAY, nowMs));
    } else if (lower.includes('gemini')) {
      readings.push(makeQuotaReading(sub.id, 'weekly', 0.81, 1.5 * DAY, nowMs));
    } else if (lower.includes('cursor')) {
      readings.push(makeQuotaReading(sub.id, 'monthly', 0.42, 20 * DAY, nowMs));
    } else if (lower.includes('copilot')) {
      readings.push(makeQuotaReading(sub.id, 'monthly', 0.7, 12 * DAY, nowMs));
    }
  }

  return readings.filter((reading) => !dismissedQuotas.includes(demoQuotaPeriodKey(id, reading)));
}

function source(id: string, name: string, start: number, last: number, status: CoverageStatus, detail: string): SourceCoverage {
  const timestamp = new Date(last).toISOString();
  return { sourceId: id, deviceLabel: name, lastSuccessAtUtc: timestamp, coverageStartUtc: new Date(start).toISOString(),
    coverageEndUtc: timestamp, status: status, statusDetail: detail };
}

function addRows(items: UsageAllocationItem[], provider: string, account: string, devices: string[], model: string,
  usd: number[], now: number, priced: boolean = true): void {
  usd.forEach((cost, week) => {
    if (cost < 0) return;
    const tokens = Math.round(cost * 165000) + 40000;
    items.push({
      id: account + ':' + model + ':' + week, provider: provider, accountRef: account, deviceLabels: devices,
      servedModel: model, inputUncached: Math.round(tokens * 0.28), cacheRead: Math.round(tokens * 0.58),
      cacheWrite: Math.round(tokens * 0.05), outputTokens: Math.round(tokens * 0.09),
      reasoningTokens: Math.round(tokens * 0.03), estimatedCostMicroUsd: priced ? Math.round(cost * 1000000) : null,
      pricingStatus: priced ? 'priced' : 'unpriced', assignedSubscriptionId: null, periodLabel: PERIODS[week],
      occurredAtUtc: new Date(now - (1 + (PERIODS.length - 1 - week) * 7) * DAY).toISOString()
    });
  });
}

export function buildMockUsage(id: UsageScenarioId, now: number): MockUsage {
  const start = now - 28 * DAY;
  const homeLast = id === 'stalled' ? now - 9 * DAY - 14400000 : now - 18 * 3600000;
  const sources: SourceCoverage[] = [
    source('work', '公司电脑', start - DAY, now - 12 * 60000,
      id === 'unpriced' ? 'unpriced_usage' : 'healthy', id === 'unpriced' ? '模型价目表有缺项' : '网关正常上报'),
    source('home', '家里台式机', start - DAY, homeLast, id === 'stalled' ? 'sync_stalled' : 'healthy',
      id === 'stalled' ? '超过 9 天未上报，期间用量未知' : '网关正常上报'),
    source('ipad', '平板', start - DAY, now - 3 * 3600000, 'observed_zero', '已观测，期间无用量')
  ];
  const items: UsageAllocationItem[] = [];
  addRows(items, 'Claude', 'acct-a3f', ['公司电脑'], 'claude-opus', [38.4, 52.1, 61.7, 47.2], now);
  addRows(items, 'Cursor', 'acct-c07', ['公司电脑'], 'cursor-composer', [5.8, 3.9, 2.6, 1.7], now);
  addRows(items, 'Codex', 'acct-o12', ['家里台式机'], 'gpt-5', id === 'stalled' ? [8.7, 11.2, -1, -1] : [8.7, 11.2, 6.9, 10.4], now);
  addRows(items, 'Kimi Code', 'acct-k24', ['公司电脑'], 'kimi-k2.5', [2.3, 4.8, 3.6, 5.2], now);
  if (id === 'normal') {
    addRows(items, 'Gemini', 'acct-g42', ['公司电脑'], 'gemini-flash', [0.9, 1.4, 0.75, 1.7], now);
  } else if (id === 'stalled') {
    sources.push(source('web', '网页端', now, now, 'known_gap', '网页对话未经过网关'));
  } else if (id === 'unassigned') {
    sources.push(source('laptop', '新笔记本', start - DAY, now - 40 * 60000, 'unassigned_usage', '发现三个待认领账号'));
    addRows(items, 'Claude', 'acct-b91', ['新笔记本'], 'claude-sonnet', [12.2, 15.4, 9.1, 14.6], now);
    addRows(items, 'OpenRouter', 'acct-r7f', ['新笔记本'], 'deepseek-r1', [3.1, 5.2, 4.4, 6.3], now);
    addRows(items, 'Kimi Code', 'acct-k83', ['新笔记本'], 'kimi-k2.6', [1.2, 1.8, 2.4, 3.2], now);
  } else if (id === 'unpriced') {
    addRows(items, 'DeepSeek', 'acct-d5e', ['公司电脑'], 'deepseek-preview', [4, 6, 9, 7], now, false);
    addRows(items, 'Kimi Code', 'acct-k24', ['公司电脑'], 'kimi-preview', [-1, -1, -1, 2.4], now, false);
  }
  const codexWeeklyQuota: WeeklyQuotaSnapshot = {
    windowMinutes: 10080, usedBps: id === 'stalled' ? 8850 : 6725, sourceAsOfUtc: new Date(homeLast).toISOString(),
    resetsAtUtc: new Date(id === 'stalled' ? homeLast + 7 * DAY : now + 2 * DAY).toISOString()
  };
  return { start: new Date(start).toISOString(), end: new Date(now).toISOString(),
    sources: sources, items: items, codexWeeklyQuota: codexWeeklyQuota };
}
