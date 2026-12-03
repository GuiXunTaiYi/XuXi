/**
 * Full UI verification on a fresh SubPulse test installation. Leaves the two
 * synthetic subscriptions and exercised preferences available for inspection.
 * Screenshots, UI trees and app-attributed fault logs stay in the run directory.
 *
 * CLI reference: https://github.com/openharmony/docs/blob/master/zh-cn/application-dev/application-test/uitest-guidelines.md
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const hdcName = process.platform === 'win32' ? 'hdc.exe' : 'hdc';
const sdkHdc = process.env.DEVECO_SDK_HOME &&
  join(process.env.DEVECO_SDK_HOME, 'default', 'openharmony', 'toolchains', hdcName);
const HDC = process.env.HDC_PATH ?? process.env.HDC_BIN ?? (sdkHdc && existsSync(sdkHdc) ? sdkHdc : hdcName);
let BUNDLE = process.env.SUBPULSE_BUNDLE_ID ?? 'com.example.subpulse';
const ABILITY = 'EntryAbility';
const LABELS = { today: '概览', subs: '订阅', usage: '用量', settings: '设置' };
const PAGES = { today: '未来 30 天预计扣款', subs: '折合每月', usage: '剩余额度', settings: '偏好与数据' };
const STYLES = [
  ['countdown', '倒计时', /离下一次续费/],
  ['timeline', '时间轴', /30 天刻度/],
  ['ledger', '账本', /各订阅在 30 天扣款/],
  ['calendar', '日历', /五周月历/],
  ['quota', '额度', /各套餐本周/],
  ['summary', '摘要', /总额、下一笔/],
];
const FIXTURE = 'ChatGPT Plus';
const SECOND_FIXTURE = 'Claude Pro';
const DAY = 86_400_000;
const delay = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms));
const LOG_TAIL = 1_000;
const LOG_MAX_TAIL = 16_000;
const LOG_FAULT = /JS.?ERROR|JSCRASH|CPPCRASH|TypeError|RangeError|ReferenceError|Runtime.?Error|Cannot read propert|Fatal signal|APP_FREEZE|app crash|(?:pushWidgets|readLedgerReadOnly|readSnapshot|updateForm) fail/i;
const APP_LOG = /[/ ]SubPulse(?:Widget)?:|EntryFormAbility/i;
const KEY_SHOT = /^(startup-announcement|fixture-reminder|fresh-3-tab-overview|fresh-overview-quota-hidden|first-guide|guide-direct-relay|guide-demo-opens-usage|live-(?:enable|disable)-|four-tabs-after-restart|mixed-subscriptions-top|subs-two-column-ring-cards|subs-bars-ai-brand-marks|subscription-detail-brand-mark|planned-cancellation-folded|panel-(?:layouts|reminders|widgets)|mixed-layout-summary|all-cards-preset|reminder-calendar-schedules|notification-|test-notification-|widgets-simulated-staleness|widget-(?:preview-open|bars-|cards-)|clock-|theme-(?:overview|quota-readable|usage-guide)-|scrolled-)/;
const LOG_CHECKPOINT = /^(startup-announcement|fixture-reminder|first-guide|guide-|switch-|live-(?:enable|disable)-|panel-|layout-|all-(?:cards|bars)-preset|template-picker|editor-(?:chatgpt|claude|change|restore)|subscription-created|custom-template-editor|back-from-editor-|back-from-template-picker-|planned-cancel|near-deadline-edit-saved|reminder-|notification-|test-notification-|widget[s]?-|theme-selected-|season-preview-|clock-)/;

function hdc(args, target) {
  return execFileSync(HDC, target ? ['-t', target, ...args] : args, {
    encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true
  }).trim();
}

export function flatten(element, parent = null, out = []) {
  if (Array.isArray(element)) {
    for (const root of element) flatten(root, parent, out);
    return out;
  }
  if (!element || typeof element !== 'object') return out;
  const attrs = element.attributes ?? {};
  const bounds = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(attrs.bounds ?? '');
  const [left, top, right, bottom] = bounds ? bounds.slice(1).map(Number) : [];
  const node = {
    attrs, parent, id: attrs.id || attrs.key || attrs.resourceId || '',
    type: attrs.type ?? '', text: attrs.text ?? '', label: attrs.accessibilityText ?? '',
    bounds: bounds ? { left, top, right, bottom } : null
  };
  out.push(node);
  for (const child of element.children ?? []) flatten(child, node, out);
  return out;
}

const truth = (value) => value === true || value === 'true';
const named = (text) => (node) => node.text === text || node.label === text;
const matching = (pattern) => (node) => pattern.test(node.text) || pattern.test(node.label);
const byId = (id) => (node) => node.id === id;
const prefix = (id) => (node) => node.id.startsWith(id);

function inside(node, ancestor) {
  for (let parent = node.parent; parent; parent = parent.parent) if (parent === ancestor) return true;
  return false;
}

function point(node) {
  assert(node?.bounds, 'Expected a node with bounds');
  const { left, top, right, bottom } = node.bounds;
  return [Math.round((left + right) / 2), Math.round((top + bottom) / 2)];
}

function tabNode(layout, key) {
  return layout.nodes.find((node) => node.id === 'floating-tab-' + key || node.id === 'floating-tab-' + key + '-active');
}

function verifyTabs(layout, enabled, page) {
  const tabs = Object.keys(LABELS).filter((key) => tabNode(layout, key));
  const expected = enabled ? ['today', 'subs', 'usage', 'settings'] : ['today', 'subs', 'settings'];
  assert.deepEqual(tabs, expected, 'Unexpected floating tab inventory');
  assert.deepEqual(tabs.filter((key) => tabNode(layout, key).id.endsWith('-active')), [page]);
  assert.deepEqual([...tabs].sort((a, b) => point(tabNode(layout, a))[0] - point(tabNode(layout, b))[0]), expected);
  const centers = tabs.map((key) => point(tabNode(layout, key))[0]);
  const gaps = centers.slice(1).map((x, index) => x - centers[index]);
  assert(Math.max(...gaps) - Math.min(...gaps) <= 3, 'Floating tabs have unequal slot spacing');
}

function visible(layout, node) {
  const bounds = node.bounds;
  return bounds && node.attrs.visible !== 'false' && bounds.right > bounds.left && bounds.bottom > bounds.top &&
    bounds.left >= 0 && bounds.right <= layout.width + 2 && bounds.top >= 0 && bounds.bottom <= layout.height;
}

function content(layout, node) {
  const tab = tabNode(layout, 'today');
  const bottom = tab?.bounds?.top ?? layout.height * 0.91;
  const y = node.bounds && point(node)[1];
  return visible(layout, node) && y >= layout.statusBarBottom && y < bottom;
}

function pane(layout, key) {
  return tabNode(layout, key)?.id?.endsWith('-active') &&
    layout.nodes.some((node) => content(layout, node) && named(PAGES[key])(node));
}

function header(layout, key, subtitle, title) {
  const art = layout.nodes.find(prefix('header-art-' + key + '-'));
  const nearTop = (pattern) => layout.nodes.find((node) =>
    content(layout, node) && node.bounds.top < layout.height * 0.23 && pattern.test(node.text));
  const sub = nearTop(subtitle);
  const main = nearTop(title);
  assert(art?.bounds && sub && main, 'Missing artwork or header labels for ' + key);
  if (sub !== main) assert(sub.bounds.bottom <= main.bounds.top + 2, key + ' title overlaps subtitle');
  assert(art.bounds.left >= 0 && art.bounds.right <= layout.width + 2, key + ' artwork overflows horizontally');
  return [sub.bounds.top, sub.bounds.bottom, main.bounds.top, main.bounds.bottom, ...Object.values(art.bounds)];
}

function logRecord(line) {
  const match = /^\s*(\d+)\.(\d{3}|\d{9})\s+(\d+)\s+\d+\s+[VDIWEF]\s+/.exec(line);
  if (!match) return null;
  const time = BigInt(match[1]) * 1_000_000_000n + BigInt(match[2].padEnd(9, '0'));
  return { time, pid: match[3], line: line.trim() };
}

export class DeviceRun {
  constructor(target, dir, screenshots) {
    this.target = target;
    this.dir = dir;
    this.screenshots = screenshots;
    this.keyShots = new Set();
    this.remote = '/data/local/tmp/subpulse-e2e-' + process.pid + '-' + Date.now();
    this.pids = new Set();
    this.step = 0;
    this.phase = 'bootstrap';
    this.extendedDump = true;
    this.fixtureNoticesAllowed = false;
    this.startupNotices = [];
  }

  raw(...args) { return hdc(args, this.target); }
  shell(...args) { return this.raw('shell', ...args); }

  readLogs(flags, limit) {
    const output = this.shell('echo "subpulse_pids=$(pidof ' + BUNDLE + ')"; hilog ' + flags(limit) +
      ' 2>&1; rc=$?; echo subpulse_hilog_status=$rc');
    assert.match(output, /(?:^|\n)subpulse_hilog_status=0$/, 'HiLog query failed: ' + output);
    const livePids = (/^subpulse_pids=([^\r\n]*)/.exec(output)?.[1] ?? '')
      .split(/\s+/).filter((pid) => /^\d+$/.test(pid));
    for (const pid of livePids) this.pids.add(pid);
    const records = output.split(/\r?\n/).map(logRecord).filter(Boolean);
    assert(records.length, 'Could not read monotonic HiLog entries: ' + output);
    return { records, livePids };
  }

  advanceCursor(records) {
    for (const { time, line } of records) {
      if (this.cursor === undefined || time > this.cursor) {
        this.cursor = time;
        this.cursorLines = new Map();
      }
      if (time === this.cursor) this.cursorLines.set(line, (this.cursorLines.get(line) ?? 0) + 1);
    }
  }

  beginLogs() {
    const candidates = [
      (n) => '-x -v monotonic -v nsec -z ' + n,
      (n) => '-z ' + n + ' -v monotonic -v nsec',
      (n) => '-z ' + n + ' -v monotonic'
    ];
    const failures = [];
    for (const flags of candidates) {
      let records;
      try {
        ({ records } = this.readLogs(flags, LOG_TAIL));
      } catch (error) {
        failures.push(error.message);
        continue;
      }
      this.logFlags = flags;
      this.advanceCursor(records);
      console.log('HiLog flags: ' + flags(LOG_TAIL));
      writeFileSync(join(this.dir, 'app-hilog.txt'), 'App-attributed entries since HiLog cursor ' + this.cursor +
        ' ns (' + flags(LOG_TAIL) + ')\n');
      return;
    }
    throw new Error('Could not establish a monotonic HiLog cursor:\n' + failures.join('\n'));
  }

  checkLogs() {
    let limit = LOG_TAIL;
    let sweep;
    while (true) {
      sweep = this.readLogs(this.logFlags, limit);
      // HiLog merges independent buffers, so a system line at the cursor can
      // disappear while the returned window still reaches the cursor time.
      if (sweep.records.length < limit || sweep.records.some(({ time }) => time <= this.cursor)) break;
      assert(limit < LOG_MAX_TAIL,
        'HiLog cursor is no longer available during ' + this.phase + '; runtime coverage is incomplete');
      limit = Math.min(limit * 4, LOG_MAX_TAIL);
    }
    // Several distinct (or identical) records can share one timestamp.
    const remaining = new Map(this.cursorLines);
    const fresh = sweep.records.filter(({ time, line }) => {
      if (time !== this.cursor) return time > this.cursor;
      const seen = remaining.get(line) ?? 0;
      if (seen === 0) return true;
      remaining.set(line, seen - 1);
      return false;
    });
    this.advanceCursor(fresh);
    const attributed = fresh.filter(({ pid, line }) =>
      this.pids.has(pid) || line.toLowerCase().includes(BUNDLE.toLowerCase()) || APP_LOG.test(line) || /FormRenderService/i.test(line)).map(({ line }) => line);
    if (attributed.length) {
      appendFileSync(join(this.dir, 'app-hilog.txt'), '[' + this.phase + ']\n' + attributed.join('\n') + '\n');
    }
    const faults = attributed.filter((line) => LOG_FAULT.test(line) || /\sF\s/.test(line));
    assert.equal(faults.length, 0, 'Runtime fault during ' + this.phase + '\n' + faults.join('\n'));
    if (this.appExpected) assert(sweep.livePids.length, 'SubPulse exited during ' + this.phase);
    if (this.clockInterrupted) throw new Error('Clock probe interrupted');
  }

  input(...args) {
    this.layoutCurrent = false;
    const output = this.shell('uitest', 'uiInput', ...args.map(String));
    assert(!/error|failed|invalid|usage:/i.test(output.replace(/\bNo Error\b/gi, '')), 'UITest input failed: ' + output);
  }

  capture(stem, layout = true) {
    if (layout) writeFileSync(join(this.dir, stem + '.json'), this.latest.json);
    const remote = this.remote + '.png';
    const file = join(this.dir, stem + '.png');
    this.shell('rm -f ' + remote + ' && uitest screenCap -p ' + remote);
    this.raw('file', 'recv', remote, file);
    const png = readFileSync(file);
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'Invalid screenshot: ' + file);
    const size = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
    if (this.size) assert.deepEqual(size, this.size, 'Screen size or orientation changed during the run');
    else this.size = size;
  }

  dump(reuse = false) {
    if (reuse && this.layoutCurrent) return this.latest;
    const remote = this.remote + '.json';
    // Return the JSON in the same HDC call as dumpLayout to avoid a file transfer per query.
    const result = this.shell('rm -f ' + remote + ' && uitest dumpLayout -p ' + remote +
      (this.extendedDump ? ' -a' : '') + '; if [ -s ' + remote + ' ]; then echo subpulse_layout_json; cat ' + remote + '; fi');
    const marker = /(?:^|\n)subpulse_layout_json\r?\n/.exec(result);
    const commandOutput = marker ? result.slice(0, marker.index) : result;
    if (this.extendedDump && /invalid|unknown|unrecognized|not supported|usage:/i.test(commandOutput)) {
      this.extendedDump = false;
      console.log('Extended layout attributes unavailable; theme color inspection uses screenshots.');
      return this.dump();
    }
    assert(marker, 'UITest did not write a layout: ' + commandOutput);
    const json = result.slice(marker.index + marker[0].length);
    const nodes = flatten(JSON.parse(json));
    assert(nodes.length > 0, 'UITest returned an empty layout');
    const statusBarBottom = nodes.find((node) => node.type === 'StatusBarView')?.bounds?.bottom ?? 0;
    this.latest = { nodes, json, statusBarBottom, ...this.size };
    this.layoutCurrent = true;
    writeFileSync(join(this.dir, 'latest-layout.json'), json);
    return this.latest;
  }

  mark(label) {
    if (LOG_CHECKPOINT.test(label)) this.checkLogs();
    const stem = String(++this.step).padStart(3, '0') + '-' + label;
    if (this.screenshots === 'all' || (KEY_SHOT.test(label) && !this.keyShots.has(label))) {
      this.capture(stem);
      this.keyShots.add(label);
    } else {
      writeFileSync(join(this.dir, stem + '.json'), this.latest.json);
    }
    console.log('PASS ' + label);
  }

  async waitFor(label, matches, evidence = true) {
    this.phase = label;
    const timeout = performance.now() + 12_000;
    do {
      if (this.clockInterrupted) throw new Error('Clock probe interrupted');
      const layout = this.dump();
      if (this.dismissReminder(layout)) continue;
      if (matches(layout)) {
        if (evidence) this.mark(label);
        return layout;
      }
      await delay(250);
    } while (performance.now() < timeout);
    throw new Error('Timed out: ' + label);
  }

  query(layout, selector, filter = content) {
    return layout.nodes.find((node) => filter(layout, node) && selector(node));
  }

  click(node) { this.input('click', ...point(node)); }
  back() { this.input('keyEvent', 'Back'); }

  async find(label, selector, { scroll = true, filter = content, up = false } = {}) {
    this.phase = 'find-' + label;
    for (let attempt = 0; attempt < (scroll ? 11 : 3); attempt++) {
      if (this.clockInterrupted) throw new Error('Clock probe interrupted');
      const layout = this.dump(attempt === 0);
      if (this.dismissReminder(layout)) continue;
      const node = this.query(layout, selector, filter);
      if (node) return node;
      if (scroll) {
        const { width, height } = layout;
        this.input('swipe', width >> 1, Math.round(height * (up ? 0.35 : 0.75)),
          width >> 1, Math.round(height * (up ? 0.75 : 0.34)), 850);
      }
      await delay(300);
    }
    throw new Error('Control not reachable: ' + label);
  }

  async tap(label, selector = named(label), settings) {
    this.click(await this.find(label, selector, settings));
  }

  async textStep(step, text, predicate = () => true) {
    return this.waitFor(step, (layout) => this.query(layout, named(text)) && predicate(layout));
  }

  dismissReminder(layout) {
    const popup = layout.nodes.find(byId('subpulse-reminder-popup'));
    if (!popup) return false;
    const text = layout.nodes.filter((node) => inside(node, popup)).map((node) => node.text).join(' ');
    assert(this.fixtureNoticesAllowed && [FIXTURE, SECOND_FIXTURE].some((name) => text.includes(name)),
      'Unexpected reminder from a non-test subscription');
    const close = this.query(layout, byId('subpulse-reminder-dismiss'), visible);
    assert(close, 'Reminder is visible but cannot be dismissed');
    this.startupNotices.push(text);
    this.mark('fixture-reminder');
    this.click(close);
    return true;
  }

  async start(stage, routeUsage = false) {
    this.phase = stage;
    this.startupNotices = [];
    if (this.appExpected) this.checkLogs();
    this.appExpected = false;
    this.layoutCurrent = false;
    this.shell('aa', 'force-stop', BUNDLE);
    const args = routeUsage ? " --ps params '{\"targetTab\":2,\"widgetStyle\":\"quota\"}'" : '';
    assert.match(this.shell('aa start -a ' + ABILITY + ' -b ' + BUNDLE + args), /success/i, 'App launch failed');
    if (!this.size) this.capture('000-launch', false);
    const deadline = performance.now() + 15_000;
    do {
      const layout = this.dump();
      if (this.dismissReminder(layout)) continue;
      const announcement = layout.nodes.find(byId('subpulse-announcement-popup'));
      const ack = announcement && this.query(layout, (node) => inside(node, announcement) && named('知道了')(node), visible);
      if (ack) {
        this.mark('startup-announcement');
        this.click(ack);
      } else if (tabNode(layout, 'today') && !announcement) {
        this.appExpected = true;
        this.checkLogs();
        return layout;
      }
      await delay(350);
    } while (performance.now() < deadline);
    throw new Error('App did not reach the tab bar after launch');
  }

  async tab(key, enabled, suffix, marker = PAGES[key]) {
    let before = this.dump(true);
    if (this.dismissReminder(before)) before = await this.waitFor('tab-access-' + key,
      (layout) => tabNode(layout, key), false);
    this.click(tabNode(before, key));
    const active = (layout) => {
      if (!tabNode(layout, key)?.id.endsWith('-active')) return false;
      verifyTabs(layout, enabled, key);
      return true;
    };
    const layout = await this.waitFor(suffix, active, false);
    const selector = named(marker);
    if (this.query(layout, selector)) {
      this.mark(suffix);
      return layout;
    }

    // Switching tabs can retain scroll. Tapping the active tab requests the top.
    this.click(tabNode(layout, key));
    await this.find(suffix, selector, { up: true });
    return this.textStep(suffix, marker, active);
  }

  async swipeTabs(keys, enabled, direction) {
    for (const key of keys) {
      const { width, height } = this.size;
      const left = Math.round(width * 0.21);
      const right = Math.round(width * 0.79);
      const y = Math.round(height * 0.10);
      this.input('swipe', direction > 0 ? right : left, y, direction > 0 ? left : right, y, 1000);
      await this.waitFor('swipe-' + (enabled ? '4' : '3') + '-' + key, (layout) => {
        if (!pane(layout, key)) return false;
        verifyTabs(layout, enabled, key);
        return true;
      });
    }
  }

  async panel(title, enabled) {
    await this.tab('settings', enabled, 'settings-home');
    await this.tap(title);
    return this.textStep('panel-' + ({ '显示样式': 'layouts', '用量同步（Relay）': 'relay',
      '提醒与日历': 'reminders', '桌面小组件': 'widgets' }[title]), title, (layout) => {
      verifyTabs(layout, enabled, 'settings');
      return !pane(layout, 'settings');
    });
  }

  async switchState(enabled, label) {
    const id = 'usage-tab-switch-' + (enabled ? 'on' : 'off');
    const selector = byId(id);
    await this.find(id, selector);
    return this.waitFor(label, (layout) => {
      const node = this.query(layout, selector);
      if (!node) return false;
      verifyTabs(layout, enabled, 'settings');
      if (truth(node.attrs.checkable) && node.attrs.checked !== undefined) {
        assert.equal(truth(node.attrs.checked), enabled, 'Unexpected native switch checked state');
      }
      return true;
    });
  }

  async setLayout(surface, choice, enabled = true, open = true) {
    if (open) await this.panel('显示样式', enabled);
    const select = (node) => named(choice)(node) && node.parent && ancestors(node).some(byId('layout-row-' + surface));
    await this.tap(surface + '-' + choice, select);
    return this.waitFor('layout-' + surface + '-' + (choice === '长条' ? 'bars' : 'cards'), (layout) =>
      this.query(layout, (node) => select(node) && (truth(node.attrs.selected) || truth(node.parent.attrs.selected))));
  }

  async addPlan(template, { requireEmpty = false } = {}) {
    const subs = await this.tab('subs', true, 'subs-before-add');
    if (requireEmpty) {
      assert(subs.nodes.some(named('还没有订阅')), 'Phase 2 requires an empty ledger before creating fixtures');
    }
    await this.openSubscriptionTemplates();
    await this.textStep('template-picker', '选择模板');
    await this.tap(template, named(template), { filter: visible });
    await this.textStep('editor-' + (template === FIXTURE ? 'chatgpt' : 'claude'), '新增 · ' + template);
    await this.tap('续费前 1 天', named('续费前 1 天'), { filter: visible });
    const renewal = readDate(await this.find('renewal-date', byId('subscription-renewal-date'), { up: true, filter: visible }), this.latest);
    const cancel = readDate(await this.find('cancel-date', byId('subscription-cancel-date'), { filter: visible }), this.latest);
    assert.equal(Date.parse(renewal) - Date.parse(cancel), DAY, 'Near deadline must be one day ahead of renewal');
    await this.tap('添加订阅', (node) => named('添加订阅')(node) && node.type === 'Button', { scroll: false, filter: visible });
    await this.textStep('subscription-created', '取消决策');
    this.back();
    await this.waitFor('back-to-subscriptions-after-create', (layout) => pane(layout, 'subs'));
    return { renewal, cancel };
  }

  async openSubscriptionTemplates() {
    const controls = [byId('subs-add-btn'), byId('subs-empty-add-btn'), named('新增订阅'), named('＋ 从模板添加')];
    const select = (node) => controls.some((matches) => matches(node));
    const node = await this.find('subscription-add', select, { up: true });
    const best = controls.map((matches) => this.query(this.latest, matches)).find(Boolean);
    this.click(best ?? node);
  }

  scrollForEvidence(label, restoreTab) {
    const { width, height } = this.size;
    this.phase = label;
    this.input('swipe', width >> 1, Math.round(height * 0.73), width >> 1, Math.round(height * 0.30), 850);
    this.dump();
    this.mark(label);
    if (restoreTab) this.click(tabNode(this.latest, restoreTab));
  }
}

function ancestors(node) {
  const parents = [];
  for (let parent = node.parent; parent; parent = parent.parent) parents.push(parent);
  return parents;
}

function readDate(row, layout) {
  const date = layout.nodes.find((node) => (node === row || inside(node, row)) && /^\d{4}-\d{2}-\d{2}/.test(node.text));
  assert(date, 'Missing exact date inside ' + row.id);
  return date.text.slice(0, 10);
}

function rowWith(layout, idPrefix, name) {
  return layout.nodes.find((node) => prefix(idPrefix)(node) &&
    layout.nodes.some((child) => inside(child, node) && named(name)(child)));
}

function barTitle(name) {
  return (node) => node.type === 'Text' && named(name)(node) && ancestors(node).some((item) =>
    item.type === 'ListItem' && item.parent?.type === 'ListItemGroup');
}

function hasRing(layout, container, center) {
  // UITest can omit the RingMeter's accessibility label. Its Canvas and
  // centered countdown/percentage share the same Stack in the dump.
  return layout.nodes.some((node) => node.type === 'Canvas' && node.parent?.type === 'Stack' &&
    inside(node, container) && visible(layout, node) &&
    layout.nodes.some((child) => inside(child, node.parent) && visible(layout, child) && center.test(child.text)));
}

const QUOTA_RING_CENTER = /^(?:\d+%|—)$/;

export function verifySubscriptionCards(layout) {
  const titles = [FIXTURE, SECOND_FIXTURE].map((name) => layout.nodes.find((node) => {
    const card = node.parent?.parent;
    return node.type === 'Text' && named(name)(node) && content(layout, node) &&
      node.parent?.type === 'Row' && card?.type === 'Column' && truth(card.attrs.clickable) &&
      card.parent?.type === 'Row' && card.parent.parent?.type === 'ListItem';
  }));
  assert(titles.every(Boolean), 'Both subscription card titles must be visible');
  const [first, second] = titles;
  const cards = titles.map((title) => title.parent.parent);
  const [x1, y1] = point(first);
  const [x2, y2] = point(second);
  assert(cards[0] !== cards[1] && cards[0].parent === cards[1].parent &&
    Math.abs(x1 - x2) > layout.width * 0.24 && Math.abs(y1 - y2) <= 8,
  'Subs cards are not arranged in two columns');
  for (const [i, card] of cards.entries()) {
    assert(hasRing(layout, card, /^(?:\d+|今天)$/), 'Missing subscription countdown ring for ' + titles[i].text);
  }
}

function assertPending(layout, pending) {
  assert(layout.nodes.some(named(pending + ' 项待决定')), 'Wrong Today pending count');
  const today = tabNode(layout, 'today');
  assert(layout.nodes.some((node) => inside(node, today) && named(String(pending))(node)), 'Wrong tab badge count');
}

function installed(run) {
  return run.shell('bm', 'dump', '-n', BUNDLE).includes('"name": "' + BUNDLE + '"') ||
    run.shell('bm', 'dump', '-a').split(/\s+/).includes(BUNDLE);
}

function isEmulator(run) {
  const identity = ['const.product.model', 'const.product.name', 'const.product.device']
    .map((param) => run.shell('param', 'get', param)).join(' ');
  return /emulator|simulator|simphone|sdk[_ -]?phone|qemu|virtual[_ -]?(?:phone|device)/i.test(identity) ||
    /^emulator-\d+$/i.test(run.target);
}

async function verifyFresh(run) {
  const today = await run.waitFor('fresh-3-tab-overview', (layout) => pane(layout, 'today'));
  verifyTabs(today, false, 'today');
  // Reach the end of the overview; the quota card would appear below Decisions.
  let frame = today;
  for (let scroll = 0; scroll < 4; scroll++) {
    assert(!frame.nodes.some(named('套餐额度')), 'Disabled Overview shows quota');
    run.input('swipe', Math.round(today.width * 0.5), Math.round(today.height * 0.72),
      Math.round(today.width * 0.5), Math.round(today.height * 0.28), 850);
    const next = run.dump();
    if (next.json === frame.json) break;
    frame = next;
  }
  assert(!frame.nodes.some(named('套餐额度')), 'Disabled Overview shows quota');
  run.mark('fresh-overview-quota-hidden');

  await run.tab('subs', false, 'fresh-subscriptions');
  assert(run.latest.nodes.some(named('还没有订阅')), 'Use a fresh test installation with an empty ledger');
  await run.tab('settings', false, 'fresh-settings');
  await run.find('全部长条', named('全部长条'));
  run.mark('fresh-all-bars-summary');
  await run.panel('显示样式', false);
  for (const key of ['today', 'usage']) {
    const row = await run.find('layout-' + key, byId('layout-row-' + key));
    assert(run.latest.nodes.some((node) => inside(node, row) && matching(/当前已关闭/)(node)),
      'Missing disabled Usage notice for ' + key);
  }
  assert(run.latest.nodes.some((node) => named('全部长条')(node) && truth(node.attrs.selected)),
    'All-bars preset is not selected');
  run.mark('fresh-bar-preset-and-disabled-rows');
}

async function verifyGuideAndTabs(run) {
  await run.tab('settings', false, 'settings-before-guide');
  await run.switchState(false, 'switch-initially-off');
  await run.tap('usage-switch', byId('usage-tab-switch-off'));
  await run.textStep('first-guide', '开启「用量与额度」');
  await run.tap('暂不开启', named('暂不开启'), { filter: visible });
  await run.switchState(false, 'guide-cancel-switch-off');
  assert(!run.latest.nodes.some(named('开启「用量与额度」')), 'Canceled guide stayed open');

  await run.tap('usage-switch', byId('usage-tab-switch-off'));
  await run.textStep('guide-shown-again', '开启「用量与额度」');
  await run.tap('去自定义配置', named('去自定义配置'), { filter: visible });
  await run.textStep('guide-direct-relay', '配对连接', (layout) => tabNode(layout, 'settings')?.id.endsWith('-active'));
  verifyTabs(run.latest, true, 'settings');
  assert(!pane(run.latest, 'today') && !pane(run.latest, 'usage'), 'Guide snapped to another tab');
  await run.tap('查看配置说明');
  await run.textStep('guide-reopened', '开启「用量与额度」');
  await run.tap('关闭', named('关闭'), { filter: visible });
  await run.textStep('guide-closed-on-relay', '配对连接');
  await run.tap('查看配置说明');
  await run.tap('先看演示数据', named('先看演示数据'), { filter: visible });
  await run.waitFor('guide-demo-opens-usage', (layout) =>
    pane(layout, 'usage') && run.query(layout, named('V2 交互预演')));

  await run.tab('settings', true, 'settings-before-disable');
  await run.tap('usage-switch-on', byId('usage-tab-switch-on'));
  await run.switchState(false, 'live-disable-stayed-on-settings');

  await run.start('restart-disabled', true);
  await run.waitFor('cold-route-hidden-usage-falls-back-to-today', (layout) => pane(layout, 'today'));
  verifyTabs(run.latest, false, 'today');
  await run.swipeTabs(['subs', 'settings'], false, 1);
  await run.swipeTabs(['subs', 'today'], false, -1);
  await run.tab('subs', false, 'tap-three-subs');
  await run.tab('settings', false, 'tap-three-settings');
  await run.tab('today', false, 'tap-three-today');
  await run.tab('settings', false, 'three-settings-before-enable');
  await run.tap('usage-switch-off', byId('usage-tab-switch-off'));
  await run.switchState(true, 'live-enable-stayed-on-settings');
  assert(!run.latest.nodes.some(named('开启「用量与额度」')), 'Guide repeated after being marked seen');

  await run.start('restart-enabled');
  await run.waitFor('four-tabs-after-restart', (layout) => pane(layout, 'today'));
  verifyTabs(run.latest, true, 'today');
  await run.swipeTabs(['subs', 'usage', 'settings'], true, 1);
  await run.swipeTabs(['usage', 'subs', 'today'], true, -1);
  await run.tab('subs', true, 'tap-four-subs');
  await run.tab('usage', true, 'tap-four-usage');
  await run.tab('settings', true, 'tap-four-settings');
  await run.tab('today', true, 'tap-four-today');

  await run.start('cold-usage-route', true);
  await run.waitFor('cold-route-usage', (layout) => pane(layout, 'usage'));
  verifyTabs(run.latest, true, 'usage');
}

async function verifyLayoutsAndBranding(run) {
  await run.setLayout('subs', '卡片');
  await run.setLayout('usage', '长条', true, false);
  await run.tab('settings', true, 'mixed-layout-settings');
  await run.find('自定义', named('自定义'));
  assert(run.latest.nodes.some(named('卡片：订阅 · 其余为长条')), 'Mixed summary does not name the Cards surface');
  run.mark('mixed-layout-summary');

  const today = await run.tab('today', true, 'mixed-overview-top');
  const baseline = header(today, 'today', /^(一切就绪|\d+ 项待决定)$/, /^\d+月\d+日/);
  await run.find('套餐额度', named('套餐额度'));
  run.mark('mixed-overview-shows-quota');
  const subs = await run.tab('subs', true, 'mixed-subscriptions-top');
  const actual = header(subs, 'subs', /^\d+ 个活跃/, /^订阅$/);
  assert(actual.every((position, index) => Math.abs(position - baseline[index]) <= 3),
    'Subs header or artwork does not align with Overview; inspect the top clipping line');
  verifySubscriptionCards(subs);
  run.mark('subs-two-column-ring-cards');

  const usage = await run.tab('usage', true, 'mixed-usage-top');
  header(usage, 'usage', /^V2 交互预演$/, /^用量$/);
  await run.waitFor('usage-quota-bars', (layout) => rowWith(layout, 'quota-bar-', FIXTURE));
  await run.panel('显示样式', true);
  await run.tap('全部卡片');
  await run.waitFor('all-cards-preset', (layout) =>
    run.query(layout, (node) => named('全部卡片')(node) && truth(node.attrs.selected)));
  await run.tab('settings', true, 'all-cards-settings');
  await run.find('全部卡片', named('全部卡片'));
  run.mark('all-cards-summary');
  await run.tab('today', true, 'all-cards-overview');
  await run.find('today-quota-cards', (node) => {
    const heading = run.latest.nodes.find(named('套餐额度'));
    const tile = node.parent?.parent;
    return heading?.parent?.parent && node.type === 'Text' && named(FIXTURE)(node) &&
      tile?.type === 'Row' && inside(tile, heading.parent.parent) && hasRing(run.latest, tile, QUOTA_RING_CENTER);
  });
  run.mark('today-quota-cards');
  await run.tab('usage', true, 'all-cards-usage');
  await run.waitFor('usage-quota-cards', (layout) => !rowWith(layout, 'quota-bar-', FIXTURE) &&
    run.query(layout, (node) => node.type === 'Text' && named(FIXTURE)(node) &&
      node.parent?.type === 'Column' && hasRing(layout, node.parent, QUOTA_RING_CENTER)));

  await run.panel('显示样式', true);
  await run.tap('全部长条');
  await run.waitFor('all-bars-preset', (layout) =>
    run.query(layout, (node) => named('全部长条')(node) && truth(node.attrs.selected)));
  await run.tab('subs', true, 'subs-bars-top');
  for (const name of [FIXTURE, SECOND_FIXTURE]) {
    const title = await run.find(name + '-bar', barTitle(name));
    const row = ancestors(title).find((node) => node.type === 'ListItem');
    assert(run.query(run.latest, (node) => node.type === 'Canvas' && inside(node, row)), 'Missing brand canvas for ' + name);
  }
  run.mark('subs-bars-ai-brand-marks');
  await run.tap(FIXTURE, barTitle(FIXTURE));
  await run.textStep('subscription-detail-brand-mark', '取消决策', (layout) =>
    run.query(layout, (node) => node.type === 'Text' && named(FIXTURE)(node) &&
      node.parent?.type === 'Column' &&
      layout.nodes.some((child) => child.type === 'Canvas' && inside(child, node.parent) && visible(layout, child))));
  run.back();
  await run.waitFor('back-to-subscriptions', (layout) => pane(layout, 'subs'));
}

async function verifyExistingNavigation(run) {
  await run.tab('subs', true, 'subs-before-swipe-actions');
  // Phase 2 leaves all surfaces in bars mode. Only ListItemGroup rows have swipe actions.
  const plan = await run.find(FIXTURE + '-swipeable-bar', barTitle(FIXTURE), { scroll: false });
  const listItem = ancestors(plan).find((node) => node.type === 'ListItem');
  assert(listItem?.bounds, 'Could not locate the fixture ListItem for swipe actions');
  const { left, right } = listItem.bounds;
  const [, y] = point(plan);
  const inset = Math.round((right - left) * 0.13);
  run.input('swipe', right - inset, y, left + inset, y, 600);
  await run.waitFor('subscription-swipe-actions', (layout) => {
    const title = layout.nodes.find(barTitle(FIXTURE));
    const row = title && ancestors(title).find((node) => node.type === 'ListItem');
    return row && ['编辑', '删除'].every((label) => run.query(layout, (node) =>
      inside(node, row) && (named(label)(node) || named(label + '订阅')(node))));
  });
  await run.tab('subs', true, 'dismiss-subscription-swipe');

  await run.openSubscriptionTemplates();
  await run.textStep('template-picker-before-back-test', '选择模板');
  await run.tap('自定义订阅', named('自定义订阅'), { filter: visible });
  await run.textStep('custom-template-editor', '新增订阅', (layout) =>
    run.query(layout, (node) => node.type === 'Button' && named('添加订阅')(node), visible));
  run.back();
  await run.textStep('back-from-editor-returns-to-template-picker', '选择模板');
  run.back();
  await run.waitFor('back-from-template-picker-returns-to-subs', (layout) => pane(layout, 'subs'));

  const settings = await run.tab('settings', true, 'settings-before-season-preview');
  const art = settings.nodes.find(prefix('header-art-settings-'));
  assert(art, 'Missing Settings header artwork');
  const season = art.id.endsWith('-spring') ? ['夏', 'summer'] : ['春', 'spring'];
  await openSettingsSelect(run, '头图季节');
  await run.tap(season[0], named(season[0]), { scroll: false, filter: visible });
  await run.textStep('season-preview-preserves-settings-selection', '仅预览，重新打开后恢复跟随日期',
    (layout) => tabNode(layout, 'settings')?.id.endsWith('-active'));
  await run.tab('settings', true, 'settings-header-after-season-preview');
  assert(run.latest.nodes.some(byId('header-art-settings-' + season[1])), 'Settings artwork did not change seasons');
}

async function verifyDecisionAndEdit(run, fixture) {
  const before = await run.tab('today', true, 'today-before-decision');
  const forecast = forecastSummary(before);
  assert(forecast, 'Missing 30-day projection summary');
  assertPending(before, 2);
  const criterion = (node) => named('计划退')(node) && ancestors(node).some((row) =>
    row.id.startsWith('decision-row-') &&
    run.latest.nodes.some((child) => inside(child, row) && named(FIXTURE)(child)));
  await run.tap('plan-to-cancel', criterion);
  await run.waitFor('planned-cancel-explains-folding-and-reminders', (layout) =>
    run.query(layout, matching(/收起到「已决定」.*最后可取消日.*提醒会保留/), visible));
  await run.tap('知道了', named('知道了'), { scroll: false, filter: visible });
  const foldedDecision = `显示已决定的 1 项（${FIXTURE}）`;
  await run.find(foldedDecision, named(foldedDecision));
  assert(!rowWith(run.latest, 'decision-row-', FIXTURE), 'Planned cancellation stayed expanded');
  run.mark('planned-cancellation-folded');
  const planned = await run.tab('today', true, 'today-pending-decremented');
  assertPending(planned, 1);
  assert.equal(forecastSummary(planned), forecast, 'Planning cancellation changed the 30-day projection');
  await verifyReminderSchedule(run);
  await run.tab('today', true, 'today-before-expanding-decided');
  await run.tap(foldedDecision);
  await run.find('folded-subscription', (node) => named(FIXTURE)(node) && ancestors(node).some(prefix('decision-row-')), { up: true });
  assert(rowWith(run.latest, 'decision-row-', FIXTURE), 'Could not expand the planned cancellation');
  run.mark('planned-cancellation-expanded');
  await run.tap('restore-undecided', (node) => named('待定')(node) && ancestors(node).includes(
    rowWith(run.latest, 'decision-row-', FIXTURE)));
  await run.tab('today', true, 'today-pending-restored');
  assertPending(run.latest, 2);
  assert(!run.latest.nodes.some(named('隐藏已决定的项目')), 'Pending row remained in the decided group');

  await run.tab('subs', true, 'subs-before-near-deadline-edit');
  await run.tap(FIXTURE, barTitle(FIXTURE));
  await run.textStep('known-cancellation-deadline', '最后可取消日');
  await run.tap('编辑', button('编辑'), { scroll: false });
  await run.tap('续费当天', named('续费当天'), { filter: visible });
  await waitForEditorDate(run, 'same-day-cancel-date', fixture.renewal);
  run.mark('editor-change-cancel-by-to-renewal-day');
  await run.tap('续费前 1 天', named('续费前 1 天'), { filter: visible });
  await waitForEditorDate(run, 'one-day-cancel-date', fixture.cancel);
  run.mark('editor-restore-one-day-lead');
  await run.tap('保存', button('保存'), { scroll: false, filter: visible });
  await run.textStep('near-deadline-edit-saved', '取消决策', (layout) =>
    !run.query(layout, named('编辑 · ' + FIXTURE), visible));
  const after = await run.tab('today', true, 'today-after-deadline-edit');
  assert.equal(forecastSummary(after), forecast, 'Editing the cancellation deadline changed the 30-day projection');
  await verifyReminderSchedule(run);
}

function forecastSummary(layout) {
  const label = layout.nodes.find((node) => content(layout, node) && named(PAGES.today)(node));
  return label && layout.nodes.find((node) => node.parent === label.parent && / – /.test(node.text))?.text;
}

const button = (label) => (node) => node.type === 'Button' && named(label)(node);

async function waitForEditorDate(run, step, date) {
  const selector = byId('subscription-cancel-date');
  await run.find(step, selector, { filter: visible, up: true });
  await run.waitFor(step, (layout) => {
    const row = run.query(layout, selector, visible);
    return row && layout.nodes.some((node) => inside(node, row) && node.text.startsWith(date + '（'));
  }, false);
}

async function verifyReminderSchedule(run) {
  await run.panel('提醒与日历', true);
  await run.waitFor('reminder-calendar-schedules', (layout) =>
    run.query(layout, matching(/^日历定时日程 \d+ 条 · 全天无定时 \d+ 条 · 应用内计划 [1-9]\d* 条$/)) &&
    run.query(layout, named(FIXTURE + ' · 取消截止'), visible));
}

async function verifyNotifications(run) {
  await verifyReminderSchedule(run);
  await run.tap('发测试通知', button('发测试通知'));
  const notification = /测试通知已发送|SubPulse 提醒测试|通知权限未开启|通知发送失败/;
  const permission = /^(允许|Allow)$/i;
  const systemSettings = /^(通知管理|通知设置|应用通知|Notification settings|Manage notifications)$/i;
  let result = await run.waitFor('notification-result-or-permission', (layout) =>
    run.query(layout, matching(notification), visible) || run.query(layout, matching(permission), visible) ||
    run.query(layout, matching(systemSettings), visible));
  const allow = run.query(result, matching(permission), visible);
  if (allow && !run.query(result, matching(notification), visible)) {
    run.click(allow);
    result = await run.waitFor('test-notification-result', (layout) => run.query(layout, matching(notification), visible) ||
      run.query(layout, matching(systemSettings), visible));
  }
  const outcome = run.query(result, matching(notification), visible) ?? run.query(result, matching(systemSettings), visible);
  assert(outcome, 'No notification result captured');
  assert(!matching(/通知发送失败/)(outcome), 'Test notification failed: ' + outcome.text);
  if (matching(/通知权限未开启/)(outcome) || matching(systemSettings)(outcome)) {
    console.log('NOTIFICATION_SKIPPED_NO_PERMISSION: app correctly reported the blocked channel');
    await run.start('restore-app-after-notification-settings');
  } else {
    assert(matching(/测试通知已发送|SubPulse 提醒测试/)(outcome), 'Notification success not observed');
    console.log('Notification publish acknowledged by the app or displayed by the system');
  }
}

const widgetAdd = (node) => button('＋ 添加小组件')(node) ||
  (node.type === 'Text' && named('添加')(node) && node.parent?.type === 'Row' && truth(node.parent.attrs.clickable));

async function verifyWidgets(run) {
  for (const [choice, widgetMode] of [['长条', 'bars'], ['卡片', 'cards']]) {
    await run.setLayout('widgets', choice);
    await run.panel('桌面小组件', true);
    await run.find('widget-snapshot', matching(/^快照 #\d+.*数据新鲜$/));
    run.mark('widget-snapshot-' + widgetMode);
    if (widgetMode === 'bars') {
      const toggle = await run.find('模拟数据过期', byId('widget-stale-preview-switch'));
      run.click(toggle);
      await run.find('stale-snapshot-seen', matching(/快照 #.*已标记过期/), { up: true });
      run.mark('widgets-simulated-staleness');
      await run.tap('reset simulated staleness', byId('widget-stale-preview-switch'));
      await run.find('fresh-snapshot-restored', matching(/^快照 #\d+.*数据新鲜$/), { up: true });
      await run.panel('桌面小组件', true);
    }
    await run.tap('add-widget-preview', widgetAdd);
    await run.textStep('widget-preview-open-' + widgetMode, '添加小组件', (layout) =>
      run.query(layout, byId('widget-preview-countdown-' + widgetMode), visible));
    for (const [key, label, description] of STYLES) {
      await run.tap(label, (node) => {
        const preview = run.latest.nodes.find(prefix('widget-preview-'));
        return preview?.parent && inside(node, preview.parent) && !inside(node, preview) &&
          node.type === 'Text' && named(label)(node) && node.parent?.type === 'Row' && truth(node.parent.attrs.clickable);
      }, { filter: visible });
      await run.waitFor('widget-' + widgetMode + '-' + key, (layout) => {
        const preview = run.query(layout, byId('widget-preview-' + key + '-' + widgetMode), visible);
        const note = run.query(layout, matching(/倒计时以数字为主。长条 \/ 卡片的差异主要体现在/), visible);
        return preview && layout.nodes.some((node) => inside(node, preview) && node.text.length > 0) &&
          run.query(layout, matching(description), visible) && (key === 'countdown' ? note : !note);
      });
    }
    run.back();
    await run.textStep('widget-preview-dismissed-' + widgetMode, '桌面小组件', (layout) =>
      !layout.nodes.some(prefix('widget-preview-')));
  }
  const forms = run.shell('hidumper', '-s', 'FormMgr', '-a', '-r').split(/\r?\n/).filter((line) => line.includes(BUNDLE));
  writeFileSync(join(run.dir, 'subpulse-forms.txt'), forms.join('\n') + '\n');
  await run.setLayout('widgets', '长条');
}

function fontRgb(node) {
  const attrs = node.attrs;
  const raw = attrs.FontColor ?? attrs.fontColor ?? attrs.extraAttrs?.FontColor;
  const match = /(?:#|0x)(?:[0-9a-f]{2})?([0-9a-f]{6})\b/i.exec(String(raw ?? ''));
  return match?.[1]?.toUpperCase();
}

function settingsSelect(layout, label, item = layout.nodes.find((node) => content(layout, node) && named(label)(node))) {
  if (!item) return undefined;
  return layout.nodes.find((node) => node.type === 'Select' && ancestors(item).includes(node.parent));
}

async function openSettingsSelect(run, label) {
  const item = await run.find(label, named(label));
  const select = settingsSelect(run.latest, label, item);
  assert(select?.bounds, 'Missing native Select for ' + label);
  run.click(select);
}

async function verifyThemes(run) {
  for (const [theme, color] of [['深色', 'F4F4F2'], ['浅色', '141413']]) {
    await run.tab('settings', true, 'settings-before-theme');
    await openSettingsSelect(run, '外观');
    await run.tap(theme, named(theme), { scroll: false, filter: visible });
    await verifySelectedTheme(run, theme, color);
    const today = await run.tab('today', true, 'theme-overview-' + color);
    header(today, 'today', /^\d+ 项待决定$/, /^\d+月\d+日/);
    const titles = today.nodes.filter((node) => content(today, node) && /^\d+月\d+日/.test(node.text));
    const colors = titles.map(fontRgb).filter(Boolean);
    if (colors.length) assert(colors.includes(color), 'Overview typography did not switch palette: ' + colors.join(', '));
    else console.log('Text colors absent from UITest tree; review paired light/dark screenshots');
    run.scrollForEvidence('scrolled-today-' + color, 'today');
    await run.tab('subs', true, 'theme-subscriptions-' + color);
    run.scrollForEvidence('scrolled-subs-' + color);
    await run.tab('subs', true, 'theme-subscriptions-before-detail-' + color);
    await run.tap(FIXTURE, barTitle(FIXTURE), { up: true });
    await run.textStep('theme-subscription-detail-' + color, '取消决策');
    run.scrollForEvidence('scrolled-sub-detail-' + color);
    await run.tab('usage', true, 'theme-usage-' + color);
    await run.waitFor('theme-quota-readable-' + color, (layout) => rowWith(layout, 'quota-bar-', FIXTURE));
    run.scrollForEvidence('scrolled-usage-' + color, 'usage');
    await run.tab('settings', true, 'theme-settings-' + color);
    run.scrollForEvidence('scrolled-settings-' + color);
    if (theme === '深色') {
      await run.panel('用量同步（Relay）', true);
      await run.tap('查看配置说明', button('查看配置说明'));
      await run.textStep('theme-usage-guide-' + color, '开启「用量与额度」');
      await run.tap('关闭', button('关闭'), { filter: visible });
      await run.waitFor('theme-usage-guide-closed', (layout) =>
        !run.query(layout, named('开启「用量与额度」'), visible));
    }
    await run.panel('显示样式', true);
    run.scrollForEvidence('scrolled-layout-panel-' + color);
  }
  await run.tab('settings', true, 'settings-before-system-theme');
  await openSettingsSelect(run, '外观');
  await run.tap('跟随系统', named('跟随系统'), { scroll: false, filter: visible });
  await verifySelectedTheme(run, '跟随系统', 'system');
}

async function verifySelectedTheme(run, theme, evidence) {
  await run.waitFor('theme-selected-' + evidence, (layout) => {
    const select = settingsSelect(layout, '外观');
    return select && (named(theme)(select) || layout.nodes.some((node) =>
      inside(node, select) && named(theme)(node)));
  });
}

const AUTO_TIME_PARAM = 'persist.time.auto_time';
const CLOCK_TOLERANCE_SECONDS = 5;

function clockSeconds(run) {
  const seconds = run.shell('date', '+%s');
  assert.match(seconds, /^\d{10,}$/, 'Cannot read device time');
  return Number(seconds);
}

function autoTime(run) {
  return run.shell('param get ' + AUTO_TIME_PARAM + ' 2>&1 || true');
}

function setAutoTime(run, value) {
  run.shell('param set ' + AUTO_TIME_PARAM + ' ' + value + ' 2>&1 || true');
  return autoTime(run) === value;
}

function changeClock(run, epochSeconds) {
  const time = new Date(epochSeconds * 1000).toISOString().slice(0, 19).replace('T', ' ');
  const denied = /permission denied|not permitted|access denied|not allowed|set time failed/i;
  for (const args of ['-u -s', '-u']) {
    // A trailing status marker handles HDC versions that exit zero for a failed remote command.
    const output = run.shell("date " + args + " '" + time + "' 2>&1; rc=$?; echo subpulse_date_status=$rc");
    if (denied.test(output)) return 'NO_PERMISSION';
    const status = /(?:^|\n)subpulse_date_status=(\d+)$/.exec(output)?.[1];
    if (status === '0' && Math.abs(clockSeconds(run) - epochSeconds) <= CLOCK_TOLERANCE_SECONDS) return 'SHIFTED';
    if (!status || !/usage:|bad date|invalid|unknown option|illegal option|unrecognized/i.test(output)) {
      throw new Error('Clock command did not take effect: ' + output);
    }
  }
  return 'UNSUPPORTED_DATE';
}

async function verifyTimeShift(run, fixture) {
  if (!isEmulator(run)) {
    console.log('TIME_SHIFT_SKIPPED_NO_EMULATOR: near-deadline creation and editing were verified');
    return;
  }
  const originalAuto = autoTime(run);
  if (!/^(ON|OFF)$/.test(originalAuto)) {
    console.log('TIME_SHIFT_SKIPPED_NO_PERMISSION: automatic-time state is unavailable');
    return;
  }
  await run.start('refresh-before-clock-probe');
  await run.panel('桌面小组件', true);
  await run.find('widget-fresh-before-clock', matching(/^快照 #\d+.*数据新鲜$/));
  const addPreview = await run.find('widget-preview-before-clock', widgetAdd, { up: true });
  const clockReadStarted = performance.now();
  const originalClock = clockSeconds(run);
  const hostStart = (clockReadStarted + performance.now()) / 2;
  const restoreEpoch = () => originalClock + Math.round((performance.now() - hostStart) / 1000);
  const moveTo = (epochMs) => {
    if (run.clockInterrupted) throw new Error('Clock probe interrupted');
    assert.equal(changeClock(run, Math.floor(epochMs / 1000)), 'SHIFTED', 'Lost clock access after initial shift');
  };
  // Phase 2 uses the default Asia/Shanghai display zone and Los Angeles billing
  // zone. 04:00 UTC is noon on the cancellation day in the display zone.
  const cutoff = Date.parse(fixture.cancel + 'T04:00:00Z');
  const shift = originalClock + 7 * 60 * 60;
  const latestQuotaProbe = cutoff - 4 * DAY;
  assert(shift * 1000 < latestQuotaProbe, 'Time probe needs fresh fixture dates before the first cancellation reminder');
  let touchedClock = false;
  const interrupt = () => { run.clockInterrupted = true; };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    if (originalAuto === 'ON' && !setAutoTime(run, 'OFF')) {
      console.log('TIME_SHIFT_SKIPPED_NO_PERMISSION: cannot disable automatic time');
      return;
    }
    touchedClock = true;
    const result = changeClock(run, shift);
    if (result !== 'SHIFTED') {
      console.log('TIME_SHIFT_SKIPPED_' + result + ': date -s did not advance the clock');
      return;
    }
    run.click(addPreview);
    await run.waitFor('clock-shift-stale-widget-preview', (layout) =>
      run.query(layout, (node) => named('已过期')(node) &&
        ancestors(node).some(byId('widget-preview-countdown-bars')), visible));
    run.back();

    const weekly = 7 * DAY;
    const anchor = Date.parse('2026-11-28T04:00:00Z');
    // Keep the quota launches before the first fixture reminder, so those
    // launches cannot acknowledge the cancellation notice the probe needs later.
    const nextReset = anchor + Math.ceil((shift * 1000 + 60 * 60_000 - anchor) / weekly) * weekly;
    const reset = nextReset + 10 * 60_000 < latestQuotaProbe ? nextReset : nextReset - weekly;
    moveTo(reset - 10 * 60_000);
    await run.start('clock-before-quota-reset', true);
    await run.waitFor('clock-quota-before-reset', (layout) => {
      const row = rowWith(layout, 'quota-bar-', FIXTURE);
      return row && run.query(layout, (node) => inside(node, row) && named('0%')(node));
    });
    moveTo(reset + 10 * 60_000);
    await run.start('clock-after-quota-reset', true);
    await run.waitFor('clock-quota-new-period', (layout) => {
      const row = rowWith(layout, 'quota-bar-', FIXTURE);
      return row && layout.nodes.some((node) => inside(node, row) && named('100%')(node));
    });
    await run.tap('停滞', scenario('停滞'));
    // Scroll to the top after changing the scenario, then check the scoped row.
    await run.tab('usage', true, 'clock-stalled-scenario');
    await run.waitFor('clock-stalled-quota-is-unknown', (layout) => {
      const row = rowWith(layout, 'quota-bar-', FIXTURE);
      return row && layout.nodes.some((node) => inside(node, row) && named('未知')(node)) &&
        layout.nodes.some((node) => inside(node, row) && /之后已重置/.test(node.text)) &&
        !layout.nodes.some((node) => inside(node, row) && /^\d+%$/.test(node.text));
    });
    await run.tap('正常', scenario('正常'));
    await run.waitFor('clock-normal-scenario-restored', (layout) => run.query(layout, (node) =>
      scenario('正常')(node) && truth(node.parent.attrs.selected)));

    moveTo(cutoff);
    await run.start('clock-cancel-deadline');
    await run.waitFor('clock-cancel-by-reminder', () =>
      run.startupNotices.some((text) => text.includes(FIXTURE) && text.includes('今天是最后取消日')));
    await run.find('due-cancel-row', (node) => named(FIXTURE)(node) && ancestors(node).some(prefix('decision-row-')));
    const due = rowWith(run.latest, 'decision-row-', FIXTURE);
    assert(run.latest.nodes.some((node) => inside(node, due) && named('今天')(node)),
      'Expected Today countdown to indicate the cancellation deadline is today');
    run.mark('clock-cancel-by-urgency');

    moveTo(Date.parse(fixture.renewal + 'T20:00:00Z'));
    await run.start('clock-deadline-just-passed');
    await run.find('overdue-cancel-row', (node) => named(FIXTURE)(node) && ancestors(node).some(prefix('decision-row-')));
    const overdue = rowWith(run.latest, 'decision-row-', FIXTURE);
    assert(run.latest.nodes.some((node) => inside(node, overdue) && matching(/已过取消截止日/)(node)),
      'Expected an overdue cancel-by label before renewal rolls forward');
    run.mark('clock-cancel-by-overdue');

    moveTo(Date.parse(fixture.renewal + 'T20:00:00Z') + DAY);
    await run.start('clock-after-renewal');
    await run.tab('subs', true, 'clock-after-renewal-subscriptions');
    await run.tap(FIXTURE, barTitle(FIXTURE));
    await run.tap('编辑', button('编辑'), { scroll: false });
    const newRenewalRow = await run.find('rolled-renewal-date', byId('subscription-renewal-date'), { filter: visible });
    const newRenewal = readDate(newRenewalRow, run.latest);
    const newCancelRow = await run.find('rolled-cancel-date', byId('subscription-cancel-date'), { filter: visible });
    const newCancel = readDate(newCancelRow, run.latest);
    assert(Date.parse(newRenewal) - Date.parse(fixture.renewal) >= 28 * DAY, 'Next renewal did not roll forward a month');
    assert.equal(Date.parse(newRenewal) - Date.parse(newCancel), DAY, 'Roll-forward lost cancellation lead time');
    run.mark('clock-renewal-roll-forward');
    run.back();
  } finally {
    // Restore automatic time even when clock restoration or an assertion fails.
    try {
      if (touchedClock && Math.abs(clockSeconds(run) - restoreEpoch()) > CLOCK_TOLERANCE_SECONDS) {
        assert.equal(changeClock(run, restoreEpoch()), 'SHIFTED', 'Failed to restore device clock');
      }
    } finally {
      try {
        if (autoTime(run) !== originalAuto) assert(setAutoTime(run, originalAuto), 'Failed to restore automatic time');
        if (touchedClock) assert(Math.abs(clockSeconds(run) - restoreEpoch()) <= CLOCK_TOLERANCE_SECONDS,
          'Device clock did not restore cleanly');
      } finally {
        process.off('SIGINT', interrupt);
        process.off('SIGTERM', interrupt);
      }
    }
  }
}

const scenario = (label) => (node) => node.type === 'Text' && named(label)(node) &&
  node.parent?.type === 'Row' && truth(node.parent.attrs.clickable);

function usage() {
  console.log('Usage: node tools/verify-ui-device.mjs [--target TARGET] [--bundle-id ID] [--output DIR]\n' +
    '       [--screenshots key|all] [--phase all|1|2|3|4] [--probe-time-shift]\n' +
    '       [--skip-install | --clean-emulator --target TARGET --hap SIGNED_HAP]\n\n' +
    'Defaults: key screenshots, all phases, and the existing installation. Phase 1 requires a fresh ledger.\n' +
    'Phase 1 covers onboarding and tabs. Phase 2 creates fixtures and checks layouts and branding.\n' +
    'Phase 3 covers subscription navigation, decisions and editing. Phase 4 covers notifications, widgets,\n' +
    'themes and optional time shifts. Run phases in order with the same target, installation, and --output\n' +
    'directory. Start at phase 1 when switching from the old three-phase suite.\n' +
    'Cleaning requires an explicit emulator target and replacement signed HAP. Use --probe-time-shift on a test emulator.\n' +
    'The clock probe restores device time and automatic time, and leaves the fixture’s rolled renewal in the test ledger.');
}

export function readResumeFixture(stateFile, target, firstPhase) {
  let state;
  try {
    state = JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch (error) {
    throw new Error('Cannot resume; finish the preceding phase for this target and --output directory: ' + stateFile,
      { cause: error });
  }
  assert.equal(state?.target, target, 'Resume state belongs to another target');
  assert.equal(state.phase, firstPhase - 1, 'The last completed phase must be ' + (firstPhase - 1) + ' before resuming');
  if (firstPhase === 2) return undefined;
  const { fixture } = state;
  assert.match(fixture?.renewal ?? '', /^\d{4}-\d{2}-\d{2}$/, 'Missing fixture renewal date in resume state');
  assert.equal(Date.parse(fixture.renewal) - Date.parse(fixture.cancel), DAY, 'Invalid fixture dates in resume state');
  return fixture;
}

export function saveResumeState(stateFile, dir, { phase, target, fixture }) {
  const checkpoint = join(dir, 'phase-checkpoint.json');
  const state = phase === 1 ? { phase, target } : { phase, target, fixture };
  writeFileSync(checkpoint, JSON.stringify(state) + '\n');
  renameSync(checkpoint, stateFile);
}

async function main() {
  const { values } = parseArgs({ options: {
    target: { type: 'string' }, 'bundle-id': { type: 'string' }, output: { type: 'string' }, hap: { type: 'string' },
    screenshots: { type: 'string', default: 'key' }, phase: { type: 'string', default: 'all' },
    'skip-install': { type: 'boolean' },
    'clean-emulator': { type: 'boolean' }, 'probe-time-shift': { type: 'boolean' }, help: { type: 'boolean', short: 'h' }
  } });
  if (values.help) return usage();
  BUNDLE = values['bundle-id'] ?? BUNDLE;
  assert(/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/.test(BUNDLE), 'Invalid bundle ID');
  values.target ??= process.env.HDC_DEVICE_SERIAL;
  assert(['key', 'all'].includes(values.screenshots), '--screenshots must be key or all');
  assert(['all', '1', '2', '3', '4'].includes(values.phase), '--phase must be all, 1, 2, 3, or 4');
  const firstPhase = values.phase === 'all' ? 1 : Number(values.phase);
  const lastPhase = values.phase === 'all' ? 4 : firstPhase;
  assert(!(values['skip-install'] && values['clean-emulator']), 'Use either --skip-install or --clean-emulator');
  assert(!values['clean-emulator'] || firstPhase === 1, '--clean-emulator requires --phase 1 or all');
  assert(!values['probe-time-shift'] || lastPhase === 4, '--probe-time-shift requires --phase 4 or all');
  assert(!values['clean-emulator'] || (values.target && values.hap), '--clean-emulator requires --target and --hap');
  assert(!values.hap || values['clean-emulator'], '--hap is only used with --clean-emulator');
  const hap = values.hap && resolve(values.hap);
  if (hap) assert(statSync(hap).isFile() && /\.hap$/i.test(hap) && !/unsigned\.hap$/i.test(hap), 'Select a signed HAP file');
  const list = () => hdc(['list', 'targets']).split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !line.includes('[Empty]'));
  let targets = list();
  if (values.target?.includes(':') && !targets.includes(values.target)) {
    hdc(['tconn', values.target]);
    targets = list();
  }
  if (!values.target) assert.equal(targets.length, 1, 'Connect one test device or specify --target');
  const target = values.target ?? targets[0];
  assert(targets.includes(target), 'Requested target is not connected');

  const base = resolve(values.output ?? tmpdir());
  mkdirSync(base, { recursive: true });
  const targetKey = createHash('sha256').update(target + (BUNDLE === 'com.example.subpulse' ? '' : '/' + BUNDLE)).digest('hex').slice(0, 16);
  // A three-phase checkpoint can have the same fields but represents different work.
  const stateFile = join(base, 'subpulse-ui-resume-v2-' + targetKey + '.json');
  let fixture = firstPhase > 1 ? readResumeFixture(stateFile, target, firstPhase) : undefined;
  const dir = mkdtempSync(join(base, 'subpulse-ui-'));
  const run = new DeviceRun(target, dir, values.screenshots);
  console.log('Target ' + target + '\nArtifacts ' + dir);
  const started = performance.now();
  try {
    if (values['clean-emulator']) {
      assert(isEmulator(run), 'Target does not identify as an emulator');
      rmSync(stateFile, { force: true });
      if (installed(run)) assert.match(run.raw('uninstall', BUNDLE), /success/i, 'Emulator uninstall failed');
      assert.match(run.raw('install', hap), /success/i, 'Emulator install failed. Check that the HAP is signed.');
    }
    assert(installed(run), 'Install the current SubPulse HAP before running the suite');
    run.beginLogs();
    if (firstPhase === 1) rmSync(stateFile, { force: true });
    run.fixtureNoticesAllowed = firstPhase > 2;
    await run.start(firstPhase === 1 ? 'initial-launch' : 'resume-phase-' + firstPhase);
    for (let phase = firstPhase; phase <= lastPhase; phase++) {
      console.log('PHASE ' + phase);
      if (phase === 1) {
        await verifyFresh(run);
        run.checkLogs();
        await verifyGuideAndTabs(run);
      } else if (phase === 2) {
        run.fixtureNoticesAllowed = true;
        fixture = await run.addPlan(FIXTURE, { requireEmpty: true });
        await run.addPlan(SECOND_FIXTURE);
        run.checkLogs();
        await verifyLayoutsAndBranding(run);
      } else if (phase === 3) {
        await verifyExistingNavigation(run);
        run.checkLogs();
        await verifyDecisionAndEdit(run, fixture);
      } else {
        await verifyNotifications(run);
        run.checkLogs();
        await verifyWidgets(run);
        run.checkLogs();
        await verifyThemes(run);
        run.checkLogs();
        if (values['probe-time-shift']) await verifyTimeShift(run, fixture);
      }
      run.phase = phase === lastPhase ? 'final-hilog-sweep' : 'phase-' + phase + '-end';
      run.checkLogs();
      saveResumeState(stateFile, dir, { phase, target, fixture });
    }
    console.log('DEVICE UI CHECKS PASSED in ' + ((performance.now() - started) / 1000).toFixed(1) +
      ' s. Screenshots and layout trees: ' + dir);
  } catch (error) {
    console.error('Failed phase: ' + run.phase + '\nArtifacts: ' + dir);
    if (run.cursor !== undefined) {
      try { run.checkLogs(); } catch (fault) { console.error(fault.message); }
    }
    try { run.capture('failure', !!run.latest); } catch (captureError) { console.error(captureError.message); }
    throw error;
  } finally {
    try { run.shell('rm', '-f', run.remote + '.json', run.remote + '.png'); }
    catch (error) { console.error('Could not remove this run’s device artifacts: ' + error.message); }
  }
}

if (import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
