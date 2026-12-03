/**
 * Rasterise the SVG app icons into the PNG sizes browsers and iOS expect.
 * Run after changing public/icon.svg, icon-maskable.svg or favicon.svg:
 *   pnpm --filter @subpulse/web icons
 * Uses Playwright's Chromium (or PLAYWRIGHT_CHROMIUM_PATH) so output matches a real browser.
 * The PNGs are committed, so normal builds never need a browser.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));
const pub = path.resolve(here, '../public');

const jobs = [
  // "any" purpose: rounded tile with transparent corners
  { src: 'icon.svg', out: 'icon-192.png', size: 192 },
  { src: 'icon.svg', out: 'icon-512.png', size: 512 },
  // tab-size favicon: same design with heavier bars so they stay apart at 16–32 px
  { src: 'favicon.svg', out: 'favicon-32.png', size: 32 },
  // full-bleed square: the platform applies its own mask / corner radius
  { src: 'icon-maskable.svg', out: 'icon-maskable-512.png', size: 512 },
  { src: 'icon-maskable.svg', out: 'apple-touch-icon.png', size: 180 },
];

const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {});
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const job of jobs) {
  const svg = readFileSync(path.join(pub, job.src), 'utf8');
  const uri = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  await page.setViewportSize({ width: job.size, height: job.size });
  await page.setContent(`<html><body style="margin:0;background:transparent"><img src="${uri}" width="${job.size}" height="${job.size}" style="display:block"></body></html>`);
  await page.waitForFunction(() => document.images[0]?.complete);
  await page.screenshot({ path: path.join(pub, job.out), omitBackground: true, clip: { x: 0, y: 0, width: job.size, height: job.size } });
  console.log(`✓ ${job.out} (${job.size}px)`);
}
await browser.close();
