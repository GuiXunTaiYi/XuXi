import { expect, test, type Page } from '@playwright/test';

const TABS = ['概览', '订阅', '用量', '设置'] as const;
const tab = (page: Page, name: string) => page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: new RegExp(name) });

/** Reminder / announcement popups appear on load; close them (Escape = 关闭 / 稍后) so tests can use the page. */
async function dismissPopups(page: Page) {
  const popup = page.locator('[data-popup]');
  for (let i = 0; i < 12; i++) {
    try {
      await popup.first().waitFor({ state: 'visible', timeout: i === 0 ? 1_500 : 600 });
    } catch {
      return;
    }
    await page.keyboard.press('Escape');
  }
  throw new Error('popups kept coming');
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('未来 30 天预计扣款')).toBeVisible();
  await dismissPopups(page);
});

test('reminder and announcement popups fit the phone and close', async ({ page }) => {
  const overflow = () =>
    page.evaluate(() => {
      const dialog = document.querySelector('[data-popup]')!;
      const vw = window.innerWidth;
      return [...dialog.querySelectorAll('*')].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && (r.right > vw + 0.5 || r.left < -0.5);
      }).length;
    });
  // Start over as a first visit: everything due pops up again, one at a time.
  await page.evaluate(() => {
    localStorage.removeItem('subpulse.popups');
    localStorage.removeItem('subpulse.announcements.seen');
  });
  await page.reload();
  const reminder = page.locator('[data-popup=reminder]');
  await expect(reminder).toBeVisible();
  expect(await overflow(), 'reminder popup').toBe(0);
  await dismissPopups(page);

  // A session without anything due shows the newest announcement.
  await page.reload();
  const announcement = page.locator('[data-popup=announcement]');
  await expect(announcement).toBeVisible();
  expect(await overflow(), 'announcement popup').toBe(0);
  await announcement.getByRole('button', { name: '知道了' }).click();
  await expect(announcement).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('未来 30 天预计扣款')).toBeVisible();
  await page.waitForTimeout(800);
  await expect(page.locator('[data-popup]')).toHaveCount(0);
});

test('every tab renders without errors or horizontal overflow', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  for (const name of TABS) {
    await tab(page, name).click();
    const overflow = await page.evaluate(() => {
      const main = document.querySelector('main')!;
      const vw = main.clientWidth;
      const offenders = [...main.querySelectorAll('*')].filter((el) => {
        if (el.closest('.overflow-x-auto')) return false; // intentional chip scroller
        const r = el.getBoundingClientRect();
        return r.width > 0 && (r.right > vw + 0.5 || r.left < -0.5);
      });
      return { scroll: main.scrollWidth > main.clientWidth, count: offenders.length };
    });
    expect(overflow, `${name} overflows`).toEqual({ scroll: false, count: 0 });
  }
  expect(errors).toEqual([]);
});

test('sheets fit the phone width (detail, payment form, confirm charges)', async ({ page }) => {
  const sheetOverflow = () =>
    page.evaluate(() => {
      const dialog = document.querySelector('[role=dialog]')!;
      const vw = window.innerWidth;
      return [...dialog.querySelectorAll('*')]
        .filter((el) => !el.closest('.overflow-x-auto'))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && (r.right > vw + 0.5 || r.left < -0.5);
        })
        .map((el) => (el.textContent ?? el.tagName).trim().slice(0, 30));
    });

  await page.getByRole('button', { name: /笔续费已过/ }).click();
  await expect(page.getByRole('dialog', { name: '确认已扣款' })).toBeVisible();
  expect(await sheetOverflow(), 'confirm charges').toEqual([]);
  await page.keyboard.press('Escape');

  await tab(page, '订阅').click();
  await page.getByRole('button', { name: /Claude Max/ }).click();
  const detail = page.getByRole('dialog', { name: 'Claude Max' });
  await expect(detail).toBeVisible();
  expect(await sheetOverflow(), 'detail').toEqual([]);
  await detail.getByRole('button', { name: '记录实付' }).click();
  await expect(page.getByRole('dialog', { name: '记录实付 · Claude Max' })).toBeVisible();
  expect(await sheetOverflow(), 'payment form').toEqual([]);
});

test('theme follows the system colour scheme', async ({ page }, info) => {
  const expected = info.project.name.endsWith('dark') ? 'dark' : 'light';
  await expect(page.locator('html')).toHaveAttribute('data-theme', expected);
});

test('a decision survives a reload (IndexedDB)', async ({ page }) => {
  const card = page.locator('article').filter({ hasText: 'Cursor Pro' });
  await card.getByRole('radio', { name: '留用' }).click();
  await expect(card).toHaveCount(0); // decided items leave the pending list
  await page.waitForTimeout(400); // debounced save
  await page.reload();
  await expect(page.getByText('未来 30 天预计扣款')).toBeVisible();
  await dismissPopups(page);
  await expect(page.locator('article').filter({ hasText: 'Cursor Pro' })).toHaveCount(0);
});

test('a second tab picks up changes from the first', async ({ page, context }) => {
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.getByText('未来 30 天预计扣款')).toBeVisible();
  await dismissPopups(other);
  await expect(other.locator('article').filter({ hasText: 'Claude Max' })).toHaveCount(1);

  await page.locator('article').filter({ hasText: 'Claude Max' }).getByRole('radio', { name: '留用' }).click();
  await expect(other.locator('article').filter({ hasText: 'Claude Max' })).toHaveCount(0, { timeout: 5_000 });
});

test('the production build registers the offline service worker', async ({ page }) => {
  const scope = await page.evaluate(async () => {
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 8_000))]);
    return reg ? reg.scope : null;
  });
  expect(scope).toMatch(/localhost:\d+\/$/);
});

test('install assets: manifest icons exist with the declared sizes', async ({ page, request }) => {
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  expect(manifest.display).toBe('standalone');
  const pngs = manifest.icons.filter((i: { type: string }) => i.type === 'image/png');
  expect(pngs.map((i: { purpose: string }) => i.purpose).sort()).toEqual(['any', 'any', 'maskable']);
  for (const icon of pngs) {
    const res = await request.get(icon.src);
    expect(res.ok(), icon.src).toBe(true);
    const [w] = icon.sizes.split('x').map(Number);
    const size = await page.evaluate(async (src: string) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    }, icon.src);
    expect(size, icon.src).toEqual([w, w]);
  }
  const touch = await page.locator('link[rel=apple-touch-icon]').getAttribute('href');
  expect((await request.get(touch!)).headers()['content-type']).toContain('image/png');
});

test('works offline right after the first visit', async ({ page, context }) => {
  // No second online load: the worker must have precached the build during install.
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('未来 30 天预计扣款')).toBeVisible();
  await context.setOffline(false);
});

/** Elements inside `selector` that stick out of the window sideways. */
const overflowIn = (page: Page, selector: string) =>
  page.evaluate((sel) => {
    const root = document.querySelector(sel)!;
    const vw = window.innerWidth;
    return [...root.querySelectorAll('*')]
      .filter((el) => !el.closest('.overflow-x-auto'))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && (r.right > vw + 0.5 || r.left < -0.5);
      })
      .map((el) => (el.textContent ?? el.tagName).trim().slice(0, 30));
  }, selector);

test('widget lab: add a widget for some subscriptions, reorder, survive a reload, delete', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const edit = page.getByRole('button', { name: /^编辑第 \d+ 个小组件：/ });
  const titles = async () => (await edit.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')!.replace(/^编辑第 \d+ 个小组件：/, ''))));

  await tab(page, '设置').click();
  await page.getByRole('button', { name: /^桌面小组件/ }).click();
  await expect(page.getByRole('list', { name: '桌面小组件排列' }).getByRole('listitem')).toHaveCount(3);
  expect(await titles()).toEqual(['倒计时 2×2', '额度 2×2', '时间轴 2×4']);
  expect(await overflowIn(page, 'main'), 'lab').toEqual([]);
  // Each widget tells a screen reader what it shows, not only its design.
  await expect(edit.first()).toHaveAccessibleDescription(/截至 /);

  await page.getByRole('button', { name: '添加', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: '添加小组件' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('radiogroup', { name: '小组件样式' }).getByRole('radio', { name: '账本' }).click();
  await sheet.getByRole('radiogroup', { name: '小组件尺寸' }).getByRole('radio', { name: '2×4' }).click();
  await sheet.getByRole('switch', { name: '全部订阅' }).click();
  await sheet.getByRole('checkbox', { name: /Claude Max/ }).check();
  expect(await overflowIn(page, '[role=dialog]'), 'editor').toEqual([]);
  await sheet.getByRole('button', { name: '添加', exact: true }).click();
  await expect(sheet).toHaveCount(0);

  expect(await titles()).toEqual(['倒计时 2×2', '额度 2×2', '时间轴 2×4', '账本 2×4']);
  const ledger = page.getByRole('button', { name: '编辑第 4 个小组件：账本 2×4' });
  await expect(ledger).toHaveAccessibleDescription(/^30 天构成 .+；Claude Max /);
  await expect(ledger).not.toHaveAccessibleDescription(/Cursor Pro/);

  await page.getByRole('button', { name: '下移第 1 个：倒计时 2×2' }).click();
  expect(await titles()).toEqual(['额度 2×2', '倒计时 2×2', '时间轴 2×4', '账本 2×4']);
  await page.waitForTimeout(400); // debounced save
  await page.reload();
  await expect(page.getByText('未来 30 天预计扣款')).toBeVisible();
  await dismissPopups(page);
  await tab(page, '设置').click();
  await page.getByRole('button', { name: /^桌面小组件/ }).click();
  expect(await titles()).toEqual(['额度 2×2', '倒计时 2×2', '时间轴 2×4', '账本 2×4']);

  await page.getByRole('button', { name: '编辑第 4 个小组件：账本 2×4' }).click();
  await page.getByRole('dialog', { name: '编辑小组件' }).getByRole('button', { name: '删除' }).click();
  expect(await titles()).toEqual(['额度 2×2', '倒计时 2×2', '时间轴 2×4']);
  expect(errors).toEqual([]);
});

test('desktop board shows my widgets side by side in light and dark', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.reload();
  await expect(page.getByRole('radiogroup', { name: '预览模式' })).toBeVisible();
  await dismissPopups(page);
  await page.getByRole('radiogroup', { name: '预览模式' }).getByRole('radio', { name: /桌面小组件/ }).click();

  const light = page.getByRole('list', { name: '我的小组件（浅色）' });
  const dark = page.getByRole('list', { name: '我的小组件（深色）' });
  await expect(light.getByRole('listitem')).toHaveCount(3);
  await expect(dark.getByRole('listitem')).toHaveCount(3);
  await expect(light.getByRole('img').first()).toHaveAccessibleName(/^续费倒计时（2×2 小组件预览）：下一次续费 .+；截至 /);
  // Two real themes, not one painted twice.
  const bg = (l: typeof light) => l.getByRole('img').first().evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await bg(light)).not.toBe(await bg(dark));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

/** Descendants that stick out of their container's box (an overflow-hidden widget would cut them off). */
const spill = (container: ReturnType<Page['locator']>) =>
  container.evaluate((root) => {
    const box = root.getBoundingClientRect();
    return [...root.querySelectorAll('*')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (r.right > box.right + 0.5 || r.left < box.left - 0.5 || r.bottom > box.bottom + 0.5 || r.top < box.top - 0.5);
      })
      .map((el) => (el.textContent ?? el.tagName).trim().slice(0, 30));
  });

/** 设置 → 显示样式: 全部卡片 / 全部长条, then any page set on its own; back on the settings list. */
async function setLayouts(page: Page, all: '长条' | '卡片', pages: Partial<Record<'概览' | '订阅' | '用量' | '桌面小组件', '长条' | '卡片'>> = {}) {
  await tab(page, '设置').click();
  await page.getByRole('button', { name: /^显示样式/ }).click();
  await page.getByRole('group', { name: '一键设置全部界面' }).getByRole('button', { name: new RegExp(`^全部${all}`) }).click();
  for (const [name, layout] of Object.entries(pages)) await page.getByRole('radiogroup', { name: `${name}显示样式` }).getByRole('radio', { name: layout }).click();
  expect(await overflowIn(page, 'main'), 'layouts panel').toEqual([]);
  await page.getByRole('button', { name: '返回设置' }).click();
}

test('显示样式 set to 全部卡片: Today, the usage tab and the quota widgets draw rings that fit', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await setLayouts(page, '卡片');

  await tab(page, '概览').click();
  const today = page.getByRole('region', { name: /套餐额度/ });
  await expect(today.getByRole('img', { name: /剩余/ }).first()).toBeVisible();
  expect(await today.getByRole('img', { name: /剩余/ }).count()).toBeLessThanOrEqual(4);
  expect(await spill(today), 'today card').toEqual([]);

  await tab(page, '用量').click();
  const plans = page.getByRole('list', { name: '各套餐额度' });
  await expect(plans).toBeVisible();
  await expect(page.getByRole('radio', { name: '卡片' })).toHaveCount(0);
  for (const card of await plans.getByRole('listitem').all()) expect(await spill(card), 'usage card').toEqual([]);
  expect(await overflowIn(page, 'main'), 'usage tab').toEqual([]);

  await tab(page, '设置').click();
  await page.getByRole('button', { name: /^桌面小组件/ }).click();
  const widget = page.getByRole('img', { name: /套餐额度（2×2 小组件预览）/ });
  await expect(widget.locator('[data-quota-layout=cards]')).toBeVisible();
  expect(await spill(widget), '2×2').toEqual([]);
  await page.getByRole('button', { name: /^编辑第 2 个小组件：额度 2×2/ }).click();
  const sheet = page.getByRole('dialog', { name: '编辑小组件' });
  await sheet.getByRole('radiogroup', { name: '小组件尺寸' }).getByRole('radio', { name: '2×4' }).click();
  const medium = sheet.getByRole('img', { name: /套餐额度（2×4 小组件预览）/ });
  await expect(medium.locator('svg[data-ring]')).toHaveCount(4);
  expect(await spill(medium), '2×4').toEqual([]);
  await sheet.getByRole('radiogroup', { name: '小组件尺寸' }).getByRole('radio', { name: '2×1' }).click();
  expect(await spill(sheet.getByRole('img', { name: /套餐额度（2×1 小组件预览）/ })), '2×1').toEqual([]);
  expect(errors).toEqual([]);
});

test('订阅 follows 显示样式: one-column rows, then two columns of cards with cycle rings, both fitting the phone', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const active = page.getByRole('region', { name: '活跃' });

  // 长条 (the default): rows inside one card per group, no rings.
  await tab(page, '订阅').click();
  await expect(active.getByRole('button', { name: /Claude Max/ })).toBeVisible();
  await expect(page.locator('main svg[data-ring]')).toHaveCount(0);
  await expect(active.getByRole('listitem')).toHaveCount(0);
  expect(await overflowIn(page, 'main'), 'subs, bars').toEqual([]);

  await setLayouts(page, '长条', { 订阅: '卡片' });
  await tab(page, '订阅').click();

  // 卡片: two columns, side by side, each card inside its own box.
  const cards = active.getByRole('listitem');
  await expect(cards).toHaveCount(8);
  const [a, b, c] = await Promise.all([0, 1, 2].map((i) => cards.nth(i).boundingBox()));
  expect(Math.abs(a!.y - b!.y)).toBeLessThan(1);
  expect(b!.x).toBeGreaterThan(a!.x + a!.width);
  expect(c!.y).toBeGreaterThan(a!.y + a!.height);
  for (const card of await page.locator('main li').all()) expect(await spill(card), 'subscription card').toEqual([]);
  expect(await overflowIn(page, 'main'), 'subs, cards').toEqual([]);
  // Rings only for the seven active auto-renewing plans; the paused one shows its icon.
  await expect(page.locator('main svg[data-ring]')).toHaveCount(7);
  await expect(page.getByRole('region', { name: '已暂停' }).locator('svg[data-ring]')).toHaveCount(0);

  await cards.filter({ hasText: 'Cursor Pro' }).getByRole('button').click();
  await expect(page.getByRole('dialog', { name: 'Cursor Pro' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('searchbox', { name: '搜索订阅' }).fill('claude');
  await expect(page.locator('main li')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('显示样式 page by page: 订阅 cards and 用量 bars at once, each fitting, with service marks on 订阅', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await setLayouts(page, '卡片', { 用量: '长条' });
  // The row in 常用 says it is a mix.
  await expect(page.getByRole('button', { name: /^显示样式/ })).toContainText('自定义');
  await expect(page.getByRole('button', { name: /^显示样式/ })).toContainText('长条：用量');

  await tab(page, '订阅').click();
  const active = page.getByRole('region', { name: '活跃' });
  await expect(active.getByRole('listitem')).toHaveCount(8);
  for (const card of await page.locator('main li').all()) expect(await spill(card), 'subscription card').toEqual([]);
  // Ring-less cards show the service's own mark: DeepSeek (manual), Midjourney (paused).
  const mark = (name: string) => page.locator('main li').filter({ hasText: name }).locator('[data-brand]');
  await expect(mark('DeepSeek API')).toHaveAttribute('data-brand', 'deepseek');
  await expect(mark('Midjourney')).toHaveAttribute('data-brand', 'midjourney');
  const glyph = mark('DeepSeek API').locator('svg');
  await expect(glyph).toBeVisible();
  // Drawn in the theme's text colour, not a fixed one.
  const tileColor = await mark('DeepSeek API').evaluate((el) => getComputedStyle(el).color);
  expect(await glyph.evaluate((el) => getComputedStyle(el).fill)).toBe(tileColor);
  expect(await overflowIn(page, 'main'), 'subs').toEqual([]);

  // The list layout shows marks on every row that names a service.
  await setLayouts(page, '长条', { 用量: '长条' });
  await tab(page, '订阅').click();
  await expect(page.locator('main [data-brand]')).toHaveCount(8); // all but the GPU node
  await expect(active.getByRole('button', { name: /GPU 推理节点/ }).locator('[data-category=infra]')).toBeVisible();

  // Back to the mix: 用量 keeps its bars while 订阅 and 概览 show cards.
  await setLayouts(page, '卡片', { 用量: '长条' });
  await tab(page, '用量').click();
  await expect(page.getByRole('progressbar', { name: 'ChatGPT Plus 本周剩余' })).toBeVisible();
  await expect(page.getByRole('list', { name: '各套餐额度' })).toHaveCount(0);
  expect(await overflowIn(page, 'main'), 'usage').toEqual([]);
  await tab(page, '概览').click();
  await expect(page.getByRole('region', { name: /套餐额度/ }).getByRole('img', { name: /剩余/ }).first()).toBeVisible();
  expect(await overflowIn(page, 'main'), 'today').toEqual([]);

  // The template picker shows the marks too.
  await tab(page, '订阅').click();
  await page.getByRole('button', { name: '新增订阅' }).click();
  const picker = page.getByRole('dialog', { name: '选择模板' });
  await expect(picker.locator('[data-brand]').first()).toBeVisible();
  expect(await picker.locator('[data-brand]').count()).toBeGreaterThanOrEqual(9);
  expect(await overflowIn(page, '[role=dialog]'), 'template picker').toEqual([]);
  expect(errors).toEqual([]);
});
