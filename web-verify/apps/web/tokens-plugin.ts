import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

/**
 * design/tokens.json → src/styles/tokens.generated.css (CSS custom properties).
 * Runs before every dev start / build and regenerates when tokens.json changes,
 * so the JSON file stays the single source of truth for all visual values.
 */

type Json = Record<string, unknown>;

const kebab = (s: string) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase();

function flat(prefix: string, obj: Json): string[] {
  return Object.entries(obj).map(([k, v]) => `  --sp-${prefix}${kebab(k)}: ${String(v)};`);
}

export function tokensToCss(tokens: Json): string {
  const color = tokens.color as { light: Json; dark: Json };
  const shadow = tokens.shadow as { light: Json; dark: Json };
  const typo = tokens.typography as { fontSans: string; fontMono: string; numericVariant: string; scale: Record<string, Json> };
  const shared: string[] = [
    `  --sp-font-sans: ${typo.fontSans};`,
    `  --sp-font-mono: ${typo.fontMono};`,
    `  --sp-numeric: ${typo.numericVariant};`,
  ];
  for (const [step, def] of Object.entries(typo.scale)) {
    const k = kebab(step);
    shared.push(
      `  --sp-type-${k}-size: ${String(def.size)};`,
      `  --sp-type-${k}-line-height: ${String(def.lineHeight)};`,
      `  --sp-type-${k}-weight: ${String(def.weight)};`,
      `  --sp-type-${k}-tracking: ${String(def.letterSpacing ?? '0em')};`,
    );
  }
  shared.push(...flat('radius-', tokens.radius as Json));
  shared.push(...flat('space-', tokens.spacing as Json));
  shared.push(...flat('layout-', tokens.layout as Json));
  shared.push(...flat('motion-', tokens.motion as Json));
  for (const [size, def] of Object.entries(tokens.widget as Record<string, Json>)) {
    shared.push(...flat(`widget-${kebab(size)}-`, def));
  }

  const light = [...flat('', color.light), ...flat('shadow-', shadow.light)];
  const dark = [...flat('', color.dark), ...flat('shadow-', shadow.dark)];

  return [
    '/* AUTO-GENERATED from design/tokens.json by tokens-plugin.ts — do not edit by hand. */',
    ':root {',
    ...shared,
    '}',
    ':root, [data-theme="light"] {',
    '  color-scheme: light;',
    ...light,
    '}',
    '[data-theme="dark"] {',
    '  color-scheme: dark;',
    ...dark,
    '}',
    '',
  ].join('\n');
}

export function designTokens(opts: { tokensPath: string; outFile: string }): Plugin {
  const generate = () => {
    const tokens = JSON.parse(readFileSync(opts.tokensPath, 'utf8')) as Json;
    mkdirSync(path.dirname(opts.outFile), { recursive: true });
    const css = tokensToCss(tokens);
    let prev = '';
    try {
      prev = readFileSync(opts.outFile, 'utf8');
    } catch {
      /* first run */
    }
    if (prev !== css) writeFileSync(opts.outFile, css);
  };
  return {
    name: 'subpulse-design-tokens',
    config() {
      generate();
    },
    configureServer(server) {
      server.watcher.add(opts.tokensPath);
      server.watcher.on('change', (file) => {
        if (path.resolve(file) === path.resolve(opts.tokensPath)) generate();
      });
    },
  };
}
