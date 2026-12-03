import type { QuotaReading, QuotaWindowKind, SourceCoverage, UsageAllocationItem } from '@subpulse/core';
import { SAMPLE_IDS } from './sample';
import type { UsageScenarioId } from './state';

/**
 * V2 usage dashboard fixtures (MOCK). Structured so each scenario exercises one
 * coverage failure mode. Timestamps are generated relative to "now" so the
 * relative labels ("12 分钟前") stay meaningful.
 */

export interface UsageScenario {
  id: UsageScenarioId;
  label: string;
  description: string;
  windowStartUtc: string;
  windowEndUtc: string;
  periodLabels: string[];
  sources: SourceCoverage[];
  items: UsageAllocationItem[];
  /** Plan-limit readings (MOCK): how much of each window is left. */
  quotas: QuotaReading[];
}

export const SCENARIO_META: Array<{ id: UsageScenarioId; label: string; description: string }> = [
  { id: 'normal', label: '正常', description: '多设备同步正常，用量均已计价并归属。' },
  { id: 'stalled', label: '同步停滞', description: '家里台式机 9 天未上报，网页端无法观测。' },
  { id: 'unassigned', label: '待认领', description: '新笔记本上发现未关联订阅的 API 账号。' },
  { id: 'unpriced', label: '未计价', description: '一个新模型暂无价格表，估值不完整。' },
];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
export const PERIOD_LABELS = ['第 1 周', '第 2 周', '第 3 周', '本周'];

interface Row {
  key: string;
  provider: string;
  accountRef: string;
  devices: string[];
  model: string;
  subscriptionId: string | null;
  weeklyUsd: Array<number | null>; // null week → no item that week (e.g. stalled)
  pricing?: UsageAllocationItem['pricingStatus'];
}

function rowsToItems(rows: Row[]): UsageAllocationItem[] {
  const items: UsageAllocationItem[] = [];
  for (const r of rows) {
    r.weeklyUsd.forEach((usd, week) => {
      if (usd === null) return;
      const tokens = Math.round(usd * 165_000) + 40_000;
      const pricing = r.pricing ?? 'priced';
      items.push({
        id: `${r.key}-w${week + 1}`,
        provider: r.provider,
        accountRef: r.accountRef,
        deviceLabels: r.devices,
        servedModel: r.model,
        inputUncached: Math.round(tokens * 0.28),
        cacheRead: Math.round(tokens * 0.58),
        cacheWrite: Math.round(tokens * 0.05),
        outputTokens: Math.round(tokens * 0.09),
        reasoningTokens: Math.round(tokens * 0.03),
        estimatedCostMicroUsd: pricing === 'unpriced' ? null : Math.round(usd * 1_000_000),
        pricingStatus: pricing,
        assignedSubscriptionId: r.subscriptionId,
        periodLabel: PERIOD_LABELS[week]!,
      });
    });
  }
  return items;
}

const BASE_ROWS: Row[] = [
  { key: 'anth-opus', provider: 'Anthropic', accountRef: 'acct·a3f', devices: ['公司电脑', '家里台式机'], model: 'claude-opus', subscriptionId: SAMPLE_IDS.claudeMax, weeklyUsd: [38.4, 52.1, 61.7, 47.2] },
  { key: 'anth-sonnet', provider: 'Anthropic', accountRef: 'acct·a3f', devices: ['公司电脑'], model: 'claude-sonnet', subscriptionId: SAMPLE_IDS.claudeMax, weeklyUsd: [22.3, 18.6, 25.4, 30.1] },
  { key: 'cursor', provider: 'Cursor', accountRef: 'acct·c07', devices: ['公司电脑'], model: 'cursor-composer', subscriptionId: SAMPLE_IDS.cursorPro, weeklyUsd: [5.8, 3.9, 2.6, 1.7] },
  { key: 'openai', provider: 'OpenAI', accountRef: 'acct·o12', devices: ['家里台式机'], model: 'gpt-5', subscriptionId: SAMPLE_IDS.chatgptPlus, weeklyUsd: [8.7, 11.2, 6.9, 10.4] },
];

const WINDOW_MS: Record<QuotaWindowKind, number> = { five_hour: 5 * HOUR, weekly: 7 * DAY, monthly: 30 * DAY };

/**
 * Mock windows repeat on a fixed grid, so a window's reset (part of the reminder key)
 * stays put across refreshes and app restarts. Each plan is described as it stood at
 * this instant; use then grows at a steady pace, so the share left falls over the
 * window and a plan that is running out keeps running out.
 */
const GRID_EPOCH_MS = Date.parse('2026-11-25T04:00:00Z');

/**
 * A reading taken `readAgoMs` before now, for a plan that at GRID_EPOCH had
 * `remainingAtEpoch` left of a window started `startedAgoAtEpoch` earlier.
 */
function quota(subscriptionId: string, window: QuotaWindowKind, remainingAtEpoch: number, startedAgoAtEpoch: number, nowMs: number, readAgoMs = 3 * 60_000): QuotaReading {
  const w = WINDOW_MS[window];
  // Plans reset on the hour; every later window starts where the previous one ended.
  const anchorReset = Math.round((GRID_EPOCH_MS - startedAgoAtEpoch + w) / HOUR) * HOUR;
  const pace = (1 - remainingAtEpoch) / (GRID_EPOCH_MS - (anchorReset - w)); // share used per ms
  const observed = nowMs - readAgoMs;
  const reset = anchorReset + (Math.floor((observed - anchorReset) / w) + 1) * w;
  const start = reset - w;
  const remainingFraction = Math.max(0, Math.round((1 - pace * (observed - start)) * 100) / 100);
  return { subscriptionId, window, remainingFraction, windowStartUtc: iso(start), resetAtUtc: iso(reset), observedAtUtc: iso(observed) };
}

/** `readAgoMs`: how old the gateway's healthy readings are (a collector reports every few minutes). */
export function quotasFor(id: UsageScenarioId, nowMs: number, readAgoMs = 3 * 60_000): QuotaReading[] {
  const list = [
    quota(SAMPLE_IDS.claudeMax, 'weekly', 0.64, 3.6 * DAY, nowMs, readAgoMs),
    quota(SAMPLE_IDS.claudeMax, 'five_hour', 0.9, 2 * HOUR, nowMs, readAgoMs),
    // 82 % gone in 4 days: at this pace it is used up before the reset.
    quota(SAMPLE_IDS.chatgptPlus, 'weekly', 0.18, 4 * DAY, nowMs, readAgoMs),
    quota(SAMPLE_IDS.gemini, 'weekly', 0.81, 1.5 * DAY, nowMs, readAgoMs),
    quota(SAMPLE_IDS.cursorPro, 'monthly', 0.42, 20 * DAY, nowMs, readAgoMs),
    quota(SAMPLE_IDS.copilot, 'monthly', 0.7, 12 * DAY, nowMs, readAgoMs),
  ];
  if (id !== 'stalled') return list;
  // The home desktop (which reads ChatGPT) last reported 9 days ago: that week has reset since.
  const stalledAt = 9 * DAY + 4 * HOUR;
  return list.map((q) => (q.subscriptionId === SAMPLE_IDS.chatgptPlus ? quota(SAMPLE_IDS.chatgptPlus, 'weekly', 0.18, 4 * DAY, nowMs, stalledAt) : q));
}

export function buildScenario(id: UsageScenarioId, nowMs: number): UsageScenario {
  const meta = SCENARIO_META.find((m) => m.id === id)!;
  const ws = nowMs - 28 * DAY;
  const we = nowMs;
  const healthy = (sourceId: string, deviceLabel: string, agoMin: number, detail = '网关按时上报'): SourceCoverage => ({
    sourceId,
    deviceLabel,
    lastSuccessAtUtc: iso(nowMs - agoMin * 60_000),
    coverageStartUtc: iso(ws - 30 * DAY),
    coverageEndUtc: iso(nowMs - agoMin * 60_000),
    status: 'healthy',
    statusDetail: detail,
  });
  const ipadZero: SourceCoverage = {
    sourceId: 'src-ipad',
    deviceLabel: 'iPad',
    lastSuccessAtUtc: iso(nowMs - 3 * HOUR),
    coverageStartUtc: iso(ws - 10 * DAY),
    coverageEndUtc: iso(nowMs - 3 * HOUR),
    status: 'observed_zero',
    statusDetail: '持续在线并已观测，近 28 天确实没有用量',
  };

  let sources: SourceCoverage[] = [healthy('src-work', '公司电脑', 12), healthy('src-home', '家里台式机', 95), ipadZero];
  let rows: Row[] = BASE_ROWS;

  if (id === 'stalled') {
    const stalledAt = nowMs - 9 * DAY - 4 * HOUR;
    sources = [
      healthy('src-work', '公司电脑', 12),
      {
        sourceId: 'src-home',
        deviceLabel: '家里台式机',
        lastSuccessAtUtc: iso(stalledAt),
        coverageStartUtc: iso(ws - 30 * DAY),
        coverageEndUtc: iso(stalledAt),
        status: 'sync_stalled',
        statusDetail: '网关已 9 天未上报，这段时间的用量未知，不等于 0',
      },
      {
        sourceId: 'src-web',
        deviceLabel: '网页端（浏览器）',
        lastSuccessAtUtc: iso(nowMs - 12 * 60_000),
        coverageStartUtc: iso(nowMs - 12 * 60_000),
        coverageEndUtc: iso(nowMs - 12 * 60_000),
        status: 'known_gap',
        statusDetail: '浏览器网页端对话不经过本地网关，无法观测',
      },
    ];
    rows = BASE_ROWS.map((r) =>
      r.devices.includes('家里台式机') && r.devices.length === 1 ? { ...r, weeklyUsd: [r.weeklyUsd[0]!, r.weeklyUsd[1]!, null, null] } : r,
    );
  }

  if (id === 'unassigned') {
    sources = [
      ...sources,
      {
        sourceId: 'src-laptop',
        deviceLabel: '新笔记本',
        lastSuccessAtUtc: iso(nowMs - 40 * 60_000),
        coverageStartUtc: iso(ws - 2 * DAY),
        coverageEndUtc: iso(nowMs - 40 * 60_000),
        status: 'unassigned_usage',
        statusDetail: '发现 2 个尚未关联订阅的账号',
      },
    ];
    rows = [
      ...BASE_ROWS,
      { key: 'anth-personal', provider: 'Anthropic', accountRef: 'acct·b91', devices: ['新笔记本'], model: 'claude-sonnet', subscriptionId: null, weeklyUsd: [12.2, 15.4, 9.1, 14.6] },
      { key: 'openrouter', provider: 'OpenRouter', accountRef: 'acct·r7f', devices: ['新笔记本'], model: 'deepseek-r1', subscriptionId: null, weeklyUsd: [3.1, 5.2, 4.4, 6.3] },
    ];
  }

  if (id === 'unpriced') {
    sources = [
      { ...healthy('src-work', '公司电脑', 12), status: 'unpriced_usage', statusDetail: '1 个模型缺少价格表，估值不完整' },
      healthy('src-home', '家里台式机', 95),
      ipadZero,
    ];
    rows = [
      ...BASE_ROWS.map((r) => (r.key === 'anth-opus' ? { ...r, pricing: 'upstream_reported' as const } : r)),
      { key: 'ds-preview', provider: 'DeepSeek', accountRef: 'acct·d5e', devices: ['公司电脑'], model: 'deepseek-v4-preview', subscriptionId: SAMPLE_IDS.deepseek, weeklyUsd: [4, 6, 9, 7], pricing: 'unpriced' },
    ];
  }

  return {
    ...meta,
    windowStartUtc: iso(ws),
    windowEndUtc: iso(we),
    periodLabels: PERIOD_LABELS,
    sources,
    items: rowsToItems(rows),
    quotas: quotasFor(id, nowMs),
  };
}
