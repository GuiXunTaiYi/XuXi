import type { BrandKey } from '../components/brandGlyphs';

export interface Brand {
  key: BrandKey;
  label: string;
  /** Lower-case names and aliases. Latin ones match as whole words, Chinese ones anywhere. */
  aliases: readonly string[];
}

/** Major AI and developer services with a built-in mark; anything else keeps its category icon. */
export const BRANDS: readonly Brand[] = [
  { key: 'claude', label: 'Claude', aliases: ['claude', 'anthropic'] },
  { key: 'openai', label: 'ChatGPT', aliases: ['chatgpt', 'openai', 'gpt'] },
  { key: 'gemini', label: 'Gemini', aliases: ['gemini', 'google', '谷歌'] },
  { key: 'cursor', label: 'Cursor', aliases: ['cursor'] },
  { key: 'copilot', label: 'GitHub Copilot', aliases: ['copilot', 'github'] },
  { key: 'perplexity', label: 'Perplexity', aliases: ['perplexity'] },
  { key: 'grok', label: 'Grok', aliases: ['grok', 'supergrok', 'xai', 'x.ai'] },
  { key: 'mistral', label: 'Mistral', aliases: ['mistral', 'le chat', 'lechat'] },
  { key: 'openrouter', label: 'OpenRouter', aliases: ['openrouter', 'open router'] },
  { key: 'midjourney', label: 'Midjourney', aliases: ['midjourney'] },
  { key: 'windsurf', label: 'Windsurf', aliases: ['windsurf', 'codeium'] },
  { key: 'notion', label: 'Notion', aliases: ['notion'] },
  { key: 'vercel', label: 'Vercel', aliases: ['vercel'] },
  { key: 'cloudflare', label: 'Cloudflare', aliases: ['cloudflare'] },
  { key: 'deepseek', label: 'DeepSeek', aliases: ['deepseek', '深度求索'] },
  { key: 'kimi', label: 'Kimi', aliases: ['kimi', 'moonshot', '月之暗面'] },
  { key: 'zhipu', label: '智谱', aliases: ['智谱', '清言', 'zhipu', 'chatglm', 'glm'] },
  { key: 'qwen', label: '通义千问', aliases: ['qwen', 'tongyi', '通义', '千问'] },
  { key: 'minimax', label: 'MiniMax', aliases: ['minimax', 'hailuo', '海螺'] },
  { key: 'doubao', label: '豆包', aliases: ['doubao', '豆包'] },
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MATCHERS = BRANDS.map((b) => ({
  brand: b,
  // Latin aliases match whole words only: `glm` in `GLM-4` but not inside another word, `gpt` in `GPT-4o`.
  // The leading boundary is a captured group, not a lookbehind, which older Safari cannot parse.
  res: b.aliases.map((a) => (/^[\x20-\x7e]+$/.test(a) ? new RegExp(`(^|[^a-z0-9])${escape(a)}(?![a-z0-9])`) : new RegExp(`()${escape(a)}`))),
}));

/**
 * The brand a subscription is for, from its name (any case). When several brands appear —
 * "Claude via OpenRouter" — the one named first wins. Null when none does.
 */
export function brandOf(name: string): Brand | null {
  const text = name.toLowerCase();
  let best: { brand: Brand; at: number } | null = null;
  for (const { brand, res } of MATCHERS)
    for (const re of res) {
      const m = re.exec(text);
      const at = m ? m.index + m[1]!.length : -1;
      if (at >= 0 && (!best || at < best.at)) best = { brand, at };
    }
  return best?.brand ?? null;
}
