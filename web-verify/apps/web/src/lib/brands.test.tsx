import { SUBSCRIPTION_TEMPLATES } from '@subpulse/core';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BRAND_GLYPHS } from '../components/brandGlyphs';
import { SubscriptionIcon } from '../components/visual';
import { BRANDS, brandOf } from './brands';

const key = (name: string) => brandOf(name)?.key ?? null;

describe('brand marks for subscription names', () => {
  it('knows the major international services, in any case', () => {
    const cases: Array<[string, string]> = [
      ['Claude Max', 'claude'],
      ['Anthropic API', 'claude'],
      ['ChatGPT Plus', 'openai'],
      ['OpenAI API', 'openai'],
      ['GPT-4o 中转', 'openai'],
      ['Gemini AI Pro', 'gemini'],
      ['Google One AI Premium', 'gemini'],
      ['CURSOR PRO', 'cursor'],
      ['GitHub Copilot Pro', 'copilot'],
      ['copilot', 'copilot'],
      ['Perplexity Pro', 'perplexity'],
      ['SuperGrok', 'grok'],
      ['Grok 3', 'grok'],
      ['xAI API', 'grok'],
      ['Le Chat Pro', 'mistral'],
      ['Mistral API', 'mistral'],
      ['OpenRouter', 'openrouter'],
      ['Midjourney', 'midjourney'],
      ['Windsurf Pro', 'windsurf'],
      ['Codeium', 'windsurf'],
      ['Notion AI', 'notion'],
      ['Vercel Pro', 'vercel'],
      ['Cloudflare Workers', 'cloudflare'],
    ];
    for (const [name, brand] of cases) expect(key(name), name).toBe(brand);
  });

  it('knows the major Chinese services by their Chinese and English names', () => {
    const cases: Array<[string, string]> = [
      ['DeepSeek API', 'deepseek'],
      ['深度求索 充值', 'deepseek'],
      ['Kimi 会员', 'kimi'],
      ['Moonshot API', 'kimi'],
      ['月之暗面', 'kimi'],
      ['智谱清言', 'zhipu'],
      ['GLM-4 Plus', 'zhipu'],
      ['Zhipu BigModel', 'zhipu'],
      ['通义千问', 'qwen'],
      ['Qwen Max', 'qwen'],
      ['千问 API', 'qwen'],
      ['MiniMax 开放平台', 'minimax'],
      ['海螺 AI', 'minimax'],
      ['豆包', 'doubao'],
      ['Doubao Pro', 'doubao'],
    ];
    for (const [name, brand] of cases) expect(key(name), name).toBe(brand);
  });

  it('matches whole words only, and the brand named first wins', () => {
    expect(key('GPU 推理节点')).toBeNull(); // not `gpt`
    expect(key('Glmour')).toBeNull(); // not `glm`
    expect(key('Notional budget')).toBeNull(); // not `notion`
    expect(key('Claude via OpenRouter')).toBe('claude');
    expect(key('OpenRouter (Claude)')).toBe('openrouter');
    expect(key('自定义中转站')).toBeNull();
    expect(key('')).toBeNull();
  });

  it('has a mark for every brand, and every built-in template that names one gets it', () => {
    for (const b of BRANDS) expect(BRAND_GLYPHS[b.key].length, b.key).toBeGreaterThan(0);
    const byTemplate = Object.fromEntries(SUBSCRIPTION_TEMPLATES.map((t) => [t.key, key(`${t.name} ${t.vendor}`)]));
    expect(byTemplate).toMatchObject({ 'claude-pro': 'claude', 'chatgpt-plus': 'openai', 'cursor-pro': 'cursor', 'gemini-ai-pro': 'gemini', 'github-copilot': 'copilot', openrouter: 'openrouter', 'deepseek-api': 'deepseek', custom: null });
  });
});

describe('SubscriptionIcon', () => {
  afterEach(cleanup);

  it('draws the mark in the current text colour, hidden from screen readers', () => {
    const { container } = render(<SubscriptionIcon name="Kimi 会员" category="chat" />);
    const tile = container.firstElementChild!;
    expect(tile.getAttribute('data-brand')).toBe('kimi');
    expect(tile.getAttribute('aria-hidden')).toBe('true');
    expect(tile.className).toContain('text-fg-2');
    const svg = tile.querySelector('svg')!;
    expect(svg.getAttribute('fill')).toBe('currentColor');
    // Inline paths only: nothing to fetch.
    expect(tile.innerHTML).not.toMatch(/href|url\(|<image/);
    expect(svg.querySelectorAll('path').length).toBe(BRAND_GLYPHS.kimi.length);
  });

  it('falls back to the category icon when no brand is named, and dims like it', () => {
    const { container } = render(<SubscriptionIcon name="GPU 推理节点" category="infra" dim />);
    const tile = container.firstElementChild!;
    expect(tile.getAttribute('data-brand')).toBeNull();
    expect(tile.getAttribute('data-category')).toBe('infra');
    expect(tile.className).toContain('text-fg-3');
    cleanup();
    expect(render(<SubscriptionIcon name="Midjourney" category="other" dim />).container.firstElementChild!.className).toContain('text-fg-3');
  });
});
