import { CycleUnit, SubscriptionCategory } from './types';

/**
 * One-tap presets for common AI and digital services. Prices are reference list prices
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

export const SUBSCRIPTION_TEMPLATES: SubscriptionTemplate[] = [
  // AI 对话与搜索
  { key: 'claude-pro', name: 'Claude Pro', vendor: 'Anthropic', category: 'chat', amountMinor: 2000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: null, note: '为保护账号安全，不从手机直接跳转 Claude 官网' },
  { key: 'claude-max', name: 'Claude Max', vendor: 'Anthropic', category: 'chat', amountMinor: 10000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: null, note: '5× 档；20× 档为 $200/月（为保护账号安全，不直接跳转官网）' },
  { key: 'chatgpt-plus', name: 'ChatGPT Plus', vendor: 'OpenAI', category: 'chat', amountMinor: 2000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://chatgpt.com/#settings/Account', note: '' },
  { key: 'chatgpt-pro', name: 'ChatGPT Pro', vendor: 'OpenAI', category: 'chat', amountMinor: 20000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://chatgpt.com/#settings/Account', note: '' },
  { key: 'gemini-ai-pro', name: 'Gemini AI Pro', vendor: 'Google', category: 'chat', amountMinor: 1999, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://one.google.com/settings', note: '' },
  { key: 'perplexity-pro', name: 'Perplexity Pro', vendor: 'Perplexity', category: 'chat', amountMinor: 2000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://www.perplexity.ai/settings/account', note: '个人版月付参考价' },
  { key: 'grok-supergrok', name: 'SuperGrok', vendor: 'xAI', category: 'chat', amountMinor: 3000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: null, note: '标准档月付参考价；网页与 App 内购价格可能不同' },
  { key: 'mistral-le-chat-pro', name: 'Mistral Le Chat Pro', vendor: 'Mistral AI', category: 'chat', amountMinor: 1499, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Europe/Paris', cancelActionUrl: null, note: 'Pro 月付参考价；在订阅所用平台管理' },
  { key: 'poe-premium', name: 'Poe Premium', vendor: 'Poe', category: 'chat', amountMinor: 1999, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://poe.com/settings', note: '默认档月付参考价；积分与高档套餐不同' },
  { key: 'doubao-membership', name: '豆包会员', vendor: '豆包', category: 'chat', amountMinor: 0, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Asia/Shanghai', cancelActionUrl: null, note: '会员档位与活动较多，以 App 内实际订单为准' },

  // AI 编程
  { key: 'claude-code', name: 'Claude Code', vendor: 'Anthropic', category: 'coding', amountMinor: 2000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: null, note: 'Claude Pro 套餐参考价；已记录 Claude Pro 时勿重复添加' },
  { key: 'openai-codex', name: 'OpenAI Codex', vendor: 'OpenAI', category: 'coding', amountMinor: 2000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://chatgpt.com/#settings/Account', note: 'ChatGPT Plus 套餐参考价；已记录 ChatGPT Plus 时勿重复添加' },
  { key: 'cursor-pro', name: 'Cursor Pro', vendor: 'Anysphere', category: 'coding', amountMinor: 2000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://cursor.com/settings', note: '' },
  { key: 'github-copilot', name: 'GitHub Copilot Pro', vendor: 'GitHub', category: 'coding', amountMinor: 1000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'UTC', cancelActionUrl: 'https://github.com/settings/billing', note: '' },
  { key: 'kimi-code', name: 'Kimi Code', vendor: 'Moonshot AI', category: 'coding', amountMinor: 0, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Asia/Shanghai', cancelActionUrl: 'https://www.kimi.com/code/console', note: '按实际套餐填写参考价；配合 cli-usage-sync 统计用量' },
  { key: 'windsurf-pro', name: 'Windsurf Pro', vendor: 'Windsurf', category: 'coding', amountMinor: 1500, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: null, note: '个人 Pro 月付参考价；在订阅所用平台管理' },
  { key: 'trae-pro', name: 'Trae Pro', vendor: 'Trae', category: 'coding', amountMinor: 0, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'UTC', cancelActionUrl: null, note: '价格随地区与活动调整，按实际订单填写' },
  { key: 'jetbrains-ai-pro', name: 'JetBrains AI Pro', vendor: 'JetBrains', category: 'coding', amountMinor: 1000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Europe/Prague', cancelActionUrl: 'https://account.jetbrains.com/licenses', note: '个人版月付参考价；组织授权价格不同' },
  { key: 'zhipu-glm-coding', name: '智谱 GLM Coding Plan', vendor: '智谱 AI', category: 'coding', amountMinor: 0, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Asia/Shanghai', cancelActionUrl: null, note: '套餐档位与活动价变化较快，按实际订单填写' },

  // AI 图像、视频与音频创作
  { key: 'midjourney-basic', name: 'Midjourney Basic', vendor: 'Midjourney', category: 'other', amountMinor: 1000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'UTC', cancelActionUrl: 'https://www.midjourney.com/account', note: 'Basic 月付参考价；更高档位含更多快速时长' },
  { key: 'minimax-hailuo', name: 'MiniMax 海螺 AI 会员', vendor: 'MiniMax', category: 'other', amountMinor: 0, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Asia/Shanghai', cancelActionUrl: null, note: '会员档位较多，以 App 内实际订单为准' },
  { key: 'suno-pro', name: 'Suno Pro', vendor: 'Suno', category: 'other', amountMinor: 1000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'UTC', cancelActionUrl: 'https://suno.com/account', note: 'Pro 月付参考价；年付价格不同' },
  { key: 'elevenlabs-starter', name: 'ElevenLabs Starter', vendor: 'ElevenLabs', category: 'other', amountMinor: 500, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'UTC', cancelActionUrl: 'https://elevenlabs.io/app/subscription', note: 'Starter 月付参考价；更高档位按额度区分' },
  { key: 'runway-standard', name: 'Runway Standard', vendor: 'Runway', category: 'other', amountMinor: 1500, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/New_York', cancelActionUrl: 'https://runwayml.com/account', note: 'Standard 月付参考价；年付价格不同' },

  // API、云与网络基础设施
  { key: 'openrouter', name: 'OpenRouter', vendor: 'OpenRouter', category: 'api_credit', amountMinor: 2000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: false, billingZone: 'UTC', cancelActionUrl: 'https://openrouter.ai/settings/credits', note: '按量预充值备忘；未开启自动充值时不计入预计扣款' },
  { key: 'deepseek-api', name: 'DeepSeek API', vendor: 'DeepSeek', category: 'api_credit', amountMinor: 10000, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: false, billingZone: 'Asia/Shanghai', cancelActionUrl: 'https://platform.deepseek.com/top_up', note: '按量充值备忘' },
  { key: 'qwen-bailian', name: '通义千问 / 百炼 API', vendor: '阿里云', category: 'api_credit', amountMinor: 0, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: false, billingZone: 'Asia/Shanghai', cancelActionUrl: 'https://billing-cost.console.aliyun.com/', note: '按量计费备忘；填写月均预算或实际充值金额' },
  { key: 'vercel-pro', name: 'Vercel Pro', vendor: 'Vercel', category: 'infra', amountMinor: 2000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'UTC', cancelActionUrl: 'https://vercel.com/account/billing', note: '单成员基础费月付参考价；用量与其他成员另计' },
  { key: 'cloudflare-pro', name: 'Cloudflare Pro', vendor: 'Cloudflare', category: 'infra', amountMinor: 2000, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'UTC', cancelActionUrl: null, note: 'Pro 基础参考价；按实际月付或年付账单调整' },
  { key: 'aws', name: 'Amazon Web Services', vendor: 'AWS', category: 'infra', amountMinor: 0, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: false, billingZone: 'UTC', cancelActionUrl: 'https://console.aws.amazon.com/billing/home', note: '按量后付费；填写月均预算，实际以账单为准' },
  { key: 'tailscale-premium', name: 'Tailscale Premium', vendor: 'Tailscale', category: 'infra', amountMinor: 600, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'UTC', cancelActionUrl: 'https://login.tailscale.com/admin/settings/billing', note: '单活跃用户月付参考价；按实际用户数调整' },

  // 生产力、安全与协作
  { key: 'notion-plus', name: 'Notion Plus', vendor: 'Notion', category: 'other', amountMinor: 1200, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://www.notion.so/settings/billing', note: '单成员月付参考价；年付及 AI 功能费用不同' },
  { key: 'onepassword-individual', name: '1Password Individual', vendor: '1Password', category: 'other', amountMinor: 3588, currency: 'USD', cycleUnit: 'year', cycleInterval: 1, autoRenew: true, billingZone: 'America/Toronto', cancelActionUrl: 'https://my.1password.com/settings/billing', note: '个人版年付参考价，折合 $2.99/月' },
  { key: 'figma-professional', name: 'Figma Professional', vendor: 'Figma', category: 'other', amountMinor: 1600, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://www.figma.com/settings', note: '单个 Full seat 月付参考价；其他席位另计' },
  { key: 'wps-super', name: 'WPS 超级会员', vendor: '金山办公', category: 'other', amountMinor: 0, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Asia/Shanghai', cancelActionUrl: null, note: '会员组合与活动较多，按实际订单填写' },

  // 影音、音乐与个人云存储
  { key: 'icloud-plus-50gb', name: 'Apple iCloud+ 50GB', vendor: 'Apple', category: 'other', amountMinor: 600, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Asia/Shanghai', cancelActionUrl: null, note: '中国区 50GB 参考价；在 Apple 账户订阅中管理' },
  { key: 'youtube-premium', name: 'YouTube Premium Individual', vendor: 'Google', category: 'other', amountMinor: 1399, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://www.youtube.com/paid_memberships', note: '个人版美区月付参考价；家庭版与各地区价格不同' },
  { key: 'netflix-standard', name: 'Netflix Standard', vendor: 'Netflix', category: 'other', amountMinor: 1799, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'America/Los_Angeles', cancelActionUrl: 'https://www.netflix.com/account', note: '标准无广告版美区月付参考价；各地区价格不同' },
  { key: 'spotify-premium', name: 'Spotify Premium Individual', vendor: 'Spotify', category: 'other', amountMinor: 1199, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Europe/Stockholm', cancelActionUrl: 'https://www.spotify.com/account/subscription/', note: '个人版美区月付参考价；家庭版与各地区价格不同' },
  { key: 'bilibili-premium', name: '哔哩哔哩大会员', vendor: '哔哩哔哩', category: 'other', amountMinor: 1500, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Asia/Shanghai', cancelActionUrl: null, note: '连续包月参考价；活动及非连续套餐不同' },
  { key: 'qqmusic-premium', name: 'QQ 音乐豪华绿钻', vendor: '腾讯音乐', category: 'other', amountMinor: 1500, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Asia/Shanghai', cancelActionUrl: null, note: '连续包月参考价；以 App 内实际订单为准' },
  { key: 'netease-cloudmusic-vip', name: '网易云音乐黑胶 VIP', vendor: '网易云音乐', category: 'other', amountMinor: 1500, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Asia/Shanghai', cancelActionUrl: null, note: '连续包月参考价；以 App 内实际订单为准' },
  { key: 'baidu-netdisk-svip', name: '百度网盘超级会员 SVIP', vendor: '百度网盘', category: 'other', amountMinor: 1800, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Asia/Shanghai', cancelActionUrl: null, note: '连续包月参考价；活动及非连续套餐不同' },

  // 自定义入口固定放在最后
  { key: 'custom-relay', name: '自定义中转站', vendor: '自定义', category: 'api_credit', amountMinor: 0, currency: 'CNY', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'Asia/Shanghai', cancelActionUrl: null, note: '' },
  { key: 'custom', name: '自定义订阅', vendor: '自定义', category: 'other', amountMinor: 0, currency: 'USD', cycleUnit: 'month', cycleInterval: 1, autoRenew: true, billingZone: 'UTC', cancelActionUrl: null, note: '' },
];
