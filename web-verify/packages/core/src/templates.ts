import type { CycleUnit, SubscriptionCategory } from './types';

/**
 * One-tap presets for common AI services. Prices are reference list prices
 * (USD unless noted) and are always editable — the UI labels them "参考价".
 */
export interface SubscriptionTemplate {
  key: string;
  name: string;
  vendor: string;
  category: SubscriptionCategory;
  amountMinor: number;
  currency: string;
  cycleUnit: CycleUnit;
  cycleInterval: number;
  autoRenew: boolean;
  billingZone: string;
  cancelActionUrl: string | null;
  note: string;
}

export const SUBSCRIPTION_TEMPLATES: readonly SubscriptionTemplate[] = [
  { key: 'claude-pro', name: 'Claude Pro', vendor: 'Anthropic', category: 'chat', amountMinor: 2000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://claude.ai/settings/billing', note: '' },
  { key: 'claude-max', name: 'Claude Max', vendor: 'Anthropic', category: 'chat', amountMinor: 10000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://claude.ai/settings/billing', note: '5× 档；20× 档为 $200/月' },
  { key: 'chatgpt-plus', name: 'ChatGPT Plus', vendor: 'OpenAI', category: 'chat', amountMinor: 2000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://chatgpt.com/#settings/Account', note: '' },
  { key: 'chatgpt-pro', name: 'ChatGPT Pro', vendor: 'OpenAI', category: 'chat', amountMinor: 20000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://chatgpt.com/#settings/Account', note: '' },
  { key: 'cursor-pro', name: 'Cursor Pro', vendor: 'Anysphere', category: 'coding', amountMinor: 2000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://cursor.com/settings', note: '' },
  { key: 'gemini-ai-pro', name: 'Gemini AI Pro', vendor: 'Google', category: 'chat', amountMinor: 1999, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://one.google.com/settings', note: '' },
  { key: 'github-copilot', name: 'GitHub Copilot Pro', vendor: 'GitHub', category: 'coding', amountMinor: 1000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'UTC', cancelActionUrl: 'https://github.com/settings/billing', note: '' },
  { key: 'openrouter', name: 'OpenRouter', vendor: 'OpenRouter', category: 'api_credit', amountMinor: 2000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: false, billingZone: 'UTC', cancelActionUrl: 'https://openrouter.ai/settings/credits', note: '按量预充值备忘；未开启自动充值时不计入预计扣款' },
  { key: 'deepseek-api', name: 'DeepSeek API', vendor: 'DeepSeek', category: 'api_credit', amountMinor: 10000, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: false, billingZone: 'Asia/Shanghai', cancelActionUrl: 'https://platform.deepseek.com/top_up', note: '按量充值备忘' },
  { key: 'custom-relay', name: '自定义中转站', vendor: '自定义', category: 'api_credit', amountMinor: 0, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Asia/Shanghai', cancelActionUrl: null, note: '' },
  { key: 'custom', name: '自定义订阅', vendor: '自定义', category: 'other', amountMinor: 0, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'UTC', cancelActionUrl: null, note: '' },
];
