import { STORE_OFFLINE } from './edition';

export interface Brand {
  key: string;
  label: string;
  /** Lower-case names and aliases. Latin ones match as whole words. */
  aliases: string[];
}

/** Subscription services with a built-in mark. Other subscriptions use their category icon. */
export const BRANDS: Brand[] = [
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
  { key: 'poe', label: 'Poe', aliases: ['poe'] },
  { key: 'trae', label: 'Trae', aliases: ['trae'] },
  { key: 'jetbrains', label: 'JetBrains', aliases: ['jetbrains', 'intellij', 'webstorm', 'pycharm'] },
  { key: 'suno', label: 'Suno', aliases: ['suno'] },
  { key: 'elevenlabs', label: 'ElevenLabs', aliases: ['elevenlabs', 'eleven labs'] },
  { key: 'runway', label: 'Runway', aliases: ['runway', 'runwayml'] },
  { key: 'aws', label: 'AWS', aliases: ['aws', 'amazon web services'] },
  { key: 'tailscale', label: 'Tailscale', aliases: ['tailscale'] },
  { key: 'onepassword', label: '1Password', aliases: ['1password', 'onepassword'] },
  { key: 'figma', label: 'Figma', aliases: ['figma'] },
  { key: 'wps', label: 'WPS', aliases: ['wps', '金山办公'] },
  { key: 'apple', label: 'Apple', aliases: ['icloud', 'apple', '苹果'] },
  { key: 'youtube', label: 'YouTube', aliases: ['youtube', '油管'] },
  { key: 'netflix', label: 'Netflix', aliases: ['netflix', '奈飞'] },
  { key: 'spotify', label: 'Spotify', aliases: ['spotify'] },
  { key: 'bilibili', label: '哔哩哔哩', aliases: ['bilibili', '哔哩哔哩', 'b站', '大会员'] },
  { key: 'qqmusic', label: 'QQ 音乐', aliases: ['qq 音乐', 'qq音乐', 'qqmusic', '绿钻'] },
  { key: 'netease_music', label: '网易云音乐', aliases: ['网易云音乐', '网易云', 'cloudmusic', '黑胶'] },
  { key: 'baidu_netdisk', label: '百度网盘', aliases: ['百度网盘', 'baidu netdisk', 'netdisk'] },
];

const EXCLUDED_STORE_BRANDS = new Set<string>(['apple', 'netflix', 'youtube', 'spotify']);

/** Prefer service names to vendor names, then use their order in the text. */
export function brandOf(name: string, storeOffline: boolean = STORE_OFFLINE): Brand | null {
  const text = name.trim().toLowerCase();
  let best: Brand | null = null;
  let first = text.length;
  let bestPriority = -1;
  for (const brand of BRANDS) {
    if (storeOffline && EXCLUDED_STORE_BRANDS.has(brand.key)) continue;
    for (const alias of brand.aliases) {
      // 大会员 alone is a common shorthand. In a longer name it can describe another service.
      if (alias === '大会员' && text !== alias) continue;
      const priority = alias === 'google' || alias === '谷歌' ? 0 : 1;
      if (priority < bestPriority) continue;
      const latin = /^[\x20-\x7e]+$/.test(alias);
      let at = text.indexOf(alias);
      while (at >= 0 && (priority > bestPriority || at < first)) {
        const startsWord = !isWordChar(text.charAt(at - 1));
        if (latin ? startsWord && !isWordChar(text.charAt(at + alias.length)) : alias !== 'b站' || startsWord) {
          first = at;
          best = brand;
          bestPriority = priority;
          break;
        }
        at = text.indexOf(alias, at + 1);
      }
    }
  }
  return best;
}

function isWordChar(ch: string): boolean {
  return /[a-z0-9]/.test(ch);
}
