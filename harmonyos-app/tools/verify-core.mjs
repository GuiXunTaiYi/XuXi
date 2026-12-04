import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DeviceRun, flatten, readResumeFixture, saveResumeState, verifySubscriptionCards } from './verify-ui-device.mjs';

const app = fileURLToPath(new URL('../', import.meta.url));
const sdk = process.env.DEVECO_SDK_HOME;
if (!sdk) {
  throw new Error('DEVECO_SDK_HOME environment variable is required to locate the OpenHarmony TypeScript compiler.');
}
const require = createRequire(import.meta.url);
const ts = require(resolve(sdk, 'default/openharmony/ets/build-tools/ets-loader/node_modules/typescript'));

function etsSource(file, source = readFileSync(file, 'utf8')) {
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.ETS);
}

function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function propertyName(node) {
  return node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) ? node.text : undefined;
}

function inlineBuilderParamViolations(sources) {
  const options = { noLib: true, allowNonTsExtensions: true, module: ts.ModuleKind.ESNext };
  const host = ts.createCompilerHost(options);
  const canonical = (file) => host.getCanonicalFileName(resolve(file));
  const sourceNames = new Map(sources.map((source) => [source, source.fileName]));
  const files = new Map(sources.map((source) => [canonical(source.fileName), source]));
  host.getSourceFile = (file) => files.get(canonical(file));
  host.resolveModuleNames = (specifiers, importer) => specifiers.map((specifier) => {
    if (!specifier.startsWith('.')) return undefined;
    const base = resolve(dirname(importer), specifier);
    const file = [base, base + '.ets', resolve(base, 'index.ets')].find((candidate) => files.has(canonical(candidate)));
    return file ? { resolvedFileName: file, extension: '.ets' } : undefined;
  });
  const program = ts.createProgram(sources.map((source) => resolve(source.fileName)), options, host);
  const checker = program.getTypeChecker();

  const violations = [];
  for (const source of sources) {
    walk(source, (node) => {
      if (!ts.isCallExpression(node)) return;
      const argument = node.arguments[0];
      if (!argument) return;
      const props = ts.skipOuterExpressions(argument);
      if (!ts.isObjectLiteralExpression(props)) return;
      let symbol = checker.getSymbolAtLocation(node.expression);
      if (symbol && (symbol.flags & ts.SymbolFlags.Alias)) symbol = checker.getAliasedSymbol(symbol);
      const component = symbol?.declarations?.find((declaration) =>
        ts.isStructDeclaration(declaration) || ts.isClassDeclaration(declaration));
      if (!component) return;
      const builderProps = new Set(component.members.filter((member) =>
        ts.getDecorators(member)?.some(({ expression }) =>
          (ts.isCallExpression(expression) ? expression.expression : expression).getText() === 'BuilderParam'))
        .map((member) => propertyName(member.name)));
      for (const property of props.properties) {
        const name = propertyName(property.name);
        if (!name || !ts.isPropertyAssignment(property) || !builderProps.has(name)) continue;
        let containsArrow = false;
        walk(property.initializer, (child) => { if (ts.isArrowFunction(child)) containsArrow = true; });
        if (!containsArrow) continue;
        const { line, character } = source.getLineAndCharacterOfPosition(property.getStart(source));
        violations.push(sourceNames.get(source) + ':' + (line + 1) + ':' + (character + 1) +
          ' Inline arrow passed to ' + node.expression.getText(source) + '.' + name);
      }
    });
  }
  return violations;
}
const arkDataMock = 'data:text/javascript,' + encodeURIComponent(`
  export const preferences = {};
  export const relationalStore = {
    SecurityLevel: { S2: 2 }, TransactionType: { IMMEDIATE: 'IMMEDIATE' },
    getRdbStore: (context) => context.openDatabase()
  };
`);
const networkMock = 'data:text/javascript,' + encodeURIComponent(`
  export const responses = new Map();
  export const requests = [];
  export const http = {
    RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 'string' },
    createHttp: () => ({
      async request(url) {
        requests.push(url);
        return responses.has(url) ? { responseCode: 200, result: JSON.stringify(responses.get(url)) } : { responseCode: 404 };
      },
      destroy() {}
    })
  };
`);
const coreFileMock = 'data:text/javascript,' + encodeURIComponent(
  'export const fileIo = {}; export const fileUri = { getUriFromPath: (path) => "file://" + path };');
const hilogMock = 'data:text/javascript,export const hilog = { info() {}, warn() {}, error() {} }';
const formKitMock = 'data:text/javascript,export const formProvider = {};' +
  'export const formInfo = { FormDimension: { Dimension_1_2: 1, Dimension_2_2: 2, Dimension_2_4: 3 } };' +
  'export const formBindingData = { createFormBindingData: (payload) => payload };';
const nativeReminderMock = 'data:text/javascript,' + encodeURIComponent(`
  export const state = { access: true };
  export const abilityAccessCtrl = {
    GrantStatus: { PERMISSION_GRANTED: 0, PERMISSION_DENIED: -1 },
    createAtManager: () => ({
      checkAccessTokenSync: (_token, permission) => (state.permitted?.(permission) ?? state.access) ? 0 : -1,
      requestPermissionsFromUser: (_context, permissions) => state.request?.(permissions),
      requestPermissionOnSetting: (_context, permissions) => state.settings?.(permissions)
    })
  };
  export const bundleManager = {
    BundleFlag: { GET_BUNDLE_INFO_WITH_APPLICATION: 1 },
    getBundleInfoForSelfSync: () => ({ appInfo: { accessTokenId: 1 } })
  };
  export const calendarManager = {
    EventType: { NORMAL: 0 }, CalendarType: { LOCAL: 0 }, getCalendarManager: () => state.manager
  };
  export const reminderAgentManager = {
    getAllValidReminders: async () => state.agents ?? [],
    cancelReminder: async (id) => state.cancelAgent?.(id),
    publishReminder: () => { throw new Error('Unexpected ReminderAgent publication'); }
  };
  export const notificationManager = {};
  export const ConfigurationConstant = { ColorMode: { COLOR_MODE_DARK: 0 } };
  export const util = {};
  export const rcp = {};
`);
const mockedReminderKits = new Set([
  '@kit.AbilityKit', '@kit.CalendarKit', '@kit.BackgroundTasksKit',
  '@kit.NotificationKit', '@kit.ArkTS', '@kit.RemoteCommunicationKit'
]);
const buildProfileMock = 'data:text/javascript,' + encodeURIComponent(`
  export let STORE_OFFLINE = false;
  export function setOffline(value) { STORE_OFFLINE = value; }
`);
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'entry/BuildProfile') return { url: buildProfileMock, shortCircuit: true };
    if (specifier === '@kit.CoreFileKit') return { url: coreFileMock, shortCircuit: true };
    if (specifier === '@kit.ArkData') return { url: arkDataMock, shortCircuit: true };
    if (specifier === '@kit.FormKit') return { url: formKitMock, shortCircuit: true };
    if (specifier === '@kit.NetworkKit') return { url: networkMock, shortCircuit: true };
    if (specifier === '@kit.PerformanceAnalysisKit') return { url: hilogMock, shortCircuit: true };
    if (mockedReminderKits.has(specifier)) return { url: nativeReminderMock, shortCircuit: true };
    if (specifier.startsWith('.') && /\.(ets|ts)$/.test(context.parentURL ?? '') && !/\.(ets|ts)$/.test(specifier)) {
      return next(specifier + (context.parentURL.endsWith('.ets') ? '.ets' : '.ts'), context);
    }
    if (specifier.endsWith('.ets') || specifier.endsWith('.ts')) {
      return { url: new URL(specifier, context.parentURL).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!/\.(ets|ts)$/.test(url)) return next(url, context);
    // Node parses standard ESM. Platform modules stay mocked and tests assert no offline request.
    const source = readFileSync(fileURLToPath(url), 'utf8').replace(/^import lazy /gm, 'import ');
    return { format: 'module', shortCircuit: true, source: ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
    }).outputText };
  }
});

const core = (name) => import(pathToFileURL(resolve(app, 'entry/src/main/ets/core', name + '.ets')).href);
const web = (name) => import(pathToFileURL(resolve(app, '../web-verify/packages/core/src', name + '.ts')).href);
const [
  { renewalSequence, inferCycleFromDates }, { periodToUtcRange, zonedTimeToEpochMs }, { convertTotals, convertMinor },
  { buildDecisionQueue, countPendingDecisions, foldedDecisionsLabel, todayDecisionGroup },
  { parseBackup, serializeBackup, isRestrictedDirectOpenUrl, safeActionUrl },
  { createBackup: webBackup, parseBackup: parseWeb },
  { buildIcsCalendar, planCalendarEvents }, { summarizeMonthPayments }, { planReminders, reconcileReminders, sameReminderSchedules },
  { buildWidgetSnapshot, isSnapshotStale, sameWidgetQuotas, withStaleness, WIDGET_MAX_AGE_MS, WIDGET_MAX_QUOTAS },
  { projectUpcomingCharges }, { buildMockUsage, buildMockQuotas },
  { assignUsageItem, summarizeUsage, summarizeWeeklyUsage, weeklyQuotaStatus },
  { assessQuota, compareQuotaUrgency, quotaAlertLevel, quotaPeriodKey, quotaStaleAfterMs }, { SUBSCRIPTION_TEMPLATES },
  { buildLedgerSnapshot, firstWidgetSnapshot, normalizeQuotaRefreshMin, reconcileRestoredWidgetConfigs,
    sanitizeWidgetConfigs, widgetScopeText },
  {
    formatFxRateDecimal, parseFawazFxResponse, parseFrankfurterFxResponse,
    parseErApiFxResponse, resolveEffectiveFxDate
  }
] = await Promise.all([
  core('cycle'), core('timezone'), core('money'), core('decisions'), core('backup'), web('backup'),
  core('calendar'), core('payments'), core('reminders'), core('widget'), core('projection'), core('mockUsage'), core('usage'),
  core('quota'), core('templates'), core('widgetConfig'), core('fxParse')
]);
const { normalizeQuotaLayout, sanitizeLayouts, layoutsSummary } = await core('layouts');
const { isUpcomingReminder } = await core('reminders');
const { TOP_BLUR_BAND, topBlurStops } = await core('immersiveChrome');
const { WIDGET_GRID_GAP, WIDGET_GRID_PITCH, WIDGET_GRID_SLOT, widgetGridHeight, widgetGridY,
  widgetPreviewScale, widgetPreviewSize } = await core('widgetPreview');
const { visibleTabKeys, tabIndexOf, tabKeyAt, visiblePage, resolveUsageTabEnabled, shouldShowUsageGuide } =
  await core('usageNavigation');
const { rollForwardSubscription, termAt, termsAt } = await core('terms');
const { buildPopupQueue, emptyPopupState } = await core('popups');
const { BRANDS, brandOf } = await core('brands');
const { BRAND_GLYPHS } = await core('brandGlyphs');
const webSrc = (name) => import(pathToFileURL(resolve(app, '../web-verify/apps/web/src', name + '.ts')).href);
const { BRANDS: webBrands, brandOf: webBrandOf } = await webSrc('lib/brands');
const { BRAND_GLYPHS: webGlyphs } = await webSrc('components/brandGlyphs');
const vectors = JSON.parse(readFileSync(resolve(app, '../web-verify/spec/test-vectors/billing-edge-cases.json'), 'utf8'));

let vectorCount = 0, regressionCount = 0;
function recordPass(label, vector) {
  if (vector) vectorCount++;
  else regressionCount++;
  process.stdout.write('PASS ' + label + '\n');
}
function check(label, fn, vector = false) {
  fn();
  recordPass(label, vector);
}
async function checkAsync(label, fn) {
  await fn();
  recordPass(label, false);
}
check('static ArkTS gate rejects inline arrows for @BuilderParam and permits named builders and event callbacks', () => {
  const component = etsSource('Pane.ets', 'export struct Pane { @BuilderParam content: () => void; }');
  const fixtures = etsSource('Usage.ets', [
    "import { Pane as Alias } from './Pane';",
    'struct View { build() { Column() {',
    '  Pane({ content: this.render, onClick: () => {} })',
    '  Alias({ content: (() => {}) })',
    '  Other({ content: () => {} })',
    '}}}'
  ].join('\n'));
  assert.deepEqual(inlineBuilderParamViolations([component, fixtures]),
    ['Usage.ets:4:11 Inline arrow passed to Alias.content']);

  const sourceRoot = resolve(app, 'entry/src/main/ets');
  const sources = readdirSync(sourceRoot, { recursive: true }).filter((file) => file.endsWith('.ets'))
    .map((file) => etsSource(resolve(sourceRoot, file)));
  assert.deepEqual(inlineBuilderParamViolations(sources), [], 'Use a named @Builder for @BuilderParam props');
});

check('static ArkTS gate follows renamed default and re-exported namespace components', () => {
  const component = etsSource('ui/Pane.ets', 'export default struct InternalName { @BuilderParam content: () => void; }');
  const barrel = etsSource('ui/index.ets', "export { default as Pane } from './Pane';");
  const consumer = etsSource('View.ets', [
    "import Renamed from './ui/Pane';",
    "import * as Panels from './ui';",
    'Renamed({ content: () => {} });',
    'Panels.Pane({ content: () => {} });'
  ].join('\n'));
  assert.deepEqual(inlineBuilderParamViolations([component, barrel, consumer]), [
    'View.ets:3:11 Inline arrow passed to Renamed.content',
    'View.ets:4:15 Inline arrow passed to Panels.Pane.content'
  ]);
});

check('static ArkTS gate ignores unrelated same-name locals and lexically shadowed imports', () => {
  const component = etsSource('component/Pane.ets', 'export struct Pane { @BuilderParam content: () => void; }');
  const consumer = etsSource('View.ets', [
    "import { Pane as Panel } from './component/Pane';",
    'function Pane(options: Object) {}',
    'Pane({ content: () => {} });',
    'function render(Panel: (options: Object) => void) { Panel({ content: () => {} }); }'
  ].join('\n'));
  assert.deepEqual(inlineBuilderParamViolations([component, consumer]), []);
});

check('top blur band preserves physical inset and emits monotonic clamped stops', () => {
  assert.deepEqual(topBlurStops(36, 800), [[1, 0], [0.65, 36 / 800], [0, (36 + TOP_BLUR_BAND) / 800]]);
  assert.deepEqual(topBlurStops(1_000, 160), [[1, 0], [0.65, 0.85], [0, 0.95]]);
  for (const [top, height] of [[0, 0], [-5, -1], [36, 25000], [1000, 1], [NaN, Infinity]]) {
    const [[, start], [, middle], [, end]] = topBlurStops(top, height);
    assert.equal(start, 0);
    assert(middle >= 0.01 && middle <= 0.85);
    assert(end >= middle + 0.01 && end <= 0.95);
  }
});

check('compact widget previews share reference device proportions and scale both axes and grid tracks together', () => {
  const compact = widgetPreviewSize('compact');
  const small = widgetPreviewSize('small');
  const wide = widgetPreviewSize('medium');
  assert.deepEqual(compact, { width: 160, height: 60, radius: 18, padX: 10, padY: 6 });
  assert.deepEqual([small.width, small.height, wide.width, wide.height], [160, 160, 336, 160]);
  assert.equal(wide.width, 2 * small.width + WIDGET_GRID_GAP);
  assert.equal(58 - compact.padY * 2, 46);
  assert.equal(WIDGET_GRID_SLOT, 72);
  assert.equal(WIDGET_GRID_PITCH, 88);
  assert.equal(widgetGridHeight(0, 1), 0);
  assert.equal(widgetGridHeight(2, 1), small.height);
  assert.equal(widgetGridY(0, 'compact', 1), 6);
  assert.equal(widgetGridY(1, 'compact', 1), 94);
  assert.equal(widgetGridY(2, 'medium', 1), 176);
  const scale = widgetPreviewScale(252, wide.width);
  assert.equal(scale, 0.75);
  assert.equal(small.width * scale, 120);
  assert.equal(compact.height * scale, 45);
  assert.equal(widgetGridY(1, 'compact', scale), 70.5);
  assert.equal(widgetGridHeight(2, scale), 120);
  assert.equal(widgetPreviewScale(300, compact.width), 1);
  assert.equal(widgetPreviewScale(0, wide.width), 1);
  assert.equal(widgetPreviewScale(NaN, wide.width), 1);
});

check('visible tab keys round-trip across both layouts and hidden Usage falls back to Today', () => {
  assert.deepEqual(visibleTabKeys(false), ['today', 'subs', 'settings']);
  assert.deepEqual(visibleTabKeys(true), ['today', 'subs', 'usage', 'settings']);
  for (const enabled of [false, true]) {
    const keys = visibleTabKeys(enabled);
    keys.forEach((key, index) => {
      assert.equal(tabIndexOf(key, enabled), index);
      assert.equal(tabKeyAt(index, enabled), key);
      assert.equal(visiblePage(key, enabled), key);
    });
    for (const invalid of [-1, 1.5, keys.length]) assert.equal(tabKeyAt(invalid, enabled), undefined);
  }
  assert.equal(tabIndexOf('usage', false), -1);
  assert.equal(visiblePage('usage', false), 'today');
  assert.equal(tabKeyAt(2, true), 'usage'); // stable external launch route
  assert.equal(tabIndexOf('settings', false), 2);
  assert.equal(tabIndexOf('settings', true), 3);
});

check('usage preferences respect explicit choices and show the guide at the first eligible entry', () => {
  assert.equal(resolveUsageTabEnabled(undefined, false), false);
  assert.equal(resolveUsageTabEnabled(undefined, true), true);
  assert.equal(resolveUsageTabEnabled(false, true), false);
  assert.equal(resolveUsageTabEnabled(true, false), true);
  assert.equal(shouldShowUsageGuide('toggle', false, undefined, false), true);
  assert.equal(shouldShowUsageGuide('toggle', false, false, true), false);
  assert.equal(shouldShowUsageGuide('toggle', false, true, false), false);
  assert.equal(shouldShowUsageGuide('usage', true, false, false), true);
  assert.equal(shouldShowUsageGuide('usage', false, false, false), false);
  assert.equal(shouldShowUsageGuide('usage', true, false, true), false);
  assert.equal(shouldShowUsageGuide('usage', true, true, false), false);
  assert.equal(shouldShowUsageGuide('settings', true, true, true), true);
  assert.equal(shouldShowUsageGuide('settings', false, true, false), false);
});
for (const c of vectors.renewalAdvanceCases) check(c.id, () => {
  assert.deepEqual(renewalSequence(c.input.startLocalDate, c.input, c.input.steps), c.expectedSequence);
}, true);
for (const c of vectors.timezonePeriodCases) check(c.id, () => {
  const i = c.input;
  assert.deepEqual(periodToUtcRange(i.periodStartLocalDate, i.periodEndLocalDate, i.billingZone), c.expected);
}, true);
for (const c of vectors.fxConversionCases) check(c.id, () => {
  const i = c.input;
  const rates = i.rates.map((r) => ({ ...r, effectiveDate: '2026-01-01', source: 'manual' }));
  const result = convertTotals(i.items, i.targetCurrency, rates);
  for (const [key, expected] of Object.entries(c.expected)) assert.deepEqual(result[key], expected);
  if (!c.expected.complete) assert.equal(result.convertedMinor, null);
}, true);
for (const c of vectors.decisionQueueCases) check(c.id, () => {
  const queue = buildDecisionQueue(c.input.subscriptions, c.input.todayLocalDate);
  // The upstream queue omits confirmed cancellations; keep its order check for all other entries.
  assert.deepEqual(queue.filter((row) => row.decisionState !== 'cancel_confirmed').map((row) => row.subscriptionId), c.expectedOrder);
  for (const [id, expected] of Object.entries(c.expectedCancelByKnown)) {
    assert.equal(queue.find((row) => row.subscriptionId === id).cancelByKnown, expected);
  }
}, true);

const expected = Object.entries(vectors).filter(([name]) => name.endsWith('Cases')).reduce((sum, [, cases]) => sum + cases.length, 0);
assert.equal(vectorCount, expected, 'Every vector group must be exercised');
const now = '2026-11-25T08:00:00.000Z';
const sub = {
  id: 'alpha', name: '订阅 A', category: 'chat', status: 'active', billingZone: 'America/Los_Angeles',
  anchorDay: 30, monthEndPolicy: 'clamp_to_month_end', nextRenewalLocalDate: '2026-11-30',
  cancelByLocalDate: '2026-11-30', cancelActionUrl: 'https://example.com/manage', decisionState: 'undecided',
  autoRenew: true, remindOffsetsDays: [1, 1], notes: '', createdAtUtc: '2026-01-01T00:00:00Z', updatedAtUtc: now
};
const term = {
  id: 'old', subscriptionId: 'alpha', effectiveFromLocalDate: '2026-01-01', amountMinor: 2000,
  currency: 'USD', cycleUnit: 'month', cycleInterval: 1
};
const payment = {
  id: 'paid', subscriptionId: 'alpha', amountMinor: 1800, currency: 'USD', paidLocalDate: '2026-11-15',
  note: '', createdAtUtc: now
};
const data = { subscriptions: [sub], terms: [term], payments: [payment], fxRates: [], displayZone: 'Asia/Shanghai',
  displayCurrency: 'CNY' };

check('the folded decision label names the first decided subscription and excludes the pending row', () => {
  const planned = { ...sub, id: 'planned', name: 'ChatGPT Plus', decisionState: 'cancel_planned' };
  const keep = { ...sub, id: 'keep', name: 'Claude Pro', decisionState: 'keep' };
  const folded = (subs) => todayDecisionGroup(buildDecisionQueue(subs, '2026-11-29'), false);
  assert.equal(foldedDecisionsLabel(folded([sub])), '');
  assert.equal(foldedDecisionsLabel(folded([sub, planned])), '显示已决定的 1 项（ChatGPT Plus）');
  assert.equal(foldedDecisionsLabel(folded([sub, keep, planned])), '显示已决定的 2 项（ChatGPT Plus 等）');
});

check('batched term selection preserves effective dates, future fallback and same-day ID ordering', () => {
  const history = [
    { ...term, id: 'spring-b', effectiveFromLocalDate: '2026-03-01' },
    { ...term, id: 'unrelated', subscriptionId: 'beta' },
    { ...term, id: 'spring-a', effectiveFromLocalDate: '2026-03-01' },
    { ...term, id: 'winter-a' },
    { ...term, id: 'winter-b' },
    { ...term, id: 'summer', effectiveFromLocalDate: '2026-06-01' }
  ];
  for (const date of ['2025-12-01', '2026-02-15', '2026-03-01', '2026-07-01']) {
    const selected = termsAt(history, date);
    assert.equal(selected.get('alpha'), termAt('alpha', history, date));
    assert.equal(selected.get('beta'), termAt('beta', history, date));
    assert.equal(selected.has('missing'), false);
  }
});

check('reminder refresh detects persisted delivery, cancellation, order and expiry changes', () => {
  const later = { ...sub, id: 'second', remindOffsetsDays: [0] };
  const reminders = planReminders([{ ...sub, remindOffsetsDays: [0] }, later], { nowUtc: now, displayZone: 'UTC' });
  assert.ok(reminders.length >= 2);
  const matching = reminders.map((row) => ({ ...row }));
  assert(sameReminderSchedules(reminders, matching));
  assert(!sameReminderSchedules(reminders, matching.slice(1)));
  assert(!sameReminderSchedules(reminders, matching.slice().reverse()));
  for (const patch of [
    { systemId: 'new' }, { backend: 'calendar_fallback' }, { lastError: 'permission' }, { status: 'canceled' },
    { desiredRevision: 2 }, { fireAtUtc: '2027-01-01T00:00:00Z' }, { presentation: 'same_day_timed' },
    { timeRuleKey: 'other rule' }
  ]) {
    assert(!sameReminderSchedules(reminders, [{ ...matching[0], ...patch }, ...matching.slice(1)]));
  }
});

const sameDayZone = 'Asia/Kathmandu';
const sameDayDate = '2026-11-25';
const sameDaySub = {
  ...sub, cancelByLocalDate: null, nextRenewalLocalDate: sameDayDate,
  billingZone: sameDayZone, remindOffsetsDays: [0]
};
const sameDayOptions = (nowUtc) => ({ nowUtc, displayZone: sameDayZone });
const sameDayPlan = (instant) => planReminders([sameDaySub], sameDayOptions(instant));

check('a same-day reminder before nine uses the normal display-zone slot, and past dates stay excluded', () => {
  const [row] = sameDayPlan('2026-11-25T03:14:59Z'); // 08:59:59 in Kathmandu
  assert.equal(row.presentation, 'timed');
  assert.equal(row.fireAtUtc, '2026-11-25T03:15:00.000Z');
  assert.deepEqual(sameDayPlan('2026-11-25T18:15:00Z'), []);
});

check('the adaptive slot stays fixed before and after firing and across the all-day cutoff', () => {
  const first = '2026-11-25T03:19:05Z'; // 09:04:05, too late for the 09:05 boundary
  const [row] = sameDayPlan(first);
  assert.equal(row.presentation, 'same_day_timed');
  assert.equal(row.fireAtUtc, '2026-11-25T03:25:00.000Z');
  const scheduled = { ...row, status: 'scheduled', backend: 'calendar_fallback', systemId: '42' };
  for (const later of ['2026-11-25T03:21:00Z', '2026-11-25T03:35:00Z', '2026-11-25T18:13:00Z']) {
    assert.strictEqual(reconcileReminders([scheduled], sameDayPlan(later), later)[0], scheduled);
  }
  const shiftedRule = planReminders([sameDaySub], { ...sameDayOptions(first), fireMinutesOfDay: 11 * 60 });
  const [revised] = reconcileReminders([scheduled], shiftedRule, first);
  assert.equal(revised.desiredRevision, row.desiredRevision + 1);
  assert.notEqual(revised.fireAtUtc, row.fireAtUtc);
});

check('a morning CalendarKit event is retained after it fires instead of creating a second alert', () => {
  const [morning] = sameDayPlan('2026-11-25T03:00:00Z');
  const scheduled = { ...morning, status: 'scheduled', backend: 'calendar_fallback', systemId: '42' };
  const after = '2026-11-25T03:19:05Z';
  assert.strictEqual(reconcileReminders([scheduled], sameDayPlan(after), after)[0], scheduled);
  assert.equal(reconcileReminders([morning], sameDayPlan(after), after)[0].presentation, 'same_day_timed');
});

check('unchanged published quota rows can retain the widget snapshot while visible changes require a new revision', () => {
  const incoming = Array.from({ length: WIDGET_MAX_QUOTAS + 1 }, (_, index) => ({
    name: `Plan ${index}`, window: 'weekly', remainingFraction: 0.5, state: 'ok',
    resetAtUtc: '2026-12-02T00:00:00Z', runsOutAtUtc: null
  }));
  const published = incoming.slice(0, WIDGET_MAX_QUOTAS);
  assert(sameWidgetQuotas(incoming, published));
  assert(!sameWidgetQuotas(incoming, published.slice(1)));
  assert(!sameWidgetQuotas(incoming, published.slice().reverse()));
  assert(!sameWidgetQuotas(incoming, [{ ...published[0], state: 'unknown', remainingFraction: null }, ...published.slice(1)]));
});

check('Today folds planned cancellations while their reminders, calendar entries and projection remain active', () => {
  const planned = { ...sub, id: 'planned', decisionState: 'cancel_planned', cancelByLocalDate: '2026-11-29', remindOffsetsDays: [0] };
  const keep = { ...sub, id: 'keep', decisionState: 'keep' };
  const confirmed = { ...planned, id: 'confirmed', decisionState: 'cancel_confirmed' };
  const before = Date.parse('2026-11-29T08:59:59.999Z');
  const after = before + 1;
  const subscriptions = [sub, planned, keep, confirmed];
  const queue = buildDecisionQueue(subscriptions, '2026-11-29');
  assert.deepEqual(todayDecisionGroup(queue, true).map((row) => row.subscriptionId), ['alpha']);
  assert.deepEqual(todayDecisionGroup(queue, false).map((row) => row.subscriptionId).sort(), ['confirmed', 'keep', 'planned']);
  assert.equal(countPendingDecisions(queue), 2);
  const plannedTerms = [{ ...term, subscriptionId: planned.id }];
  const reminders = planReminders([planned, confirmed], { nowUtc: before, displayZone: 'UTC' });
  assert.deepEqual(reminders.filter((row) => row.targetKind === 'cancel_by')
    .map((row) => [row.subscriptionId, Date.parse(row.fireAtUtc)]), [[planned.id, after]]);
  const popups = (nowMs, today) => buildPopupQueue([planned, confirmed], [], nowMs, 'UTC', today, emptyPopupState());
  assert.deepEqual(popups(before, '2026-11-29'), []);
  assert.deepEqual(popups(after, '2026-11-29').map((row) => [row.sub.id, row.kind]), [[planned.id, 'cancel_by']]);
  assert(!popups(Date.parse('2026-11-30T00:00:00Z'), '2026-11-30').some((row) => row.kind === 'cancel_by'));
  const days = (today) => buildDecisionQueue([planned, sub], today)[0].daysUntilCancelBy;
  assert.deepEqual(['2026-11-28', '2026-11-29', '2026-11-30'].map(days), [1, 0, -1]);
  assert.deepEqual(planCalendarEvents({ subscriptions: [planned, confirmed], terms: plannedTerms,
    nowUtc: after, todayLocalDate: '2026-11-29' }).filter((row) => row.kind === 'cancel_by')
    .map((row) => [row.subscriptionId, row.alarmOffsetsDays]), [[planned.id, [0]]]);
  assert.deepEqual(projectUpcomingCharges({
    subscriptions: [planned, confirmed], terms: plannedTerms, todayLocalDate: '2026-11-29'
  }).totals, [{ currency: 'USD', amountMinor: term.amountMinor }]);
});

check('renewal rolls forward after billing-zone midnight and retains the cancel-by lead time', () => {
  const scheduled = { ...sub, cancelByLocalDate: '2026-11-27' };
  const midnight = Date.parse('2026-12-01T08:00:00Z');
  assert.equal(rollForwardSubscription(scheduled, [term], midnight - 1), scheduled);
  const next = rollForwardSubscription(scheduled, [term], midnight);
  assert.equal(next.nextRenewalLocalDate, '2026-12-30');
  assert.equal(next.cancelByLocalDate, '2026-12-27');
  assert.equal(next.updatedAtUtc, new Date(midnight).toISOString());
});

check('widget staleness flips after six hours or at display-zone midnight', () => {
  const at = Date.parse(now);
  const snapshot = buildWidgetSnapshot({ ...data, nowUtc: at });
  assert.equal(withStaleness(snapshot, at + WIDGET_MAX_AGE_MS).stale, false);
  assert.equal(withStaleness(snapshot, at + WIDGET_MAX_AGE_MS + 1).stale, true);
  const midnight = Date.parse('2026-11-25T16:00:00Z');
  const recent = buildWidgetSnapshot({ ...data, nowUtc: midnight - 60_000 });
  assert.equal(withStaleness(recent, midnight - 1).stale, false);
  assert.equal(withStaleness(recent, midnight).stale, true);
});

check('confirmed cancellations remain editable without pending decisions, widget actions or reminders', () => {
  const canceled = { ...sub, decisionState: 'cancel_confirmed' };
  const planned = { ...sub, id: 'planned', decisionState: 'cancel_planned' };
  const queue = buildDecisionQueue([canceled, planned], '2026-11-25');
  assert.equal(queue.find((row) => row.subscriptionId === canceled.id).needsAction, false);
  assert.equal(queue.find((row) => row.subscriptionId === planned.id).needsAction, true);
  assert.equal(countPendingDecisions(queue), 1);
  assert.deepEqual(planReminders([canceled], { nowUtc: now, displayZone: data.displayZone }), []);
  const snapshot = buildWidgetSnapshot({ ...data, subscriptions: [canceled], nowUtc: now });
  assert.equal(snapshot.pendingDecisionsCount, 0);
  assert.equal(snapshot.nextDecision, null);
});

check('widget config sanitizer keeps only valid explicit scopes and the first valid form ID', () => {
  const config = { formId: '123', style: 'ledger', subscriptionIds: ['alpha', 'beta', 'beta', '', 42] };
  const explicitAll = { formId: 'all', style: 'quota', subscriptionIds: null };
  for (const invalid of [undefined, null, 123, '[]', {}, config]) assert.deepEqual(sanitizeWidgetConfigs(invalid), []);
  assert.deepEqual(sanitizeWidgetConfigs([
    null, 23, { ...config, style: 'invalid' }, { ...config, formId: 123 }, { ...config, formId: '' },
    { ...config, formId: 'empty', subscriptionIds: [] }, { ...config, formId: 'invalid-pick', subscriptionIds: [null, ''] },
    { ...config, formId: 'non-array', subscriptionIds: 'alpha' }, { formId: 'omitted', style: 'summary' },
    config, { ...config, style: 'summary', subscriptionIds: null }, explicitAll
  ]), [{ ...config, subscriptionIds: ['alpha', 'beta'] }, explicitAll]);
});

check('widget snapshots separate scoped charges and mock quota from all-plan Relay data', () => {
  const at = Date.parse(now);
  const book = webBackup({ ...data, subscriptions: [
    { ...sub, name: 'Claude Max' }, { ...sub, id: 'beta', name: 'ChatGPT Plus', nextRenewalLocalDate: '2026-11-29' }
  ], terms: [term, { ...term, id: 'beta-term', subscriptionId: 'beta', amountMinor: 3000 }] }, now);
  const scoped = buildLedgerSnapshot(book, 'normal', at, 7, null, ['alpha']);
  const all = buildLedgerSnapshot(book, 'normal', at, 7, null, null);
  assert.equal(scoped.snapshotRev, 8);
  assert.equal(scoped.nextDueName, 'Claude Max');
  assert.deepEqual(scoped.upcoming30dTotals, [{ currency: 'USD', amountMinor: 2000 }]);
  assert.deepEqual(scoped.upcomingCharges.map((charge) => charge.name), ['Claude Max']);
  assert.deepEqual(scoped.quotas.map((quota) => quota.name), ['Claude Max']);
  assert.equal(all.nextDueName, 'ChatGPT Plus');
  assert.deepEqual(all.upcoming30dTotals, [{ currency: 'USD', amountMinor: 5000 }]);
  assert.deepEqual(all.quotas.map((quota) => quota.name).sort(), ['ChatGPT Plus', 'Claude Max']);
  const relay = [{ ...all.quotas[0], name: 'Relay pool' }];
  assert.deepEqual(buildLedgerSnapshot(book, 'normal', at, 7, relay, null).quotas, relay);
  assert.deepEqual(buildLedgerSnapshot(book, 'normal', at, 7, relay, ['alpha']).quotas, []);
  assert.deepEqual(buildLedgerSnapshot(book, 'normal', at, 7, [], null).quotas, []);
  const missing = buildLedgerSnapshot(book, 'normal', at, 7, null, ['missing']);
  assert.deepEqual(missing.upcomingCharges, []);
  assert.deepEqual(missing.quotas, []);
});

check('first widget frame never reads the shared cache for a scoped card or an unreadable config', () => {
  const at = Date.parse(now);
  const book = webBackup(data, now);
  const scoped = buildLedgerSnapshot(book, 'normal', at, 7, null, ['alpha']);
  const shared = buildLedgerSnapshot(book, 'normal', at, 7, null, null);
  const neverRead = () => assert.fail('read shared cache without a verified all-subscriptions config');
  assert.equal(firstWidgetSnapshot(['alpha'], 8, null, neverRead, at), null);
  assert.equal(firstWidgetSnapshot(['alpha'], 8, scoped, neverRead, at), scoped);
  assert.equal(scoped.stale, false);
  assert.equal(firstWidgetSnapshot(['alpha'], 9, scoped, neverRead, at).stale, true);
  assert.equal(firstWidgetSnapshot(['alpha'], undefined, { ...scoped, stale: false }, neverRead, at).stale, true);
  assert.equal(firstWidgetSnapshot(null, undefined, null, neverRead, at), null);
  assert.equal(firstWidgetSnapshot(null, 8, null, () => shared, at), shared);
  assert.equal(firstWidgetSnapshot(null, 9, null, () => shared, at), null);
});

const formAbilitySource = readFileSync(resolve(app, 'entry/src/main/ets/entryformability/EntryFormAbility.ets'), 'utf8');
check('desktop refresh is reachable only from the two existing Usage controls', () => {
  assert.doesNotMatch(formAbilitySource, /\brelayTriggerRefresh\b/);
  assert.match(formAbilitySource, /if \(relay && relay\.state === 'paired' && \(force \|\| style === 'quota'\)\)/);
  const indexSource = readFileSync(resolve(app, 'entry/src/main/ets/pages/Index.ets'), 'utf8');
  assert.match(indexSource, /this\.status\(relayRefreshStatusMessage\(refresh\), refresh\.status === 'failed' \|\| refresh\.status === 'trigger_error'\)/);
  const root = resolve(app, 'entry/src/main/ets');
  const sites = [];
  const callers = [];
  const usageControls = [];
  assert.doesNotMatch(indexSource, /\bRefresh\s*\(|\b(?:pullRefresh|todayPullRefreshing|usagePullRefreshing|onRefreshing)\b/);
  const usageSource = readFileSync(resolve(root, 'pages/Usage.ets'), 'utf8');
  for (const control of ['refreshQuotas', 'syncRelay']) {
    assert.ok(usageSource.includes('.onClick(() => this.' + control + '())'));
  }
  for (const file of readdirSync(root, { recursive: true }).filter((name) => name.endsWith('.ets'))) {
    const source = etsSource(resolve(root, file));
    walk(source, (node) => {
      if (!ts.isCallExpression(node)) return;
      const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText(source);
      let enclosing = node.parent;
      while (enclosing && !ts.isMethodDeclaration(enclosing)) enclosing = enclosing.parent;
      const method = propertyName(enclosing?.name);
      if (name === 'relayTriggerRefresh') {
        let guard = node.parent;
        while (guard && !(ts.isIfStatement(guard) && guard.expression.getText(source) === 'triggerDesktop')) guard = guard.parent;
        assert.ok(guard, 'Relay POST must be gated by triggerDesktop');
        sites.push([file.replaceAll('\\', '/'), method]);
      }
      if (name === 'syncRelayNow' && node.arguments.length > 2) {
        assert.equal(node.arguments[2].getText(source), 'triggerDesktop');
        callers.push([file.replaceAll('\\', '/'), method]);
      }
      if (name === 'syncRelay' && node.arguments.length > 1) {
        assert.equal(node.arguments[1].kind, ts.SyntaxKind.TrueKeyword);
        assert.equal(file.replaceAll('\\', '/'), 'pages/Index.ets');
        assert.equal(method, 'mainTabs');
        let prop = node.parent;
        while (prop && !ts.isPropertyAssignment(prop)) prop = prop.parent;
        assert.ok(prop, 'Desktop refresh must belong to a Usage callback');
        usageControls.push(propertyName(prop.name));
      }
      if (name === 'runRelaySync') {
        assert.equal(method, 'syncRelay');
        assert.equal(node.arguments[2]?.getText(source), 'triggerDesktop');
      }
    });
  }
  assert.deepEqual(sites, [['data/LedgerController.ets', 'performRelaySync']]);
  assert.deepEqual(callers, [['pages/Index.ets', 'runRelaySync']]);
  assert.deepEqual(usageControls.sort(), ['refreshQuotas', 'syncRelay']);
});
check('failed scoped refresh preserves a valid first frame and schedules a five-minute retry', () => {
  const scopedRefresh = formAbilitySource.slice(formAbilitySource.indexOf('private async preserveScopedFrame('));
  const [scopedBranch, sharedBranch] = scopedRefresh.split('} else if (!hasFirstFrame && frame.revision !== undefined)');
  assert(sharedBranch);
  assert.match(scopedBranch, /if \(snapshot !== null \|\| !hasFirstFrame\) \{\s*if \(snapshot\) snapshot\.stale = true;[\s\S]*?updateForm\(id, widgetBinding\(snapshot,[\s\S]*?config\.style, dimension, snapshot \? '快照已过期' : '等待刷新'\)\)/);
  assert(!scopedBranch.includes('readWidgetCacheSync'));
  assert.match(sharedBranch, /\n    \}\s*if \(!this\.removing\.has\(id\)\) await formProvider\.setFormNextRefreshTime\(id, 5\)/);
});

const { LedgerStore, freshLedger } = await import(pathToFileURL(resolve(app, 'entry/src/main/ets/data/Store.ets')).href);

await checkAsync('widget pushes recover saved cards independently when FormMgr enumeration rejects', async () => {
  const { formProvider } = await import(formKitMock);
  const { pushWidgets } = await import(pathToFileURL(resolve(app, 'entry/src/main/ets/platform/WidgetData.ets')).href);
  const shared = buildWidgetSnapshot({ ...data, nowUtc: now, previousRev: 100 });
  const scoped = { ...shared, snapshotRev: 102 };
  const config = { formId: 'placed', style: 'quota', subscriptionIds: ['alpha'] };
  const missing = { formId: 'missing', style: 'summary', subscriptionIds: null };
  const lookups = [];
  const updates = [];
  const refreshes = [];
  const cached = [];
  const buildScoped = (ids) => {
    assert.deepEqual(ids, ['alpha']);
    return scoped;
  };
  const cache = async (saved, snapshot) => { cached.push([saved, snapshot]); };
  formProvider.getPublishedRunningFormInfos = async () => {
    throw Object.assign(new Error('Failed to obtain the configuration information.'), { code: 16500100 });
  };
  formProvider.getPublishedRunningFormInfoById = async (formId) => {
    lookups.push(formId);
    if (formId === 'missing') throw Object.assign(new Error('Unknown form ID'), { code: 16501001 });
    return { formId, formName: 'widget_calendar', dimension: 3 };
  };
  formProvider.updateForm = async (formId, binding) => { updates.push([formId, binding]); };
  formProvider.setFormNextRefreshTime = async (formId) => { refreshes.push(formId); };
  assert.deepEqual(await pushWidgets(shared, 'light', [], buildScoped, cache), { total: 0, updated: 0, failed: 0 });
  assert.deepEqual(lookups, []);
  assert.deepEqual(await pushWidgets(shared, 'dark', [missing, config], buildScoped, cache),
    { total: 2, updated: 1, failed: 1 });
  assert.deepEqual(lookups, ['missing', 'placed']);
  assert.deepEqual(cached, [[config, scoped]]);
  assert.deepEqual(refreshes, ['placed']);
  assert.equal(updates.length, 1);
  const [[formId, binding]] = updates;
  assert.equal(formId, 'placed');
  assert.equal(binding.dimension, 3);
  assert.equal(binding.widgetStyle, 'quota');
  assert.equal(binding.widgetTheme, 'dark');
  assert.equal(JSON.parse(binding.widgetJson).snapshotRev, 102);

  formProvider.getPublishedRunningFormInfos = async () => [];
  assert.deepEqual(await pushWidgets(shared, 'light', [config], buildScoped, cache), { total: 0, updated: 0, failed: 0 });
  assert.deepEqual(lookups, ['missing', 'placed']);
});

await checkAsync('overlapping widget list and push share enumeration and preserve per-form payloads', async () => {
  const { formProvider } = await import(formKitMock);
  const { listPlacedWidgets, pushWidgets } =
    await import(pathToFileURL(resolve(app, 'entry/src/main/ets/platform/WidgetData.ets')).href);
  const forms = [
    { formId: 'first', formName: 'widget_ledger', dimension: 2 },
    { formId: 'second', formName: 'widget_countdown', dimension: 1 }
  ];
  let reads = 0;
  formProvider.getPublishedRunningFormInfos = async () => { reads++; return forms; };
  const bindings = [];
  formProvider.updateForm = async (_id, binding) => { bindings.push(binding); };
  formProvider.setFormNextRefreshTime = async () => {};
  const snapshot = buildWidgetSnapshot({ ...data, nowUtc: now });
  const [placed, result] = await Promise.all([
    listPlacedWidgets(),
    pushWidgets(snapshot, 'light', [], () => { throw new Error('Unexpected scoped snapshot'); }, async () => {})
  ]);
  assert.equal(reads, 1);
  assert.deepEqual(placed.map((form) => form.formId), ['first', 'second']);
  assert.deepEqual(result, { total: 2, updated: 2, failed: 0 });
  assert.deepEqual(bindings.map((binding) => [binding.widgetStyle, binding.dimension]), [['ledger', 2], ['countdown', 1]]);
  assert.equal(bindings[0].widgetJson, bindings[1].widgetJson);
  assert.equal(bindings[0].staleAt, bindings[1].staleAt);
  await listPlacedWidgets();
  assert.equal(reads, 2, 'Completed reads must not cache a potentially outdated form list');
});

function sqliteRdb(sqlite) {
  const execute = async (sql, args = []) => sqlite.prepare(sql).run(...args);
  const querySql = async (sql, args = []) => {
    const rows = sqlite.prepare(sql).all(...args);
    return { goToFirstRow: () => rows.length > 0, rowCount: rows.length,
      getString: (column) => Object.values(rows[0])[column], close() {} };
  };
  return {
    executeSql: execute, querySql, async close() {},
    async createTransaction({ transactionType }) {
      sqlite.exec('BEGIN ' + transactionType);
      return { execute, querySql, commit: async () => sqlite.exec('COMMIT'), rollback: async () => sqlite.exec('ROLLBACK') };
    }
  };
}

const nativeModule = (name) => import(pathToFileURL(resolve(app, 'entry/src/main/ets', name + '.ets')).href);
const { syncNative, requestCalendarAccess } = await nativeModule('platform/NativeReminders');
const { LedgerController, RELAY_SYNC_SKIP } = await nativeModule('data/LedgerController');
const { state: nativeState } = await import(nativeReminderMock);

function mockCalendar() {
  const events = new Map();
  const writes = [];
  let nextId = 1;
  let reads = 0;
  const calendar = {
    getConfig: () => ({ enableReminder: true }),
    getEvents: async () => { reads++; return Array.from(events.values()); },
    addEvent: async (event) => {
      const id = nextId++;
      events.set(id, { ...event, id });
      writes.push('add');
      return id;
    },
    updateEvent: async (event) => { events.set(event.id, { ...event }); writes.push('update'); },
    deleteEvents: async (ids) => { ids.forEach((id) => events.delete(id)); writes.push('delete'); }
  };
  return { events, writes, calendar, reads: () => reads };
}

await checkAsync('CalendarKit writes all-day bounds without an alarm and updates timed events in place', async () => {
  const fixture = mockCalendar();
  const realNow = Date.now;
  nativeState.manager = { getCalendar: async () => fixture.calendar };
  try {
    Date.now = () => Date.parse('2026-11-25T03:19:05Z');
    const [timed] = sameDayPlan(Date.now());
    const sync = (rows) => syncNative({}, rows, [sameDaySub], true, false, sameDayZone, Date.now());
    const first = await sync([timed]);
    const [event] = fixture.events.values();
    assert.equal(first.status.calendarScheduled, 1);
    assert.equal(event.type, 0);
    assert.equal(event.startTime, Date.parse(timed.fireAtUtc));
    assert.equal(event.endTime - event.startTime, 30 * 60_000);
    assert.equal(event.isAllDay, false);
    assert.deepEqual(event.reminderTime, [0]);
    Date.now = () => Date.parse('2026-11-25T03:26:00Z');
    const repeated = await sync(reconcileReminders(first.records, sameDayPlan(Date.now()), Date.now()));
    assert.equal(repeated.records[0].systemId, first.records[0].systemId);
    assert.deepEqual(fixture.writes, ['add']);
    fixture.events.clear(); // An elapsed timed event that disappeared is never recreated.
    assert.equal((await sync(repeated.records)).status.calendarScheduled, 0);
    assert.deepEqual(fixture.writes, ['add']);

    Date.now = () => Date.parse('2026-11-25T18:13:00Z'); // 23:58
    const [allDay] = sameDayPlan(Date.now());
    assert.equal(allDay.presentation, 'same_day_all_day');
    assert(isUpcomingReminder(allDay, Date.now(), sameDayDate));
    assert(!isUpcomingReminder(allDay, Date.now() + 120_000, '2026-11-26'));
    fixture.events.set(event.id, event);
    const result = await sync([allDay]);
    assert.equal(result.records[0].systemId, first.records[0].systemId);
    assert.equal(result.status.calendarAllDay, 1);
    assert.equal(result.status.calendarScheduled, 0);
    const updated = fixture.events.get(event.id);
    assert.equal(updated.startTime, Date.parse('2026-11-24T18:15:00Z'));
    assert.equal(updated.endTime, Date.parse('2026-11-25T18:15:00Z'));
    assert.equal(updated.isAllDay, true);
    assert.deepEqual(updated.reminderTime, []);
    await sync(result.records);
    assert.deepEqual(fixture.writes, ['add', 'update']);
  } finally {
    Date.now = realNow;
    delete nativeState.manager;
  }
});

await checkAsync('a failed CalendarKit stale delete blocks replacement for that identifier until the next sync', async () => {
  const fixture = mockCalendar();
  const nowMs = Date.parse('2026-11-25T18:13:00Z');
  const [allDay] = sameDayPlan(nowMs);
  const original = {
    id: 41, identifier: 'subpulse:' + allDay.id, type: 0, title: 'Old timed event',
    startTime: nowMs - 1_800_000, endTime: nowMs, isAllDay: false, reminderTime: [0]
  };
  fixture.events.set(original.id, original);
  fixture.events.set(42, { ...original, id: 42 });
  const otherSub = { ...sameDaySub, id: 'other-calendar-sub' };
  const [otherRow] = planReminders([otherSub], sameDayOptions(nowMs));
  const deleteEvents = fixture.calendar.deleteEvents;
  nativeState.manager = { getCalendar: async () => fixture.calendar };
  try {
    fixture.calendar.deleteEvents = async (ids) => {
      assert.deepEqual(ids, [42]);
      throw Object.assign(new Error('delete failed'), { code: 23900004 });
    };
    const sync = (records, pending) =>
      syncNative({}, records, [sameDaySub, otherSub], true, pending, sameDayZone, nowMs);
    const failed = await sync([allDay, otherRow], false);
    assert.equal(failed.status.cleanupPending, true);
    assert.equal(failed.status.failedCount, 2); // One failed deletion and one blocked row.
    assert.equal(failed.status.calendarAllDay, 1, 'Only the unrelated row synced');
    assert.equal(failed.records[0].status, 'failed');
    assert.equal(failed.records[0].backend, 'calendar_fallback');
    assert.equal(failed.records[0].systemId, '41');
    assert.deepEqual(fixture.writes, ['add']);
    assert.deepEqual([...fixture.events.values()].filter((event) => event.identifier === original.identifier),
      [original, { ...original, id: 42 }]);

    fixture.calendar.deleteEvents = deleteEvents;
    const retried = await sync(failed.records, failed.status.cleanupPending);
    assert.equal(retried.status.cleanupPending, false);
    assert.equal(retried.status.failedCount, 0);
    assert.equal(retried.status.calendarAllDay, 2);
    assert.equal(retried.records[0].systemId, '41');
    assert.equal(fixture.events.get(41).isAllDay, true);
    assert.equal(fixture.events.has(42), false);
    assert.deepEqual(fixture.writes, ['add', 'delete', 'update']);
  } finally {
    delete nativeState.manager;
  }
});

await checkAsync('calendar permission recovery asks only for missing permissions and handles settings errors once', async () => {
  const calls = [];
  const read = 'ohos.permission.READ_CALENDAR';
  const write = 'ohos.permission.WRITE_CALENDAR';
  const context = { abilityInfo: { bundleName: 'test' }, async startAbility(want) { calls.push(want.action); } };
  nativeState.permitted = (permission) => permission === read;
  nativeState.request = async (permissions) => { calls.push(['request', permissions]); return { authResults: [-1] }; };
  try {
    nativeState.settings = async (permissions) => {
      calls.push(['settings', permissions]);
      nativeState.permitted = () => true;
      return [0];
    };
    assert.equal(await requestCalendarAccess(context), true);
    assert.deepEqual(calls.splice(0), [['request', [write]], ['settings', [write]]]);
    nativeState.permitted = (permission) => permission === read;
    for (const code of [12100009, 12100010, 12100011, 12100012]) {
      nativeState.settings = async () => { throw Object.assign(new Error('settings unavailable'), { code }); };
      assert.equal(await requestCalendarAccess(context), false);
      assert.deepEqual(calls.splice(0), [
        ['request', [write]], ...([12100009, 12100012].includes(code) ? ['ohos.settings.application.details'] : [])
      ]);
    }
  } finally {
    delete nativeState.permitted;
    delete nativeState.request;
    delete nativeState.settings;
  }
});

await checkAsync('legacy agent cleanup reports owned alarms separately while CalendarKit access is denied', async () => {
  const row = { ...sameDayPlan('2026-11-25T03:00:00Z')[0], backend: 'native_reminder', status: 'scheduled', systemId: '42' };
  const attempts = [];
  nativeState.access = false;
  nativeState.agents = [
    { reminderId: 42, reminderReq: { wantAgent: { uri: 'subpulse://reminder/test/1' } } },
    { reminderId: 43, reminderReq: { wantAgent: { uri: 'another-app://reminder' } } }
  ];
  try {
    nativeState.cancelAgent = (id) => {
      attempts.push(id);
      throw Object.assign(new Error('agent cancellation failed'), { code: 201 });
    };
    const sync = (records, enabled) => syncNative({}, records, [sameDaySub], enabled, false,
      sameDayZone, Date.parse('2026-11-25T03:00:00Z'));
    const denied = await sync([row], true);
    assert.equal(denied.status.permission, 'denied');
    assert.equal(denied.status.calendarScheduled, 0);
    assert.equal(denied.status.agentScheduled, 1);
    assert.equal(denied.status.failedCount, 1);
    assert.equal(denied.status.cleanupPending, true);
    assert.equal(denied.records[0].systemId, '42');
    nativeState.cancelAgent = (id) => attempts.push(id);
    const disabled = await sync(denied.records, false);
    assert.equal(disabled.status.agentScheduled, 0);
    assert.equal(disabled.status.deletedCount, 1);
    assert.equal(disabled.status.cleanupPending, false);
    assert.equal(disabled.records[0].systemId, null);
    assert.deepEqual(attempts, [42, 42]);
  } finally {
    nativeState.access = true;
    delete nativeState.agents;
    delete nativeState.cancelAgent;
  }
});

await checkAsync('SQLite migrates legacy reminder JSON and round-trips adaptive and all-day policy', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec('CREATE TABLE ledger (id INTEGER PRIMARY KEY, body TEXT NOT NULL, widget_snapshot TEXT NOT NULL)');
    const ledger = freshLedger();
    const [morning] = sameDayPlan('2026-11-25T03:00:00Z');
    const { presentation, timeRuleKey, ...legacy } = morning;
    ledger.reminders = [{ ...legacy, backend: 'calendar_fallback', status: 'scheduled', systemId: '71' }];
    sqlite.prepare('INSERT INTO ledger VALUES (1, ?, ?)').run(JSON.stringify(ledger), '{}');
    const store = new LedgerStore({ openDatabase: () => sqliteRdb(sqlite) });
    const loaded = await store.load();
    assert.equal(loaded.reminders[0].presentation, 'timed');
    assert.equal(loaded.reminders[0].systemId, '71');
    assert.equal(loaded.reminderCleanupPending, true);
    const [migrated] = reconcileReminders(loaded.reminders, [morning], '2026-11-25T03:00:00Z');
    assert.equal(migrated.timeRuleKey, timeRuleKey);
    const timed = sameDayPlan('2026-11-25T03:16:00Z');
    const [allDay] = sameDayPlan('2026-11-25T18:13:00Z');
    loaded.reminders = [...timed, { ...allDay, id: 'separate-rule' }];
    await store.save(loaded, null, []);
    const reloaded = await store.load();
    assert.deepEqual(reloaded.reminders, loaded.reminders);
    assert.equal(reloaded.reminderCleanupPending, true);
    assert.strictEqual(reconcileReminders([reloaded.reminders[0]], sameDayPlan('2026-11-25T17:00:00Z'),
      '2026-11-25T17:00:00Z')[0], reloaded.reminders[0]);
  } finally {
    sqlite.close();
  }
});

await checkAsync('controller rechecks unchanged enabled and cleanup-pending ledgers without redundant writes or notifications', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const fixture = mockCalendar();
  const updates = [];
  const realNow = Date.now;
  let agentReads = 0;
  nativeState.manager = { getCalendar: async () => fixture.calendar };
  nativeState.access = false;
  Object.defineProperty(nativeState, 'agents', { configurable: true, get: () => { agentReads++; return []; } });
  try {
    Date.now = () => Date.parse('2026-11-25T03:19:05Z');
    const context = { openDatabase: () => sqliteRdb(sqlite), config: { colorMode: 1 } };
    const store = new LedgerStore(context);
    const ledger = freshLedger();
    ledger.book.displayZone = sameDayZone;
    ledger.book.subscriptions = [sameDaySub];
    ledger.book.terms = [term];
    ledger.nativeReminders = true;
    await store.save(ledger, buildLedgerSnapshot(ledger.book, 'normal', Date.now(), 0, null, null), []);
    const controller = new LedgerController(context, (_ledger, _snapshot, status) => updates.push(status));
    const refresh = () => controller.refresh(RELAY_SYNC_SKIP);
    const countChanges = () => sqlite.prepare('SELECT total_changes() AS count').get().count;
    await refresh();
    assert.equal(controller.getReminderSyncStatus().permission, 'denied');
    assert.equal(controller.getReminderSyncStatus().agentScheduled, 0);

    nativeState.access = true;
    await refresh();
    assert.equal(controller.getReminderSyncStatus().calendarScheduled, 1);
    assert.equal(fixture.reads(), 1);
    let stable = [countChanges(), updates.length];
    await refresh();
    assert.equal(fixture.reads(), 2);
    assert.deepEqual([countChanges(), updates.length], stable);

    nativeState.access = false;
    await controller.mutate((draft) => { draft.nativeReminders = false; });
    assert.equal(controller.getReminderSyncStatus().cleanupPending, true);
    assert.equal(controller.getReminderSyncStatus().permission, 'denied');
    assert.equal((await store.load()).reminderCleanupPending, true);
    stable = [countChanges(), updates.length];
    const agentReadsBefore = agentReads;
    await refresh();
    assert.equal(agentReads, agentReadsBefore + 1);
    assert.deepEqual([countChanges(), updates.length], stable);

    nativeState.access = true;
    const resumed = new LedgerController(context, () => {});
    const deleteEvents = fixture.calendar.deleteEvents;
    fixture.calendar.deleteEvents = async () => { throw Object.assign(new Error('delete error'), { code: 23900004 }); };
    await resumed.refresh(RELAY_SYNC_SKIP);
    assert.equal(resumed.getReminderSyncStatus().cleanupPending, true);
    assert.equal(resumed.getReminderSyncStatus().permission, 'off');
    assert.equal(resumed.getReminderSyncStatus().deletedCount, 0);
    assert.equal(resumed.getReminderSyncStatus().failedCount, 1);
    fixture.calendar.deleteEvents = deleteEvents;
    await resumed.refresh(RELAY_SYNC_SKIP);
    assert.equal(resumed.getReminderSyncStatus().cleanupPending, false);
    assert.equal(resumed.getReminderSyncStatus().deletedCount, 1);
    assert.equal((await store.load()).reminderCleanupPending, false);
    assert.equal(fixture.events.size, 0);
  } finally {
    Date.now = realNow;
    nativeState.access = true;
    delete nativeState.agents;
    delete nativeState.manager;
    sqlite.close();
  }
});

await checkAsync('reminder-only writes update the ledger without replacing the widget snapshot or its mirror', async () => {
  const { preferences } = await import(arkDataMock);
  const sqlite = new DatabaseSync(':memory:');
  const mirror = [];
  const previousGet = preferences.getPreferences;
  try {
    preferences.getPreferences = async () => ({
      async put(_key, value) { mirror.push(value); },
      async flush() { mirror.push('flushed'); }
    });
    const store = new LedgerStore({ openDatabase: () => sqliteRdb(sqlite) });
    const ledger = freshLedger();
    const snapshot = buildLedgerSnapshot(ledger.book, 'normal', Date.parse(now), 0, null, null);
    ledger.widgetRevision = snapshot.snapshotRev;
    await store.save(ledger, snapshot, []);
    const readWidget = () => sqlite.prepare('SELECT widget_snapshot FROM ledger WHERE id=1').get().widget_snapshot;
    const published = readWidget();
    assert.deepEqual(mirror, [published, 'flushed']);
    const reminders = planReminders([sub], { nowUtc: now, displayZone: 'UTC' });
    assert(reminders.length > 0);
    ledger.reminders = reminders.map((row) => ({ ...row, systemId: 'registered', status: 'scheduled' }));
    await store.save(ledger, null, []);
    assert.deepEqual((await store.load()).reminders, ledger.reminders);
    assert.equal(readWidget(), published);
    assert.deepEqual(mirror, [published, 'flushed']);
  } finally {
    preferences.getPreferences = previousGet;
    sqlite.close();
  }
});

await checkAsync('removed forms reject first saves and stale edits, and a re-added ID may be configured again', async () => {
  assert.match(formAbilitySource, /onAddForm\(want:[\s\S]*?this\.enqueue\(id, dimension, formName, true,/);
  assert.match(formAbilitySource, /private enqueue\([\s\S]*?if \(!adding && this\.removing\.has\(id\)\) return;[\s\S]*?if \(adding\) await store\.activateWidgetForm\(id\)/);
  assert.match(formAbilitySource, /onRemoveForm\(formId:[\s\S]*?await store\.removeWidgetConfig\(formId\)/);
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec('CREATE TABLE ledger (id INTEGER PRIMARY KEY, body TEXT NOT NULL, widget_snapshot TEXT NOT NULL)');
    sqlite.prepare('INSERT INTO ledger VALUES (1, ?, ?)').run(JSON.stringify(freshLedger()), '{}');
    const context = { openDatabase: () => sqliteRdb(sqlite) };
    const main = new LedgerStore(context);
    const forms = new LedgerStore(context);
    const draft = await main.load();
    const previous = draft.widgetConfigs;
    const removed = { formId: 'removed-form', style: 'quota', subscriptionIds: ['alpha'] };
    const active = { formId: 'active-form', style: 'summary', subscriptionIds: null };
    const snapshot = buildLedgerSnapshot(draft.book, 'normal', Date.parse(now), 0, null, null);
    draft.widgetConfigs = [removed, active];
    await forms.removeWidgetConfig(removed.formId);
    await main.save(draft, snapshot, previous);
    assert.deepEqual(draft.widgetConfigs, [active]);
    assert.deepEqual((await main.load()).widgetConfigs, [active]);
    const raw = sqlite.prepare('SELECT body FROM ledger WHERE id=1').get().body;
    assert(!raw.includes(removed.formId));
    assert(!serializeBackup(draft.book).includes(removed.formId));
    assert.equal(sqlite.prepare('SELECT form_id FROM widget_removed_forms').get().form_id, removed.formId);

    await forms.activateWidgetForm(removed.formId);
    draft.widgetConfigs = [removed, active];
    await main.save(draft, snapshot, [active]);
    const staleDraft = await main.load();
    assert.deepEqual(staleDraft.widgetConfigs, [removed, active]);
    await main.writeScopedWidgetCache(removed, snapshot, draft.theme);
    assert.equal(sqlite.prepare('SELECT form_id FROM widget_form_cache').get().form_id, removed.formId);
    await forms.removeWidgetConfig(removed.formId);
    assert.equal(sqlite.prepare('SELECT form_id FROM widget_form_cache').get(), undefined);
    await main.save(staleDraft, snapshot, [removed, active]);
    assert.deepEqual((await main.load()).widgetConfigs, [active]);
  } finally {
    sqlite.close();
  }
});

await checkAsync('RDB initialization closes a failed handle and can retry every schema step', async () => {
  for (const table of ['ledger', 'widget_form_cache', 'widget_removed_forms', 'relay_state']) {
    const sqlite = new DatabaseSync(':memory:');
    try {
      let attempts = 0;
      let failedClosed = 0;
      const store = new LedgerStore({ openDatabase() {
        const db = sqliteRdb(sqlite);
        if (++attempts > 1) return db;
        return { ...db, async executeSql(sql) {
          if (sql.includes(`EXISTS ${table} (`)) throw new Error('schema failure');
          await db.executeSql(sql);
        }, async close() { failedClosed++; throw new Error('close failure'); } };
      } });
      await assert.rejects(store.load(), table === 'relay_state' ? /Relay 存储初始化失败/ : /schema failure/);
      assert.equal(failedClosed, 1);
      assert.equal((await store.load()).version, 1);
      assert.equal(attempts, 2);
    } finally {
      sqlite.close();
    }
  }
});

check('All 20 native brand marks and aliases match upstream, including boundaries and name precedence', () => {
  assert.equal(webBrands.length, 20);
  const upstreamKeys = new Set(webBrands.map(({ key }) => key));
  assert.deepEqual(BRANDS.filter(({ key }) => upstreamKeys.has(key)), webBrands);
  for (const key of upstreamKeys) assert.deepEqual(BRAND_GLYPHS[key], webGlyphs[key], key);
  const names = [
    ...webBrands.flatMap((brand) => brand.aliases.map((alias) => `套餐 (${alias.toUpperCase()}) Pro`)),
    'Claude via OpenRouter', 'GitHub Copilot + Claude', '先试豆包，再用 DeepSeek', 'OpenRouter / Claude',
    'chatgptx GPT-4o', 'CX.AI', 'x.ai', 'acme-gpt', 'megagpt', 'ALGLaM', 'GLM-4', 'Pro知晓智谱清言',
    'ACME 订阅', '', 'cloudflare2 then cloudflare'
  ];
  for (const name of names) assert.deepEqual(brandOf(name), webBrandOf(name), name);
});

// Paths are checked as ArkUI receives them, including compact SVG syntax in upstream marks.
function assertGlyphPath(path, label, newMark) {
  assert.match(path, /^[Mm]/, label);
  const argumentCounts = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
  const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i;
  let command = '';
  let remaining = path;
  while (remaining.length > 0) {
    const nextCommand = /^[a-z]/i.exec(remaining);
    if (nextCommand) {
      command = nextCommand[0];
      remaining = remaining.slice(1).trimStart();
    }
    const op = command.toUpperCase();
    const count = argumentCounts[op];
    assert.notEqual(count, undefined, label + ': unknown path command ' + command);
    if (newMark) assert.match(command, /^[MLHVCZ]$/, label + ': unsupported command in new glyph');
    for (let i = 0; i < count; i++) {
      const value = (op === 'A' && (i === 3 || i === 4) ? /^[01]/ : number).exec(remaining)?.[0];
      assert(value !== undefined && Number.isFinite(Number(value)), label + ': invalid path coordinate');
      if (newMark && i >= count - 2) {
        assert(Number(value) >= 0 && Number(value) <= 24, label + ': path endpoint outside viewBox');
      }
      remaining = remaining.slice(value.length).replace(/^[,\s]+/, '');
    }
    if (op === 'Z') command = '';
    if (op === 'M') command = command === 'M' ? 'L' : 'l';
  }
}

check('19 added brand marks match their aliases and prioritize services over Google', () => {
  const upstreamKeys = new Set(webBrands.map(({ key }) => key));
  const added = BRANDS.filter(({ key }) => !upstreamKeys.has(key));
  assert.equal(added.length, 19);
  for (const { key, aliases } of added) {
    for (const alias of aliases) {
      const input = alias === '大会员' ? '  大会员  ' : `套餐 (${alias.toUpperCase()}) Pro`;
      assert.equal(brandOf(input)?.key, key, alias);
    }
  }
  for (const [name, key] of [
    ['YouTube Premium Individual', 'youtube'], ['Google YouTube Premium Individual', 'youtube'],
    ['谷歌油管会员', 'youtube'], ['Google Gemini AI Pro', 'gemini'], ['Google', 'gemini'],
    ['哔哩哔哩大会员', 'bilibili'], ['B站大会员', 'bilibili'], ['QQ 音乐大会员', 'qqmusic'],
    ['芒果大会员', null], ['AB站', null], ['Poetry Plus', null], ['Spotifyish', null]
  ]) {
    assert.equal(brandOf(name)?.key ?? null, key, name);
  }
});

check('Layout defaults, partial migration, mixed summary and backup round-trip', () => {
  const bars = { today: 'bars', subs: 'bars', usage: 'bars', widgets: 'bars' };
  const cards = { today: 'cards', subs: 'cards', usage: 'cards', widgets: 'cards' };
  const mixed = { today: 'bars', subs: 'cards', usage: 'bars', widgets: 'cards' };
  const usageCards = { ...bars, usage: 'cards' };
  assert.deepEqual(sanitizeLayouts(), bars);
  assert.deepEqual(freshLedger().layouts, bars);
  assert.deepEqual(sanitizeLayouts(undefined, 'cards'), usageCards);
  assert.deepEqual(sanitizeLayouts({ today: 'cards', usage: 'grid' }, 'cards'), { ...bars, today: 'cards' });
  assert.deepEqual(sanitizeLayouts(mixed, 'cards'), mixed);
  assert.deepEqual([layoutsSummary(bars), layoutsSummary(cards), layoutsSummary(mixed)], ['bars', 'cards', 'mixed']);

  const book = webBackup(data, now);
  assert.deepEqual(sanitizeLayouts(parseBackup(JSON.stringify(book)).layouts), bars);
  assert.deepEqual(parseBackup(JSON.stringify({ ...book, quotaLayout: 'cards' })).layouts, usageCards);
  const encoded = serializeBackup(book, { ...mixed, injected: 'unexpected' });
  assert.deepEqual(JSON.parse(encoded).layouts, mixed);
  assert.deepEqual(parseBackup(encoded).layouts, mixed);
  assert.deepEqual(parseWeb(encoded).bundle.subscriptions, book.subscriptions);
  const at = Date.parse(now);
  assert.equal(buildLedgerSnapshot(book, 'normal', at, 7, null, null).quotaLayout, 'bars');
  assert.equal(buildLedgerSnapshot(book, 'normal', at, 7, null, ['alpha'], mixed.widgets).quotaLayout, 'cards');
});

await checkAsync('SQLite ledger loads legacy layouts and persists the four independent choices', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec('CREATE TABLE ledger (id INTEGER PRIMARY KEY, body TEXT NOT NULL, widget_snapshot TEXT NOT NULL)');
    const initial = freshLedger();
    delete initial.layouts;
    const writeBody = sqlite.prepare('INSERT OR REPLACE INTO ledger VALUES (1, ?, ?)');
    writeBody.run(JSON.stringify(initial), '{}');
    const store = new LedgerStore({ openDatabase: () => sqliteRdb(sqlite) });
    const current = await store.load();
    assert.deepEqual(current.layouts, sanitizeLayouts());
    writeBody.run(JSON.stringify({ ...initial, quotaLayout: 'cards' }), '{}');
    const migrated = await store.load();
    assert.deepEqual(migrated.layouts, { today: 'bars', subs: 'bars', usage: 'cards', widgets: 'bars' });
    assert.equal(migrated.quotaLayout, undefined);
    const updated = { today: 'bars', subs: 'cards', usage: 'bars', widgets: 'cards' };
    migrated.layouts = updated;
    const snapshot = buildLedgerSnapshot(migrated.book, 'normal', Date.parse(now), 0, null, null, updated.widgets);
    await store.save(migrated, snapshot, migrated.widgetConfigs);
    assert.deepEqual((await store.load()).layouts, updated);
    assert.equal((await store.readSnapshot()).snapshot.quotaLayout, 'cards');
  } finally {
    sqlite.close();
  }
});

await checkAsync('Usage preferences survive SQLite reloads and stay outside backup imports and exports', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    const context = { openDatabase: () => sqliteRdb(sqlite) };
    const store = new LedgerStore(context);
    const draft = await store.load();
    assert.equal(resolveUsageTabEnabled(draft.usageTabEnabled, false), false);
    assert.equal(draft.usageGuideSeen, false);
    const snapshot = buildLedgerSnapshot(draft.book, 'normal', Date.parse(now), 0, null, null);
    await store.save(draft, snapshot, []);
    assert.equal((await store.load()).usageTabEnabled, undefined);
    draft.usageGuideSeen = true;
    for (const enabled of [true, false]) {
      draft.usageTabEnabled = enabled;
      await store.save(draft, snapshot, []);
      const reloaded = await new LedgerStore(context).load();
      assert.equal(reloaded.usageTabEnabled, enabled);
      assert.equal(reloaded.usageGuideSeen, true);
    }

    const source = { ...draft.book, usageTabEnabled: true, usageGuideSeen: true, relayEndpoint: 'https://example.com' };
    const exported = JSON.parse(serializeBackup(source));
    const restored = parseBackup(JSON.stringify(source)).bundle;
    for (const key of ['usageTabEnabled', 'usageGuideSeen', 'relayEndpoint']) {
      assert(!Object.hasOwn(exported, key));
      assert(!Object.hasOwn(restored, key));
    }
  } finally {
    sqlite.close();
  }
});

check('Usage can opt in to a validated five-hour demo reading without creating alerts or widget rows', () => {
  const at = Date.parse(now);
  const claude = { ...sub, name: 'Claude Max' };
  const readings = buildMockQuotas('normal', [claude], at, true);
  const five = readings.find((q) => q.window === 'five_hour');
  assert(five);
  const assessed = assessQuota(five, Date.parse(five.observedAtUtc));
  assert.notEqual(assessed.remainingFraction, null);
  assert.equal(quotaAlertLevel(assessed), 0);
  const widget = buildWidgetSnapshot({ ...data, subscriptions: [claude], nowUtc: at, quotas: readings });
  assert.deepEqual(widget.quotas.map((q) => q.window), ['weekly']);
});

check('quota device preferences normalize unsupported values without changing valid choices', () => {
  for (const layout of [undefined, null, '', 'grid', 0, {}, 'bars']) assert.equal(normalizeQuotaLayout(layout), 'bars');
  assert.equal(normalizeQuotaLayout('cards'), 'cards');
  for (const minutes of [undefined, null, NaN, Infinity, -1, 60, 5.5, '0', {}]) {
    assert.equal(normalizeQuotaRefreshMin(minutes), 15);
  }
  for (const minutes of [0, 5, 15, 30]) assert.equal(normalizeQuotaRefreshMin(minutes), minutes);
});

check('scope labels distinguish all, a partial selection, and deleted subscriptions', () => {
  const subscriptions = [sub, { ...sub, id: 'beta', name: '订阅 B' }, { ...sub, id: 'deleted', deletedAtUtc: now }];
  assert.deepEqual(widgetScopeText(null, subscriptions), { text: '全部订阅', missing: false });
  assert.deepEqual(widgetScopeText(['alpha', 'missing'], subscriptions), { text: '订阅 A', missing: false });
  assert.deepEqual(widgetScopeText(['alpha', 'beta', 'deleted'], subscriptions), { text: '订阅 A、订阅 B', missing: false });
  assert.deepEqual(widgetScopeText(['deleted', 'missing'], subscriptions), { text: '所选订阅都已删除', missing: true });
});

check('restoring a backup preserves applicable device scopes and resets empty intersections to all', () => {
  const configs = [
    { formId: 'partial', style: 'quota', subscriptionIds: ['deleted', 'alpha', 'missing'] },
    { formId: 'gone', style: 'timeline', subscriptionIds: ['missing'] },
    { formId: 'all', style: 'summary', subscriptionIds: null }
  ];
  const subscriptions = [sub, { ...sub, id: 'deleted', deletedAtUtc: now }];
  assert.deepEqual(reconcileRestoredWidgetConfigs(configs, subscriptions), [
    { ...configs[0], subscriptionIds: ['alpha'] }, { ...configs[1], subscriptionIds: null }, configs[2]
  ]);
  assert.deepEqual(reconcileRestoredWidgetConfigs(configs, []), configs.map((config) => ({ ...config, subscriptionIds: null })));
  assert.deepEqual(configs[0].subscriptionIds, ['deleted', 'alpha', 'missing']);
  const backup = serializeBackup({ ...webBackup(data, now), widgetConfigs: configs, quotaLayout: 'cards',
    quotaRefreshMin: 30, quotaAutoRefreshMin: 0 });
  for (const key of ['widgetConfigs', 'quotaLayout', 'quotaRefreshMin', 'quotaAutoRefreshMin']) {
    assert(!Object.hasOwn(JSON.parse(backup), key));
  }
});

check('DST gap and overlap on the wall clock', () => {
  assert.equal(new Date(zonedTimeToEpochMs('2026-03-08', 150, 'America/Los_Angeles')).toISOString(), '2026-03-08T10:30:00.000Z');
  assert.equal(new Date(zonedTimeToEpochMs('2026-11-01', 90, 'America/Los_Angeles')).toISOString(), '2026-11-01T08:30:00.000Z');
});
check('fixed-point rounding and currency exponents', () => {
  assert.equal(convertMinor(100, 'USD', 'JPY', '155.5'), 156);
  assert.equal(convertMinor(100, 'USD', 'KWD', '0.3055'), 306);
});
check('Web and ArkTS v1 backup interoperate in both directions; omit legacy payments', () => {
  const bundle = webBackup(data, now);
  const loaded = parseBackup(JSON.stringify(bundle));
  assert.deepEqual(loaded.bundle, bundle);
  assert.deepEqual(parseWeb(serializeBackup(loaded.bundle)).bundle.payments, bundle.payments);
  delete bundle.payments;
  assert.deepEqual(parseBackup(JSON.stringify(bundle)).bundle.payments, []);
});
check('backup excludes extras, credential-bearing URLs and secret-like text', () => {
  const source = webBackup(data, now);
  const secret = 'syntheticCredential1234567890';
  const modified = { ...source, authToken: secret, subscriptions: [{ ...sub, notes: 'api_key=' + secret,
    cancelActionUrl: 'https://example.com/?access%5Ftoken=' + secret, nested: { key: secret } }] };
  const backup = serializeBackup(modified);
  assert(!backup.includes(secret));
  const parsed = parseBackup(JSON.stringify(modified));
  assert.equal(parsed.scrubbedRecords, 1);
  assert.equal(parsed.bundle.subscriptions[0].cancelActionUrl, null);
  assert.throws(() => parseBackup(JSON.stringify({ ...source, terms: [] })));
  assert.throws(() => parseBackup(JSON.stringify({ ...source, subscriptions: [sub, sub] })));
});
check('paid amount and missing-payment FX remain distinct from projection', () => {
  const summary = summarizeMonthPayments({ payments: [payment], monthOf: '2026-11-27', displayCurrency: 'CNY', fxRates: [] });
  assert.deepEqual(summary.unconvertedTotals, [{ currency: 'USD', amountMinor: 1800 }]);
  assert.equal(summary.convertedMinor, null);
  assert.equal(projectUpcomingCharges({ subscriptions: [sub], terms: [term], todayLocalDate: '2026-11-25' }).totals[0].amountMinor, 2000);
});
check('recorded payment uses the exact paid-day FX while the forecast uses today’s FX', () => {
  const today = '2026-11-30';
  const older = { baseCurrency: 'USD', quoteCurrency: 'CNY', effectiveDate: '2026-11-01', rateDecimalStr: '6', source: 'manual' };
  const paidRate = { ...older, effectiveDate: payment.paidLocalDate, rateDecimalStr: '7' };
  const latest = { ...older, effectiveDate: today, rateDecimalStr: '8' };
  const paymentInput = { payments: [payment], monthOf: today, displayCurrency: 'CNY' };
  const forecastInput = { subscriptions: [{ ...sub, nextRenewalLocalDate: '2026-12-01' }], terms: [term], todayLocalDate: today };
  assert.equal(summarizeMonthPayments({ ...paymentInput, fxRates: [older, paidRate] }).convertedMinor, 12600);
  const rates = [older, paidRate, latest];
  assert.equal(summarizeMonthPayments({ ...paymentInput, fxRates: rates }).convertedMinor, 12600);
  const forecast = projectUpcomingCharges(forecastInput);
  assert.equal(convertTotals(forecast.totals, 'CNY', rates, today).convertedMinor, 16000);
});
const { missingFxTargets } = await core('fxBackfill');
const fxToday = '2026-11-30';
const fxTarget = (targetDate, quoteCurrency = 'CNY', baseCurrency = 'USD') => ({ baseCurrency, quoteCurrency, targetDate });
const fxRate = (effectiveDate, quoteCurrency = 'CNY', rateDecimalStr = '7') => ({
  baseCurrency: 'USD', quoteCurrency, effectiveDate, rateDecimalStr, source: 'manual'
});

check('FX backfill recovers offline payments by exact date without duplicating any pair and day', () => {
  const book = {
    ...data,
    fxRates: [fxRate('2026-11-01'), fxRate(fxToday)],
    payments: [payment, { ...payment, id: 'duplicate-day' }, { ...payment, currency: 'CNY' },
      { ...payment, paidLocalDate: '2026-12-01' }]
  };
  assert.deepEqual(missingFxTargets(book, fxToday, ['USD', 'EUR', 'EUR']), [
    fxTarget(fxToday, 'CNY', 'EUR'), fxTarget(payment.paidLocalDate), fxTarget(term.effectiveFromLocalDate)
  ]);
});
check('FX backfill retains paid-day requests for deleted subscriptions but skips their terms', () => {
  const book = { ...data, subscriptions: [{ ...sub, deletedAtUtc: now }] };
  assert.deepEqual(missingFxTargets(book, fxToday, []), [fxTarget(payment.paidLocalDate)]);
});
check('FX backfill can restore a missing-rate backup and retarget all requests to a new display currency', () => {
  const current = { ...term, id: 'current', effectiveFromLocalDate: '2026-11-02' };
  const later = { ...term, id: 'future', effectiveFromLocalDate: '2026-12-01' };
  const book = parseBackup(serializeBackup({
    ...data, schemaVersion: 1, exportedAtUtc: now, terms: [later, term, current]
  })).bundle;
  const dates = [fxToday, payment.paidLocalDate, current.effectiveFromLocalDate];
  assert.deepEqual(missingFxTargets(book, fxToday, []), dates.map((date) => fxTarget(date)));
  const switched = { ...book, displayCurrency: 'EUR', fxRates: dates.map((date) => fxRate(date)) };
  assert.deepEqual(missingFxTargets(switched, fxToday, []), dates.map((date) => fxTarget(date, 'EUR')));
});
check('FX backfill skips only valid exact rates and handles older backups without payments', () => {
  const book = { ...data, fxRates: [fxRate(fxToday), fxRate(term.effectiveFromLocalDate), fxRate(payment.paidLocalDate)] };
  assert.deepEqual(missingFxTargets(book, fxToday, ['USD']), []);
  assert.deepEqual(missingFxTargets({ ...book, payments: undefined }, fxToday, ['USD']), []);
  const badRate = { ...book, fxRates: [fxRate(fxToday), fxRate(term.effectiveFromLocalDate), fxRate(payment.paidLocalDate, 'CNY', '0')] };
  assert.deepEqual(missingFxTargets(badRate, fxToday, ['USD']), [fxTarget(payment.paidLocalDate)]);
});
check('native desired-plan diff preserves IDs and cancels disabled rows', () => {
  const opts = { nowUtc: now, displayZone: 'Asia/Shanghai' };
  const desired = planReminders([sub], opts);
  assert.equal(desired.length, 1);
  assert.equal(desired[0].targetKind, 'cancel_by');
  const scheduled = [{ ...desired[0], status: 'scheduled', systemId: '42' }];
  assert.equal(reconcileReminders(scheduled, desired, now)[0].systemId, '42');
  const moved = reconcileReminders(scheduled, planReminders([sub], { ...opts, displayZone: 'UTC' }), now)[0];
  assert.equal(moved.desiredRevision, 2);
  assert.equal(moved.status, 'pending');
  assert.equal(reconcileReminders(scheduled, [], now)[0].status, 'canceled');
});
check('widget uses absolute dates and a stale cutoff', () => {
  const snapshot = buildWidgetSnapshot({ ...data, nowUtc: now, previousRev: 4 });
  assert.equal(snapshot.nextDueLocalDate, '2026-11-30');
  assert.equal(snapshot.asOfUtc, '2026-11-25T08:00:00.000Z');
  assert.equal(snapshot.snapshotRev, 5);
  assert.equal(snapshot.convertedTotal.complete, false);
  assert(isSnapshotStale(snapshot, Date.parse(now) + 7 * 3600000));
});
check('calendar contains date-only values and drops credential URLs', () => {
  const ics = buildIcsCalendar({ subscriptions: [{ ...sub, cancelActionUrl: 'https://example.com/?token=secret' }],
    terms: [term], todayLocalDate: '2026-11-25', nowUtc: now });
  assert(ics.includes('DTSTART;VALUE=DATE:20261130'));
  assert(!ics.includes('token='));
  assert(ics.endsWith('END:VCALENDAR\r\n'));
});
check('mock gaps and unpriced usage block any retirement verdict', () => {
  for (const scenario of ['stalled', 'unpriced']) {
    const mock = buildMockUsage(scenario, Date.parse(now));
    const summary = summarizeUsage({ ...data, items: mock.items, sources: mock.sources, windowStartUtc: mock.start,
      windowEndUtc: mock.end, todayLocalDate: '2026-11-25' });
    assert.equal(summary.perSubscription[0].verdictAllowed, false);
    if (scenario === 'unpriced') assert(summary.unpricedItemCount > 0);
    if (scenario === 'stalled') assert(summary.coverage < 0.9);
  }
});
check('weekly usage keeps Kimi estimates, unpriced rows and missing observations distinct', () => {
  const at = Date.parse(now);
  const mock = buildMockUsage('unpriced', at);
  const rows = summarizeWeeklyUsage(mock.items, at);
  assert.deepEqual(rows.map(row => row.provider), ['Claude', 'Codex', 'Kimi Code']);
  const kimi = rows.find(row => row.provider === 'Kimi Code');
  assert.equal(kimi.itemCount, 2);
  assert.equal(kimi.knownCostMicroUsd, 5_200_000);
  assert.equal(kimi.unpricedCount, 1);
  assert.equal(summarizeWeeklyUsage(buildMockUsage('stalled', at).items, at).find(row => row.provider === 'Codex').itemCount, 0);
  const kimiOnlyUnpriced = mock.items.filter(row => row.provider === 'Kimi Code' && row.pricingStatus === 'unpriced');
  assert.equal(summarizeWeeklyUsage(kimiOnlyUnpriced, at).find(row => row.provider === 'Kimi Code').knownCostMicroUsd, null);
});
check('Kimi claims keep dated usage and other pending items block the verdict', () => {
  const at = Date.parse(now);
  const mock = buildMockUsage('unassigned', at);
  const item = mock.items.find(row => row.accountRef === 'acct-k83');
  assert(item && item.assignedSubscriptionId === null);
  const items = assignUsageItem(mock.items, item.id, sub.id);
  assert.equal(items.find(row => row.id === item.id).occurredAtUtc, item.occurredAtUtc);
  assert.deepEqual(summarizeWeeklyUsage(items, at), summarizeWeeklyUsage(mock.items, at));
  const report = summarizeUsage({ ...data, items, sources: mock.sources, windowStartUtc: mock.start,
    windowEndUtc: mock.end, todayLocalDate: '2026-11-25' });
  assert(report.perSubscription[0].verdictBlockers.some(reason => reason.includes('待认领')));
  assert.equal(report.perSubscription[0].verdictAllowed, false);
});
check('Codex quota freshness follows the sample and the reset deadline', () => {
  const at = Date.parse(now);
  const quota = buildMockUsage('normal', at).codexWeeklyQuota;
  assert.equal(quota.windowMinutes, 10080);
  assert.equal(weeklyQuotaStatus(quota, at), 'fresh');
  assert.equal(weeklyQuotaStatus(quota, at + 31 * 3600000), 'stale');
  assert.equal(weeklyQuotaStatus(quota, Date.parse(quota.resetsAtUtc)), 'reset');
  assert.equal(weeklyQuotaStatus(buildMockUsage('stalled', at).codexWeeklyQuota, at), 'reset');
});
check('Quota assessment matches upstream pace, staleness, reset, validation, and urgency ordering', () => {
  const H = 3_600_000;
  const D = 24 * H;
  const at = Date.parse('2026-11-26T12:00:00Z');
  const iso = (ms) => new Date(ms).toISOString();
  const weekly = (rem, startedDaysAgo, readMinAgo = 5) => {
    const start = at - startedDaysAgo * D;
    return {
      subscriptionId: 'sub-a', window: 'weekly', remainingFraction: rem,
      windowStartUtc: iso(start), resetAtUtc: iso(start + 7 * D), observedAtUtc: iso(at - readMinAgo * 60_000)
    };
  };
  const ok = assessQuota(weekly(0.64, 3.6, 0), at);
  assert.equal(ok.state, 'ok');
  assert.equal(ok.remainingFraction, 0.64);
  assert.equal(ok.runsOutAtUtc, null);

  const runsOut = assessQuota(weekly(0.2, 4, 0), at);
  assert.equal(runsOut.state, 'runs_out');
  assert.equal(runsOut.runsOutAtUtc, iso(at + D));

  const fromReading = assessQuota(weekly(0.2, 4, 60), at);
  assert.equal(fromReading.runsOutAtUtc, iso(at - H + (4 * D - H) / 4));

  assert.equal(assessQuota(weekly(0, 2), at).state, 'exhausted');
  assert.equal(assessQuota(weekly(1, 0.5), at).state, 'ok');
  assert.equal(assessQuota(weekly(1, 0, 0), at).state, 'ok');

  const stale = assessQuota(weekly(0.5, 3, 25 * 60), at);
  assert.equal(stale.state, 'unknown');
  assert.equal(stale.unknownReason, 'stale');
  assert.equal(stale.remainingFraction, null);

  const reset = assessQuota(weekly(0.1, 6.9, 10), at + 0.2 * D);
  assert.equal(reset.state, 'unknown');
  assert.equal(reset.unknownReason, 'reset_since_reading');
  assert.equal(reset.remainingFraction, null);

  for (const bad of [
    { ...weekly(0.5, 2), remainingFraction: 1.2 },
    { ...weekly(0.5, 2), remainingFraction: -0.1 },
    { ...weekly(0.5, 2), remainingFraction: Number.NaN },
    { ...weekly(0.5, 2), resetAtUtc: iso(at - 3 * D) },
    { ...weekly(0.5, 2), observedAtUtc: iso(at - 3 * D) },
    { ...weekly(0.5, 2), observedAtUtc: iso(at + 5 * D) }, // observed === reset
    { ...weekly(0.5, 2), observedAtUtc: iso(at + 10 * 60_000) }, // future observation beyond skew
    { ...weekly(0.5, 2), window: 'daily' }, // unsupported window kind
    { ...weekly(0.5, 2), windowStartUtc: 'not a date' },
  ]) {
    const res = assessQuota(bad, at);
    assert.equal(res.state, 'unknown');
    assert.equal(res.unknownReason, 'invalid');
  }

  const ordered = [weekly(0.9, 1), weekly(0.5, 3, 30 * 60), weekly(0.2, 4), weekly(0, 2), weekly(0.4, 6)]
    .map((r) => assessQuota(r, at))
    .sort(compareQuotaUrgency)
    .map((a) => [a.state, a.remainingFraction]);
  assert.deepEqual(ordered, [['exhausted', 0], ['runs_out', 0.2], ['ok', 0.4], ['ok', 0.9], ['unknown', null]]);
});
check('Mock quota generator emits weekly/monthly readings for all matching active subs (no 5h window) and marks stalled reset', () => {
  const at = Date.parse(now);
  const subs = [
    { ...sub, id: 's-claude', name: 'Claude Max' },
    { ...sub, id: 's-gpt', name: 'ChatGPT Plus' },
    { ...sub, id: 's-gpt-team', name: 'ChatGPT Team' },
    { ...sub, id: 's-cursor', name: 'Cursor Pro' }
  ];
  const normal = buildMockQuotas('normal', subs, at);
  assert.equal(normal.length, 4);
  assert(normal.every((q) => q.window !== 'five_hour'));
  assert.equal(assessQuota(normal.find((q) => q.subscriptionId === 's-gpt'), at).state, 'runs_out');
  assert.equal(assessQuota(normal.find((q) => q.subscriptionId === 's-gpt-team'), at).state, 'runs_out');
  const stalled = buildMockQuotas('stalled', subs, at);
  const stalledGpt = assessQuota(stalled.find((q) => q.subscriptionId === 's-gpt'), at);
  assert.equal(stalledGpt.state, 'unknown');
  assert.equal(stalledGpt.unknownReason, 'reset_since_reading');
});

check('mock quotas share the upstream grid across half-hour refreshes and only switch at the observed reset', () => {
  const plans = [{ ...sub, name: 'ChatGPT Plus' }, { ...sub, name: 'Cursor Pro', id: 'cursor' }];
  const readingsAt = (time, mode = 'normal') => buildMockQuotas(mode, plans, Date.parse(time));
  const epoch = readingsAt('2026-11-25T04:00:00Z');
  const early = readingsAt('2026-11-25T04:29:00Z');
  const late = readingsAt('2026-11-25T04:31:00Z');
  assert.deepEqual(epoch.map((quota) => quota.remainingFraction), [0.18, 0.42]);
  const resetTimes = ['2026-11-28T04:00:00.000Z', '2026-12-05T04:00:00.000Z'];
  for (const refresh of [epoch, early, late]) assert.deepEqual(refresh.map((quota) => quota.resetAtUtc), resetTimes);
  assert.deepEqual(early.map(quotaPeriodKey), late.map(quotaPeriodKey));
  const justBefore = readingsAt('2026-11-28T04:02:59Z')[0];
  const justAfter = readingsAt('2026-11-28T04:03:00Z')[0];
  assert.equal(justBefore.resetAtUtc, resetTimes[0]);
  assert.equal(justBefore.remainingFraction, 0);
  assert.equal(justAfter.windowStartUtc, resetTimes[0]);
  assert.equal(justAfter.resetAtUtc, '2026-12-05T04:00:00.000Z');
  assert.equal(justAfter.remainingFraction, 1);
  assert.notEqual(quotaPeriodKey(justBefore), quotaPeriodKey(justAfter));
  assert.equal(readingsAt('2026-11-25T04:31:00Z', 'stalled')[0].resetAtUtc, '2026-11-21T04:00:00.000Z');
});
check('a held mock quota becomes unknown at the freshness cutoff and changes reason at reset', () => {
  const at = Date.parse(now);
  const plans = [{ ...sub, name: 'ChatGPT Plus' }];
  const [reading] = buildMockQuotas('normal', plans, at);
  const cutoff = Date.parse(reading.observedAtUtc) + quotaStaleAfterMs(reading.window);
  const reset = Date.parse(reading.resetAtUtc);
  assert.notEqual(assessQuota(reading, cutoff).state, 'unknown');
  const stale = assessQuota(reading, cutoff + 1);
  assert.equal(stale.state, 'unknown');
  assert.equal(stale.unknownReason, 'stale');
  assert.equal(assessQuota(reading, reset - 1).unknownReason, 'stale');
  assert.equal(assessQuota(reading, reset).unknownReason, 'reset_since_reading');
  const [next] = buildMockQuotas('normal', plans, reset + at - Date.parse(reading.observedAtUtc));
  assert.equal(Date.parse(next.windowStartUtc), reset);
  assert.notEqual(assessQuota(next, reset + 3 * 60_000).state, 'unknown');
});
check('Claude/Anthropic official URLs are blocked canonically across open, backup, and calendar export', () => {
  for (const blocked of [
    'https://claude.ai/settings/billing',
    'HTTPS://WWW.CLAUDE.AI./',
    'https://anthropic.com/account',
    'https://console.anthropic.com:443/settings/billing',
    'https://user@claude.ai/settings'
  ]) {
    assert.equal(isRestrictedDirectOpenUrl(blocked), true, `Expected blocked: ${blocked}`);
    assert.equal(safeActionUrl(blocked), null, `Expected safeActionUrl null: ${blocked}`);
  }
  assert.equal(safeActionUrl('https://example.com\\@claude.ai'), null);
  for (const allowed of [
    'https://chatgpt.com/#settings/Account',
    'https://cursor.com/settings',
    'https://www.kimi.com/code/console',
    'https://one.google.com/settings'
  ]) {
    assert.equal(isRestrictedDirectOpenUrl(allowed), false, `Expected allowed: ${allowed}`);
    assert.equal(safeActionUrl(allowed), allowed, `Expected safeActionUrl passthrough: ${allowed}`);
  }
  assert.equal(safeActionUrl('HTTPS://Cursor.Com:443/settings'), 'https://cursor.com:443/settings');

  // Legacy restricted URLs are neutralized in backups and calendar .ics descriptions
  const poisonedSub = { ...sub, cancelActionUrl: 'https://claude.ai/settings/billing' };
  const scrubbed = parseBackup(JSON.stringify(webBackup({ ...data, subscriptions: [poisonedSub] }, now)));
  assert.equal(scrubbed.bundle.subscriptions[0].cancelActionUrl, null);
  const ics = buildIcsCalendar({ subscriptions: [poisonedSub], terms: [term], todayLocalDate: '2026-11-25', nowUtc: now });
  assert(!ics.includes('claude.ai'));

  const claudeTemplates = SUBSCRIPTION_TEMPLATES.filter((t) => t.key.startsWith('claude'));
  assert(claudeTemplates.length >= 2);
  assert(claudeTemplates.every((t) => t.cancelActionUrl === null));
});
check('Quota alert levels and widget snapshot quotas exclude 5h windows and rank by urgency', () => {
  const at = Date.parse('2026-11-26T12:00:00Z');
  const D = 86_400_000;
  const iso = (ms) => new Date(ms).toISOString();
  const make = (id, win, rem, daysAgo) => ({
    subscriptionId: id, window: win, remainingFraction: rem,
    windowStartUtc: iso(at - daysAgo * D), resetAtUtc: iso(at + (7 - daysAgo) * D), observedAtUtc: iso(at - 60_000)
  });
  const fiveHourAssessed = assessQuota(make('a', 'five_hour', 0, 0.1), at);
  assert.equal(fiveHourAssessed.state, 'unknown');
  assert.equal(fiveHourAssessed.unknownReason, 'invalid');
  assert.equal(quotaAlertLevel(fiveHourAssessed), 0);
  assert.equal(quotaAlertLevel(assessQuota(make('a', 'weekly', 0, 2), at)), 3);
  assert.equal(quotaAlertLevel(assessQuota(make('a', 'weekly', 0.2, 4), at)), 2);
  assert.equal(quotaAlertLevel(assessQuota(make('a', 'weekly', 0.15, 6.5), at)), 1);
  assert.equal(quotaAlertLevel(assessQuota(make('a', 'weekly', 0.64, 3.6), at)), 0);
  assert(quotaPeriodKey(make('a', 'weekly', 0.5, 2)).startsWith('a:weekly:'));

  const subs = [
    { ...sub, id: 's1', name: 'Claude Max' },
    { ...sub, id: 's2', name: 'ChatGPT Plus' }
  ];
  const snap = buildWidgetSnapshot({
    ...data, subscriptions: subs, terms: [term], nowUtc: at,
    quotas: [make('s1', 'weekly', 0.64, 3.6), make('s1', 'five_hour', 0.05, 0.05), make('s2', 'weekly', 0.18, 4)]
  });
  assert.equal(snap.quotas.length, 2);
  assert.equal(snap.quotas[0].name, 'ChatGPT Plus');
  assert.equal(snap.quotas[0].state, 'runs_out');
  assert.equal(snap.quotas[1].name, 'Claude Max');
  assert(snap.quotas.every((q) => q.window === 'weekly' || q.window === 'monthly'));
});
check('Widget snapshot preserves chargeDateCounts beyond 16 items and same-day multiples', () => {
  const denseSubs = [];
  const denseTerms = [];
  for (let i = 0; i < 20; i++) {
    const day = String(1 + (i % 10)).padStart(2, '0');
    const due = `2026-12-${day}`;
    const id = `dense-${i}`;
    denseSubs.push({
      ...sub, id, name: `Sub ${i}`, nextRenewalLocalDate: due, cancelByLocalDate: due, anchorDay: Number(day)
    });
    denseTerms.push({ ...term, id: `term-${i}`, subscriptionId: id });
  }
  const denseSnap = buildWidgetSnapshot({
    ...data, subscriptions: denseSubs, terms: denseTerms, nowUtc: '2026-11-30T10:00:00.000Z'
  });
  assert.equal(denseSnap.upcomingCharges.length, 16);
  assert.equal(denseSnap.chargeDateCounts['2026-12-01'], 2);
  assert.equal(denseSnap.chargeDateCounts['2026-12-10'], 2);
  const summed = Object.values(denseSnap.chargeDateCounts).reduce((a, b) => a + b, 0);
  assert.equal(summed, 20);
});
check('FormRenderService widget graph excludes Canvas, unsupported blur and unavailable kits', () => {
  const etsRoot = resolve(app, 'entry/src/main/ets');
  const queue = [resolve(etsRoot, 'widget/pages/WidgetCard.ets'), resolve(etsRoot, 'components/WidgetFace.ets')];
  const visited = new Set();
  const forbidden = ['@kit.ArkData', '@kit.AbilityKit', '@kit.UIDesignKit', 'data/Store', 'platform/WindowControl'];
  while (queue.length > 0) {
    const file = queue.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /\bCanvas\s*\(|\bCanvasRenderingContext2D\b/, `Canvas in widget closure file ${file}`);
    assert.doesNotMatch(src, /\b(?:backgroundBlurStyle|BackgroundBlurStyleOptions|linearGradientBlur)\b/,
      `Unsupported blur in widget closure file ${file}`);
    const imports = [...src.matchAll(/^\s*import\s+[\s\S]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    for (const imp of imports) {
      for (const ban of forbidden) {
        assert(!imp.includes(ban), `Forbidden import '${ban}' (${imp}) found in widget closure file ${file}`);
      }
      if (imp.startsWith('.')) {
        const target = resolve(file, '..', imp.endsWith('.ets') || imp.endsWith('.ts') ? imp : `${imp}.ets`);
        queue.push(target);
      }
    }
  }
  const formConfig = JSON.parse(readFileSync(resolve(app, 'entry/src/main/resources/base/profile/form_config.json'), 'utf8'));
  assert.equal(formConfig.forms.length, 6);
  for (const form of formConfig.forms) {
    assert.equal(form.updateEnabled, true);
    assert.equal(form.updateDuration, 1);
    assert(!('scheduledUpdateTime' in form), `${form.name} should not set ineffective scheduledUpdateTime alongside updateDuration`);
  }
});
check('FX rate decimal formatting & multi-provider parsers match BigInt fixed-point contracts', () => {
  assert.equal(formatFxRateDecimal(6.6602), '6.6602');
  assert.equal(formatFxRateDecimal(7.2), '7.2');
  assert.equal(formatFxRateDecimal(0.000045), '0.000045');
  assert.equal(formatFxRateDecimal(0), null);
  assert.equal(formatFxRateDecimal(-1.5), null);
  assert.equal(formatFxRateDecimal(Number.NaN), null);
  assert.equal(formatFxRateDecimal(Number.POSITIVE_INFINITY), null);

  const fawazOk = parseFawazFxResponse('{"date":"2026-04-20","usd":{"cny":6.8177,"jpy":150}}', 'USD', 'CNY');
  assert.deepEqual(fawazOk, { rateDecimalStr: '6.8177', rateDate: '2026-04-20', provider: 'fawazahmed0' });
  assert.equal(parseFawazFxResponse('{"date":"2026-04-20","usd":{"cny":0}}', 'USD', 'CNY'), null);
  assert.equal(parseFawazFxResponse('{bad json', 'USD', 'CNY'), null);

  const frankOk = parseFrankfurterFxResponse('{"amount":1.0,"base":"USD","date":"2026-11-26","rates":{"CNY":6.6602}}', 'CNY');
  assert.deepEqual(frankOk, { rateDecimalStr: '6.6602', rateDate: '2026-11-26', provider: 'frankfurter' });
  assert.equal(parseFrankfurterFxResponse('{"date":"2026-11-26","rates":{}}', 'CNY'), null);

  const erOk = parseErApiFxResponse('{"result":"success","time_last_update_unix":1795737600,"rates":{"CNY":6.661}}', 'CNY', '2026-11-26');
  assert.equal(erOk?.rateDecimalStr, '6.661');
  assert.equal(erOk?.provider, 'open-er-api');
  assert.equal(parseErApiFxResponse('{"result":"error","rates":{"CNY":6.66}}', 'CNY', '2026-11-26'), null);

  assert.equal(resolveEffectiveFxDate('2026-11-22', '2026-11-20', '2026-11-26'), '2026-11-22');
  assert.equal(resolveEffectiveFxDate('2026-12-01', '2026-11-26', '2026-11-26'), '2026-11-26');
  assert.equal(resolveEffectiveFxDate('', '2026-11-25', '2026-11-26'), '2026-11-25');
});
await checkAsync('FX date fetch never locks today’s quote into a historical payment day', async () => {
  const { requests, responses } = await import(networkMock);
  const { fetchFxRateForDate } = await import(pathToFileURL(resolve(app, 'entry/src/main/ets/platform/FxFetcher.ets')).href);
  const today = '2026-11-30';
  const paidDate = '2026-11-15';
  const daily = 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@';
  const historicalUrl = `${daily}${paidDate}/v1/currencies/usd.json`;
  const latestUrl = `${daily}latest/v1/currencies/usd.json`;
  responses.set(historicalUrl, { date: today, usd: { cny: 8 } });
  responses.set(latestUrl, { date: today, usd: { cny: 8 } });

  assert.equal(await fetchFxRateForDate('USD', 'CNY', paidDate, today), null);
  assert(!requests.includes(latestUrl));

  responses.set('https://api.frankfurter.dev/v1/2026-11-15?base=USD&symbols=CNY', { date: '2026-11-13', rates: { CNY: 7 } });
  const historical = await fetchFxRateForDate('USD', 'CNY', paidDate, today);
  assert.equal(historical.effectiveDate, paidDate);
  assert.equal(historical.rateDecimalStr, '7');
  const forecast = await fetchFxRateForDate('USD', 'CNY', '2026-12-01', today);
  assert.equal(forecast.effectiveDate, today);
  assert.equal(forecast.rateDecimalStr, '8');
});
const {
  normalizeRelayOrigin, parseRelayHealth, parseRelayRedeem, parseRelayMe, parseRelayCoverage, parseRelayWeekly, parseRelayRefresh,
  buildRelayQuotaReadings, buildRelayWidgetQuotas, relayConnectionQuotas, relayConnectionQuotaViews, primaryRelaySource,
  formatRelayMicroUsd,
  formatRelayQuotaPoolName, formatRelayModelName, providerDisplayName, relaySourceNotice, relaySyncErrorMessage, relayRefreshStatusMessage
} = await core('relayParse');
const relayTime = '2026-11-25T08:00:00.123456789Z';
const relayNow = Date.parse(relayTime);
const bearer = 'a'.repeat(43);
const pairCode = 'b'.repeat(43);
const refreshRequest = 'ca761d8e-5f2d-4a38-904a-4a9e6b656b46';

check('Relay refresh parses each wire status and gives matching Chinese feedback', () => {
  const examples = [
    ['offline', {}, [], '电脑离线，已显示缓存用量'],
    ['cooldown', { retry_after_sec: 8 }, [{ source_id: 'desktop', status: 'cooldown' }], '刷新冷却中，8 秒后可重试'],
    ['timeout', { request_id: refreshRequest }, [{ source_id: 'desktop', status: 'timeout' }], '电脑正在采集中，稍后可再次同步'],
    ['failed', { request_id: refreshRequest }, [{ source_id: 'desktop', status: 'failed' }], '电脑采集暂未完成，已显示缓存数据'],
    ['completed', { request_id: refreshRequest }, [{ source_id: 'desktop', status: 'completed', completed_at_utc: relayTime }],
      '已同步电脑最新用量'],
  ];
  for (const [status, fields, sources, message] of examples) {
    const payload = { status, sources, server_time_utc: relayTime, ...fields };
    const parsed = parseRelayRefresh(JSON.stringify(payload), relayNow - 12);
    assert.deepEqual(parsed, { ...payload, clockOffsetMs: 12 });
    assert.equal(relayRefreshStatusMessage(parsed), message);
  }
});

check('Relay refresh rejects malformed JSON, invalid IDs, statuses, timestamps and duplicate sources', () => {
  const source = { source_id: 'desktop', status: 'completed' };
  const valid = { status: 'completed', request_id: refreshRequest, sources: [source], server_time_utc: relayTime };
  assert.equal(parseRelayRefresh('{'), null);
  assert.equal(parseRelayRefresh('null'), null);
  for (const fields of [{ request_id: 'invalid' }, { status: 'maybe' }, { retry_after_sec: 10 }, { sources: [source, source] },
    { sources: [{ ...source, source_id: 'invalid id' }] }, { sources: [{ ...source, status: 'unknown' }] },
    { sources: [{ ...source, completed_at_utc: '2026-02-30T00:00:00Z' }] }, { sources: [null] },
    { sources: [] }, { server_time_utc: 'invalid' }, { extra: true }]) {
    assert.equal(parseRelayRefresh(JSON.stringify({ ...valid, ...fields })), null);
  }
});

const identity = {
  principal_id: 'reader-1', workspace_id: 'workspace-1', scope: 'usage:read',
  allowed_source_id: null, installation_id: 'harmony-1', expires_at_utc: '2027-01-01T00:00:00.123456789Z',
  server_time_utc: relayTime
};

check('Relay origins accept HTTPS or exact loopback HTTP with a valid port', () => {
  assert.equal(normalizeRelayOrigin('https://Relay.Example.com:8443/'), 'https://relay.example.com:8443');
  assert.equal(normalizeRelayOrigin('https://[2001:db8::1]:8443/'), 'https://[2001:db8::1]:8443');
  assert.equal(normalizeRelayOrigin('http://127.0.0.1:8787/'), 'http://127.0.0.1:8787');
  assert.equal(normalizeRelayOrigin('http://localhost:8787'), 'http://localhost:8787');
  for (const bad of [
    '', 'https://', 'http://localhost', 'http://example.com:8787', 'http://localhost.:8787',
    'http://127.0.0.2:8787', 'http://127.1:8787', 'http://2130706433:8787', 'http://[::1]:8787',
    'https://relay.example.com:0', 'https://relay.example.com:65536', 'https://relay.example.com:',
    'https://[1:::2]', 'https://[1:2:3]', 'https://relay.-example.com',
    'https://relay.example.com/app', 'https://relay.example.com//', 'https://relay.example.com/?',
    'https://relay.example.com/#', 'https://user@relay.example.com', 'https://user%40relay.example.com',
    'https://relay.example.com\\private', ' https://relay.example.com', 'https://relay.example.com ',
    'https://relay.example.com\n', 'https://relay.example.com\u0000', 'https://relay.example.com\u200b',
    'https://claude.ai', 'https://API.Anthropic.com./', 'ftp://relay.example.com'
  ]) assert.equal(normalizeRelayOrigin(bad), null, JSON.stringify(bad));
});

check('Relay health requires the v2 protocol and a valid UTC timestamp', () => {
  const health = { ok: true, protocol: 'subpulse-v2', schema_version: 3, server_time_utc: relayTime };
  assert.deepEqual(parseRelayHealth(JSON.stringify(health)), health);
  assert.equal(parseRelayHealth(JSON.stringify({ ...health, ok: false }))?.ok, false);
  assert.equal(parseRelayHealth(JSON.stringify({ ...health, artifact_digest: 'a'.repeat(64) }))?.artifact_digest, 'a'.repeat(64));
  for (const change of [{ protocol: 'subpulse-v1' }, { ok: 'true' }, { schema_version: '3' },
    { server_time_utc: '2026-02-30T08:00:00Z' }, { server_time_utc: '2026-11-25T24:00:00Z' },
    { server_time_utc: '2026-11-25T08:00:00.1234567890Z' }, { server_time_utc: '2026-11-25T08:00:00+00:00' },
    { artifact_digest: 'unknown' }, { token: bearer }]) {
    assert.equal(parseRelayHealth(JSON.stringify({ ...health, ...change })), null);
  }
  assert.equal(parseRelayHealth('{'), null);
});

check('Relay redeem and me only accept the read-only identity schema', () => {
  const redeem = { ...identity, token: bearer };
  assert.deepEqual(parseRelayRedeem(JSON.stringify(redeem)), redeem);
  for (const change of [{ scope: 'usage:write:self' }, { scope: 'pair:admin' }, { allowed_source_id: 'writer' },
    { token: undefined }, { token: 'bad' }, { expires_at_utc: null }, { pair_code: pairCode }]) {
    assert.equal(parseRelayRedeem(JSON.stringify({ ...redeem, ...change })), null);
  }
  const me = { ...identity, label: 'HarmonyOS', revoked_at_utc: null, active_epoch: null, staging_epoch: null };
  assert.deepEqual(parseRelayMe(JSON.stringify(me)), me);
  for (const change of [{ token: bearer }, { revoked_at_utc: relayTime }, { active_epoch: 1 },
    { scope: 'usage:write:self' }, { installation_id: null }, { label: '\u0000' }]) {
    assert.equal(parseRelayMe(JSON.stringify({ ...me, ...change })), null);
  }
});

const coverageStart = '2026-11-18T08:00:00.123456789Z';
const baseRelayTotals = {
  input_uncached: '90071992547409931', cache_read: '2', cache_write_5m: '3', cache_write_1h: '4',
  cache_write: '7', output_tokens: '5', reasoning_tokens: '6', request_count: '90071992547409933',
  attempt_count: '90071992547409933', event_count: '2', unpriced_count: '1', known_cost_count: '1',
  known_cost_micro_usd: '9007199254740993123456'
};
const weeklyRelayTotals = { ...baseRelayTotals, total_tokens: '90071992547409951', cost_micro_usd: null };
const relaySource = {
  source_id: 'workstation', device_label: 'Workstation', active_epoch: 3, rebuilding: false,
  coverage_status: 'sync_stalled', coverage_flags: ['sync_stalled', 'known_gap', 'unpriced_usage'],
  last_success_at_utc: '2026-11-21T08:00:00.234567890Z', last_attempt_at_utc: relayTime,
  coverage_start_utc: coverageStart, coverage_end_utc: '2026-11-21T08:00:00.234567890Z',
  sync_issue: 'feed_unavailable', suspect_clock_count: '0', totals: baseRelayTotals
};
const weeklyQuota = {
  provider: 'codex', account_ref: 'account-1', pool_id: 'default', window_minutes: 10080, used_bps: 3500,
  resets_at_utc: '2026-11-28T08:00:00.987654321Z', source_as_of_utc: '2026-11-25T07:00:00.123456789Z',
  received_at_utc: relayTime, last_source_id: 'workstation', stale: false
};
const relayWeeklyWire = {
  from: coverageStart, to: relayTime, days: 7, as_of_utc: relayTime, server_time_utc: relayTime,
  totals: weeklyRelayTotals, possible_duplicate: true,
  by_provider_model: [{ provider: 'codex', model: 'example-model', totals: weeklyRelayTotals }],
  sources: [{ ...relaySource, totals: weeklyRelayTotals }],
  weekly_quota_snapshots: [weeklyQuota]
};

check('Relay weekly renders all desktop service labels and accepts upstream-reported totals', () => {
  const labels = { agy: 'Antigravity', codex: 'Codex', 'kimi-code': 'Kimi Code', 'claude-cage': 'Claude usage snapshot',
    opencode: 'OpenCode', dsh: 'DSH', zcode: 'ZCode' };
  // Relay exposes known costs as decimal-string totals, independent of the event's pricing status.
  const known = '9007199254740993123456';
  const priced = { ...weeklyRelayTotals, event_count: '1', unpriced_count: '0', known_cost_count: '1',
    known_cost_micro_usd: known, cost_micro_usd: known };
  const total = (BigInt(known) * BigInt(Object.keys(labels).length)).toString();
  const totals = { ...priced, event_count: '7', known_cost_count: '7', known_cost_micro_usd: total, cost_micro_usd: total };
  const wire = { ...relayWeeklyWire, totals, sources: [{ ...relaySource, totals }],
    by_provider_model: Object.keys(labels).map(provider => ({ provider, model: 'unknown', totals: priced })) };
  const parsed = parseRelayWeekly(JSON.stringify(wire));
  assert.equal(parsed?.totals.cost_micro_usd, total);
  assert.equal(parsed?.totals.known_cost_micro_usd, total);
  assert.deepEqual(parsed?.by_provider_model.map(row => [providerDisplayName(row.provider), row.totals.cost_micro_usd]),
    Object.values(labels).map(name => [name, known]));
});

async function withRelayController(connectionState, reply, verify) {
  const { preferences } = await import(arkDataMock);
  const { rcp } = await import(nativeReminderMock);
  const pref = {};
  const contextKeys = ['removePreferencesFromCacheSync', 'getPreferencesSync'];
  const { util } = await import(nativeReminderMock);
  const generateRandomUUID = util.generateRandomUUID;
  const previous = contextKeys.map((key) => preferences[key]);
  const requests = [];
  const sqlite = new DatabaseSync(':memory:');
  const origin = 'https://relay.example.com';
  const context = { openDatabase: () => sqliteRdb(sqlite), config: { colorMode: 1 } };
  const connection = {
    connectionId: identity.installation_id, principalId: identity.principal_id, origin, scope: 'usage:read',
    state: connectionState, expiresAtUtc: identity.expires_at_utc
  };
  const me = { ...identity, expires_at_utc: '2027-01-02T00:00:00.000000000Z',
    label: 'HarmonyOS', revoked_at_utc: null, active_epoch: null, staging_epoch: null };
  let storedToken = connectionState ? JSON.stringify({ connectionId: connection.connectionId, token: bearer }) : '';
  util.generateRandomUUID = () => connection.connectionId;
  pref.getSync = () => storedToken;
  pref.putSync = (_key, value) => { storedToken = value; };
  pref.deleteSync = () => { storedToken = ''; };
  pref.flushSync = () => {};
  preferences.removePreferencesFromCacheSync = () => {};
  preferences.getPreferencesSync = () => pref;
  rcp.Request = class {
    constructor(url, method) { this.url = url; this.method = method; }
  };
  rcp.createSession = () => ({
    fetch: async ({ url, method }) => {
      const path = new URL(url).pathname;
      requests.push([method, path]);
      const [statusCode, body] = reply(path, me);
      return { statusCode, toString: () => JSON.stringify(body) };
    },
    close() {}
  });
  try {
    const store = new LedgerStore(context);
    if (connectionState) await store.saveRelayAttempt(connection);
    const updates = [];
    const controller = new LedgerController(context, (ledger, snapshot, _reminders, relay) => updates.push({ ledger, snapshot, relay }));
    await controller.refresh(RELAY_SYNC_SKIP);
    await verify(controller, requests, me, () => storedToken !== '', store, updates);
  } finally {
    for (const [index, key] of contextKeys.entries()) preferences[key] = previous[index];
    util.generateRandomUUID = generateRandomUUID;
    delete rcp.Request;
    delete rcp.createSession;
    sqlite.close();
  }
}

await checkAsync('a verifying Relay connection checks the principal and installation before refresh or weekly', async () => {
  for (const mismatch of [{ principal_id: 'other-reader' }, { installation_id: 'other-phone' }]) {
    await withRelayController('verifying', (_path, me) => [200, { ...me, ...mismatch }], async (controller, requests, _me, hasToken) => {
      assert.equal(await controller.syncRelayNow(true, undefined, true), null);
      assert.deepEqual(requests, [['GET', '/v1/me']]);
      assert.equal(controller.getRelayState().state, 'auth_required');
      assert.equal(hasToken(), false);
    });
  }
  for (const trigger of [false, true]) {
    await withRelayController('verifying', (path, me) => {
      if (path === '/v1/me') return [200, me];
      if (path === '/v1/usage/refresh') return [200, { status: 'offline', sources: [], server_time_utc: relayTime }];
      return [200, relayWeeklyWire];
    }, async (controller, requests, me) => {
      await controller.syncRelayNow(true, undefined, trigger);
      assert.deepEqual(requests, [['GET', '/v1/me'], ...(trigger ? [['POST', '/v1/usage/refresh']] : []), ['GET', '/v1/usage/weekly']]);
      assert.equal(controller.getRelayState().state, 'paired');
      assert.equal(controller.getRelayState().expiresAtUtc, me.expires_at_utc);
    });
  }
});

await checkAsync('only a missing refresh endpoint gets the passive notice after a successful weekly read', async () => {
  for (const status of [404, 503, 302, 200, 'network', 401]) {
    await withRelayController('paired', (path) => {
      if (path === '/v1/usage/weekly') return [200, relayWeeklyWire];
      if (status === 'network') throw new Error('connection timed out');
      return [status, { malformed: true }];
    }, async (controller, requests, _me, hasToken) => {
      const result = await controller.syncRelayNow(true, undefined, true);
      assert.deepEqual(requests, [['POST', '/v1/usage/refresh'], ...(status === 401 ? [] : [['GET', '/v1/usage/weekly']])]);
      const state = controller.getRelayState();
      if (status === 401) {
        assert.equal(result, null);
        assert.equal(state.state, 'auth_required');
        assert.equal(hasToken(), false);
        return;
      }
      assert.equal(state.weeklyCache.server_time_utc, relayTime);
      assert.equal(state.lastError, undefined);
      if (status === 404) assert.equal(result, null);
      else {
        assert.equal(result.status, 'trigger_error');
        assert.equal(relayRefreshStatusMessage(result), '触发电脑刷新失败，已显示 Relay 用量');
      }
    });
  }
});

check('Relay notices distinguish phone connection failures from stalled or empty uploads', () => {
  const weeklyCache = parseRelayWeekly(JSON.stringify(relayWeeklyWire), relayNow);
  assert(weeklyCache);
  const state = { state: 'paired', weeklyCache };
  assert.equal(relaySyncErrorMessage({ ...state, lastError: 'network' }), '无法连接 Relay 服务器，请检查网络');
  assert.equal(relaySyncErrorMessage({ ...state, state: 'auth_required' }), 'Relay 配对已失效，请在设置中重新配对');
  for (const lastError of ['http', 'redirect', 'schema']) assert.notEqual(relaySyncErrorMessage({ ...state, lastError }), '');
  assert.equal(relaySyncErrorMessage(state), '');
  assert.match(relaySourceNotice(state, 'Asia/Shanghai'), /电脑端最近未上传新数据.*2026-11-21/);
  assert.equal(relaySourceNotice({ ...state, weeklyCache: { ...state.weeklyCache, sources: [] } }, 'UTC'),
    '已连接 Relay，暂无电脑端上传数据');
});

check('Relay coverage preserves status flags, issue, and nullable UTC watermarks', () => {
  const payload = { from: coverageStart, to: relayTime, server_time_utc: relayTime, sources: [relaySource,
    { ...relaySource, source_id: 'idle', coverage_status: 'observed_zero', coverage_flags: ['observed_zero'], sync_issue: null },
    { ...relaySource, source_id: 'new', active_epoch: null, last_success_at_utc: null, last_attempt_at_utc: null,
      coverage_start_utc: null, coverage_end_utc: null, sync_issue: null }] };
  assert.deepEqual(parseRelayCoverage(JSON.stringify(payload)), payload);
  assert.equal(parseRelayCoverage(JSON.stringify({ ...payload, from: relayTime })), null);
  for (const change of [{ coverage_flags: ['unknown'] }, { sync_issue: 'arbitrary' },
    { last_success_at_utc: 0 }, { totals: weeklyRelayTotals }]) {
    assert.equal(parseRelayCoverage(JSON.stringify({ ...payload, sources: [{ ...relaySource, ...change }] })), null);
  }
});

check('Relay weekly keeps precise meters and nullable costs, admitting only valid seven-day quota rows', () => {
  const payload = { ...relayWeeklyWire, weekly_quota_snapshots: [
    weeklyQuota, { ...weeklyQuota, provider: 'cursor', stale: true },
    { ...weeklyQuota, window_minutes: 300 }, { ...weeklyQuota, window_minutes: 'five_hour' },
    { ...weeklyQuota, window: 'five_hour' }, { ...weeklyQuota, used_bps: 2.5 },
    { ...weeklyQuota, used_bps: -1 }, { ...weeklyQuota, used_bps: 10001 }, { ...weeklyQuota, used_bps: '5' },
    { ...weeklyQuota, stale: 1 }, null
  ] };
  const parsed = parseRelayWeekly(JSON.stringify(payload), relayNow - 600_000);
  assert.deepEqual(parsed.weekly_quota_snapshots, payload.weekly_quota_snapshots.slice(0, 2));
  assert.deepEqual(parsed.by_provider_model, relayWeeklyWire.by_provider_model);
  assert.deepEqual(parsed.totals, weeklyRelayTotals);
  assert.deepEqual(parsed.sources, relayWeeklyWire.sources);
  assert.equal(parsed.possible_duplicate, true);
  assert.equal(parsed.clockOffsetMs, 600_000);
  assert.equal(BigInt(parsed.totals.total_tokens), 90071992547409951n);
  assert.equal(formatRelayMicroUsd(parsed.totals.known_cost_micro_usd), 'US$ 9007199254740993.123456');
  assert.equal(formatRelayMicroUsd('0'), 'US$ 0.00');
  assert.equal(parseRelayWeekly(JSON.stringify({ ...payload, totals: {
    ...weeklyRelayTotals, known_cost_micro_usd: null, known_cost_count: '0'
  } })).totals.known_cost_micro_usd, null);
  for (const change of [{ days: 5 }, { from: relayTime }, { as_of_utc: '2026-11-25T08:00:00.123456788Z' },
    { from: '2026-11-18T08:00:00.123456788Z' }, { possible_duplicate: 1 }, { by_provider_model: [null] },
    { totals: { ...weeklyRelayTotals, total_tokens: Number(weeklyRelayTotals.total_tokens) } },
    { totals: { ...weeklyRelayTotals, cost_micro_usd: 0 } }, { bearer }]) {
    assert.equal(parseRelayWeekly(JSON.stringify({ ...relayWeeklyWire, ...change })), null);
  }
});

check('Relay quota labels omit redundant pool names without merging distinct pools', () => {
  const examples = [
    ['cursor', 'magpie_cursor', 'Cursor'], ['devin', 'magpie_devin', 'Devin'], ['codex', 'codex', 'Codex'],
    ['cursor', 'team', 'Cursor · team'], ['CuRsOr', 'GATEWAY_PRO', 'Cursor · pro'],
    ['cursor', 'gateway_weekly', 'Cursor'], ['cursor', 'magpie_primary', 'Cursor'], ['cursor', 'default', 'Cursor'],
    ['claude-code', 'gateway_Claude Code', 'Claude Code'], ['cursor', 'gateway_', 'Cursor']
  ];
  for (const [provider, pool, label] of examples) assert.equal(formatRelayQuotaPoolName(provider, pool), label);
  const pools = examples.slice(0, 4);
  const weekly = parseRelayWeekly(JSON.stringify({ ...relayWeeklyWire, weekly_quota_snapshots: pools.map(
    ([provider, pool_id]) => ({ ...weeklyQuota, provider, pool_id })) }), relayNow);
  assert(weekly);
  assert.deepEqual(buildRelayQuotaReadings(weekly, relayNow).map((row) => [row.subscriptionId, row.name]),
    pools.map(([provider, pool, label]) => [JSON.stringify([provider, 'account-1', pool]), label]));
});

check('Relay model labels shorten opaque hashes and preserve readable model names', () => {
  assert.equal(formatRelayModelName('model_19b05c1688381b4187af2f0d5f495436b48b1a10586e27cc450ef5e6040070dd'), '模型 #19b05c');
  assert.equal(formatRelayModelName('MODEL_ABCDEF0123456789'), '模型 #ABCDEF');
  for (const model of ['gpt-5.6', 'model_1234abcd', 'model_abcdef0123456789-preview']) {
    assert.equal(formatRelayModelName(model), model);
  }
});

check('Relay quota helpers key pools, preserve timestamps, and sort by assessed urgency', () => {
  const deviceNow = relayNow - 600_000;
  const wire = { ...relayWeeklyWire, weekly_quota_snapshots: [
    weeklyQuota, { ...weeklyQuota, provider: 'cursor', pool_id: 'pro', used_bps: 10000 },
    { ...weeklyQuota, provider: 'devin', stale: true, used_bps: 10 },
    { ...weeklyQuota, provider: 'kimi-code', resets_at_utc: relayTime, used_bps: 10 },
    { ...weeklyQuota, provider: 'claude-code', used_bps: 0 },
    { ...weeklyQuota, pool_id: 'short', window_minutes: 300 }
  ] };
  const weekly = parseRelayWeekly(JSON.stringify(wire), deviceNow);
  // Recheck the window at extraction even if callers bypass the wire parser.
  weekly.weekly_quota_snapshots.push({ ...weeklyQuota, window_minutes: 300 });
  const readings = buildRelayQuotaReadings(weekly, deviceNow);
  assert.equal(readings.length, 5);
  const codex = readings.find((row) => row.provider === 'codex' && row.accountRef === 'account-1' && row.poolId === 'default');
  assert.equal(codex.remainingFraction, 0.65);
  assert.equal(codex.windowStartUtc, '2026-11-21T08:00:00.987Z');
  assert.equal(codex.resetAtUtc, weeklyQuota.resets_at_utc);
  assert.equal(codex.observedAtUtc, weeklyQuota.source_as_of_utc);
  assert.equal(codex.clockOffsetMs, 600_000);
  assert.notEqual(assessQuota(codex, deviceNow).state, 'unknown');
  assert.notEqual(assessQuota(codex, deviceNow + 36 * 3_600_000).state, 'unknown');
  assert.equal(assessQuota(codex, deviceNow + 48 * 3_600_000).unknownReason, 'stale');
  assert.equal(assessQuota(readings.find((row) => row.name === 'Kimi Code'), deviceNow).unknownReason, 'reset_since_reading');
  assert.equal(assessQuota(readings.find((row) => row.name === 'Devin'), deviceNow).unknownReason, 'stale');
  const quotas = buildRelayWidgetQuotas(weekly, deviceNow);
  assert.deepEqual(quotas.map((row) => [row.name, row.state, row.remainingFraction]), [
    ['Cursor · pro', 'exhausted', 0], ['Codex', 'ok', 0.65], ['Claude Code', 'ok', 1],
    ['Devin', 'unknown', null], ['Kimi Code', 'unknown', null]
  ]);
  assert(quotas.every((row) => row.window === 'weekly'));
  const connected = { state: 'paired', weeklyCache: weekly };
  assert.deepEqual(relayConnectionQuotas(connected, deviceNow), quotas);
  for (const state of [{ ...connected, state: 'auth_required' }, { ...connected, lastError: 'network' }]) {
    assert(relayConnectionQuotas(state, deviceNow).every((row) => row.state === 'unknown' && row.remainingFraction === null));
  }
  assert.deepEqual(relayConnectionQuotas({ state: 'verifying' }, deviceNow), []);
});

check('Relay credentials and connection cache cannot enter serialized backups', () => {
  const bundle = webBackup(data, now);
  const input = { ...bundle, token: bearer, pair_code: pairCode, bearer_v1: { connectionId: 'local', token: bearer },
    relayState: { origin: 'https://relay.example.com', weeklyCache: relayWeeklyWire },
    subscriptions: [{ ...sub, pair_code: pairCode, token: bearer,
      notes: `Authorization: Bearer ${bearer}; pair_code=${pairCode}` }] };
  const serialized = serializeBackup(input);
  for (const secret of [bearer, pairCode, '"pair_code"', '"bearer_v1"', '"relayState"', '"weeklyCache"']) {
    assert(!serialized.includes(secret));
  }
});

check('inferCycleFromDates infers calendar year/month (including month-end clamp), week, and day cycles', () => {
  assert.deepEqual(inferCycleFromDates('2026-11-27', '2026-12-27'), { cycleUnit: 'month', cycleInterval: 1, anchorDay: 27 });
  assert.deepEqual(inferCycleFromDates('2026-01-31', '2026-02-28'), { cycleUnit: 'month', cycleInterval: 1, anchorDay: 31 });
  assert.deepEqual(inferCycleFromDates('2026-11-27', '2027-02-27'), { cycleUnit: 'month', cycleInterval: 3, anchorDay: 27 });
  assert.deepEqual(inferCycleFromDates('2026-11-27', '2027-11-27'), { cycleUnit: 'year', cycleInterval: 1, anchorDay: 27 });
  assert.deepEqual(inferCycleFromDates('2024-02-29', '2025-02-28'), { cycleUnit: 'year', cycleInterval: 1, anchorDay: 29 });
  assert.deepEqual(inferCycleFromDates('2026-11-27', '2026-12-04'), { cycleUnit: 'week', cycleInterval: 1, anchorDay: 4 });
  assert.deepEqual(inferCycleFromDates('2026-11-27', '2026-12-17'), { cycleUnit: 'day', cycleInterval: 20, anchorDay: 17 });
  assert.equal(inferCycleFromDates('2026-11-27', '2026-11-27'), null);
  assert.equal(inferCycleFromDates('2026-12-01', '2026-11-27'), null);
});

check('HiLog accepts covered timestamps across buffers and still reports new app faults', () => {
  const dir = mkdtempSync(join(tmpdir(), 'subpulse-hilog-'));
  try {
    const run = new DeviceRun('stub-device', dir, 'key');
    run.phase = 'initial-launch';
    const oldApp = { time: 100n, pid: '10', line: 'I SubPulse: shared timestamp' };
    const evictedSystem = { time: 100n, pid: '20', line: 'I AppGallery: installed' };
    const olderApp = { time: 99n, pid: '10', line: 'E SubPulse: old TypeError' };
    const newApp = { time: 101n, pid: '10', line: 'I SubPulse: ready' };
    run.advanceCursor([oldApp, evictedSystem]);
    const records = [...Array(997).fill(olderApp), oldApp, oldApp, newApp];
    const limits = [];
    run.readLogs = (_flags, limit) => {
      limits.push(limit);
      return { records: records.slice(-limit), livePids: ['10'] };
    };
    run.checkLogs();
    assert.deepEqual(limits, [1000]);
    assert.equal(run.cursor, 101n);
    assert.equal(readFileSync(join(dir, 'app-hilog.txt'), 'utf8'),
      '[initial-launch]\n' + oldApp.line + '\n' + newApp.line + '\n');

    // Coverage also holds when the oldest available record is exactly at the cursor.
    run.advanceCursor([{ ...evictedSystem, time: newApp.time }]);
    const fault = { time: 102n, pid: '10', line: 'E SubPulse: new TypeError' };
    const system = { time: 102n, pid: '20', line: 'I WMS: activity changed' };
    records.splice(0, records.length, newApp, ...Array(998).fill(system), fault);
    assert.throws(() => run.checkLogs(), /Runtime fault during initial-launch\nE SubPulse: new TypeError/);
    assert.deepEqual(limits, [1000, 1000]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

check('HiLog rejects a full maximum tail newer than the saved cursor', () => {
  const run = new DeviceRun('stub-device', '', 'key');
  run.advanceCursor([{ time: 100n, pid: '10', line: 'I SubPulse: prior checkpoint' }]);
  const limits = [];
  run.readLogs = (_flags, limit) => {
    limits.push(limit);
    return { records: Array(limit).fill({ time: 101n, pid: '20', line: 'I WMS: new entry' }), livePids: ['10'] };
  };
  assert.throws(() => run.checkLogs(), /HiLog cursor is no longer available during bootstrap; runtime coverage is incomplete/);
  assert.deepEqual(limits, [1000, 4000, 16000]);
  assert.equal(run.cursor, 100n);
});

await checkAsync('Tab navigation recovers the Today marker from retained scroll', async () => {
  const run = new DeviceRun('stub-device', '', 'key');
  const suffix = 'all-cards-overview';
  const actions = [];
  let active = 'subs';
  let atTop = false;
  run.dump = () => {
    const tabs = ['today', 'subs', 'usage', 'settings'].map((key, index) => ({ attributes: {
      id: 'floating-tab-' + key + (key === active ? '-active' : ''),
      bounds: `[${index * 100},900][${(index + 1) * 100},980]`
    } }));
    const marker = { attributes: { text: '未来 30 天预计扣款',
      bounds: atTop ? '[20,200][380,250]' : '[20,-100][380,-50]' } };
    run.latest = { nodes: flatten([...tabs, marker]), width: 400, height: 1000, statusBarBottom: 40 };
    return run.latest;
  };
  run.input = (action, x, y, endX, endY) => {
    actions.push(action);
    if (action === 'click') {
      assert.deepEqual([x, y], [50, 940]);
      active = 'today';
    } else {
      assert.equal(action, 'swipe');
      assert.equal(active, 'today');
      assert.equal(x, endX);
      assert(y < endY, 'Recovery must scroll toward the top');
      atTop = true;
    }
  };
  run.mark = (label) => {
    actions.push(label);
    assert.equal(active, 'today');
    assert(atTop, 'The marker must be visible before marking the step');
  };

  assert.equal(await run.tab('today', true, suffix), run.latest);
  assert.deepEqual(actions, ['click', 'click', 'swipe', suffix]);
});

check('Subscription card verification ignores the duplicate name above the two-column row', () => {
  const node = (type, children, attrs = {}) => ({ attributes: { type, ...attrs }, children });
  const text = (text, bounds) => node('Text', [], { text, bounds });
  const card = (name, x, hasCountdown = true) => node('Column', [
    node('Row', [node('Stack', [
      node('Canvas', [], { bounds: `[${x},1080][${x + 132},1212]` }),
      ...(hasCountdown ? [text('29', `[${x + 40},1100][${x + 90},1150]`)] : [])
    ])]),
    node('Row', [text(name, `[${x},1245][${x + 336},1294]`)])
  ], { clickable: 'true' });
  const summary = node('ListItem', [
    node('Column', [node('Row', [node('Column', [
      text('下次续费', '[800,420][1002,470]'),
      text('ChatGPT Plus', '[800,558][1002,597]')
    ])])])
  ]);
  const cardRow = (...cards) => node('ListItem', [node('Row', cards)]);
  const layout = (...rows) => ({
    width: 1320, height: 2232, statusBarBottom: 117,
    nodes: flatten(node('List', [summary, ...rows]))
  });
  const chatgpt = card('ChatGPT Plus', 99);
  const claude = card('Claude Pro', 726);
  verifySubscriptionCards(layout(cardRow(chatgpt, claude)));
  assert.throws(() => verifySubscriptionCards(layout(cardRow(claude))), /Both subscription card titles/);
  assert.throws(() => verifySubscriptionCards(layout(cardRow(chatgpt), cardRow(claude))), /not arranged in two columns/);
  assert.throws(() => verifySubscriptionCards(layout(cardRow(chatgpt, card('Claude Pro', 726, false)))),
    /Missing subscription countdown ring for Claude Pro/);
});

check('Four-phase UI resume checkpoints first save fixture dates in phase 2', () => {
  const dir = mkdtempSync(join(tmpdir(), 'subpulse-resume-'));
  try {
    const stateFile = join(dir, 'state.json');
    const target = 'stub-device';
    const fixture = { renewal: '2026-12-21', cancel: '2026-12-20' };
    assert.throws(() => readResumeFixture(stateFile, target, 2), /Cannot resume/);
    saveResumeState(stateFile, dir, { phase: 1, target });
    assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')), { phase: 1, target });
    assert.equal(readResumeFixture(stateFile, target, 2), undefined);
    assert.throws(() => readResumeFixture(stateFile, 'other-target', 2), /belongs to another target/);
    assert.throws(() => readResumeFixture(stateFile, target, 3), /last completed phase must be 2/);
    saveResumeState(stateFile, dir, { phase: 2, target });
    assert.throws(() => readResumeFixture(stateFile, target, 3), /Missing fixture renewal date/);
    saveResumeState(stateFile, dir, { phase: 2, target, fixture });
    assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')), { phase: 2, target, fixture });
    assert.deepEqual(readResumeFixture(stateFile, target, 3), fixture);
    assert.throws(() => readResumeFixture(stateFile, target, 2), /last completed phase must be 1/);
    assert.throws(() => readResumeFixture(stateFile, target, 4), /last completed phase must be 3/);
    saveResumeState(stateFile, dir, { phase: 3, target, fixture });
    assert.deepEqual(readResumeFixture(stateFile, target, 4), fixture);
    saveResumeState(stateFile, dir, { phase: 4, target, fixture });
    assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')), { phase: 4, target, fixture });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


check('native Tabs construct at the logical tab for toggle rebuilds and cold widget routes', () => {
  const source = readFileSync(resolve(app, 'entry/src/main/ets/pages/Index.ets'), 'utf8');
  assert.match(source, /Tabs\(\{[^}]+index: tabIndexOf\(this\.committedPage, usageEnabled\)\s*\}/);
  const tabs = source.slice(source.indexOf('  mainTabs('), source.indexOf('\n  build()'));
  assert.doesNotMatch(tabs, /\.onAppear\(|\.changeIndex\(/);
  assert.match(source, /if \(firstLoad && this\.launchNonce > 0\) \{\s*this\.committedPage = visiblePage\(tabKeyAt\(this\.launchTab, true\)/);
  assert.match(source, /this\.tabsController\.changeIndex\(tabIndexOf\(key, this\.showUsageTab\)\)/);
  for (const enabled of [false, true]) {
    for (const legacyIndex of [0, 1, 2, 3]) {
      const target = visiblePage(tabKeyAt(legacyIndex, true), enabled);
      assert.equal(tabKeyAt(tabIndexOf(target, enabled), enabled), target);
    }
  }
});

const { CATEGORIES, subscriptionDateIssue } = await core('validation');
const { CUSTOM_TEMPLATE, CUSTOM_RELAY_TEMPLATE, browseSubscriptionTemplates } = await core('templateBrowsing');
check('Editor dates require a later renewal and an inclusive cancel-by range for new subscriptions', () => {
  const start = '2028-02-29';
  const renewal = '2028-03-01';
  assert.equal(subscriptionDateIssue(renewal, '', start), '');
  assert.equal(subscriptionDateIssue(renewal, start, start), '');
  assert.equal(subscriptionDateIssue(renewal, renewal, start), '');
  assert.equal(subscriptionDateIssue(start, '', start), '下次续费日必须晚于开始日期');
  assert.equal(subscriptionDateIssue('2028-02-28', '', start), '下次续费日必须晚于开始日期');
  assert.equal(subscriptionDateIssue(renewal, '2028-02-28', start), '最后可取消日不能早于开始日期');
  assert.equal(subscriptionDateIssue(renewal, '2028-03-02', start), '最后可取消日不能晚于下次续费日');
  assert.match(subscriptionDateIssue('2027-02-29', '', start), /有效的下次续费日/);
  assert.match(subscriptionDateIssue(renewal, '2028-02-30', start), /有效的最后可取消日/);
  assert.match(subscriptionDateIssue(renewal, '', ''), /有效的开始日期/);
  assert.equal(subscriptionDateIssue(renewal, '2028-02-28'), '');
  assert.equal(subscriptionDateIssue(renewal, '2028-03-02'), '最后可取消日不能晚于下次续费日');
});

check('All 43 named presets resolve to non-empty 24×24 brand glyphs with valid SVG paths', () => {
  const nativeKeys = BRANDS.map(({ key }) => key);
  const upstreamKeys = new Set(webBrands.map(({ key }) => key));
  const matched = new Set();
  let presetCount = 0;
  for (const { key, name } of SUBSCRIPTION_TEMPLATES) {
    const brand = brandOf(name);
    if (key === CUSTOM_TEMPLATE.key || key === CUSTOM_RELAY_TEMPLATE.key) {
      assert.equal(brand, null, name);
      continue;
    }
    assert(brand, name);
    assert(BRAND_GLYPHS[brand.key]?.length > 0, name);
    matched.add(brand.key);
    presetCount++;
  }
  assert.equal(presetCount, 43);
  assert.deepEqual([...matched].sort(), nativeKeys.slice().sort());
  assert.deepEqual(Object.keys(BRAND_GLYPHS).sort(), nativeKeys.sort());
  for (const [key, glyph] of Object.entries(BRAND_GLYPHS)) {
    for (const { d } of glyph) assertGlyphPath(d, key, !upstreamKeys.has(key));
  }
});

check('45 curated presets retain legacy keys, valid categories and safe actions', () => {
  const keys = new Set(SUBSCRIPTION_TEMPLATES.map((row) => row.key));
  assert.equal(SUBSCRIPTION_TEMPLATES.length, 45);
  assert.equal(keys.size, SUBSCRIPTION_TEMPLATES.length);
  for (const legacy of ['claude-pro', 'claude-max', 'chatgpt-plus', 'chatgpt-pro', 'cursor-pro', 'gemini-ai-pro',
    'github-copilot', 'kimi-code', 'openrouter', 'deepseek-api', 'custom-relay', 'custom']) assert(keys.has(legacy));
  for (const row of SUBSCRIPTION_TEMPLATES) {
    assert(CATEGORIES.includes(row.category), row.key);
    if (row.cancelActionUrl) {
      assert(!/claude|anthropic/i.test(new URL(row.cancelActionUrl).hostname), row.key);
      assert(safeActionUrl(row.cancelActionUrl), row.key);
    }
    if (row.vendor === 'Anthropic') assert.equal(row.cancelActionUrl, null);
  }
  assert.equal(CUSTOM_TEMPLATE.key, 'custom');
  assert.equal(CUSTOM_RELAY_TEMPLATE.key, 'custom-relay');
  assert.equal(browseSubscriptionTemplates('').length, 43);
  assert.deepEqual(browseSubscriptionTemplates('   GITHUB pro  ').map((row) => row.key), ['github-copilot']);
  assert.deepEqual(browseSubscriptionTemplates('哔哩哔哩').map((row) => row.key), ['bilibili-premium']);
  assert.deepEqual(browseSubscriptionTemplates('no-such-template'), []);
  const editor = readFileSync(resolve(app, 'entry/src/main/ets/components/SubscriptionEditor.ets'), 'utf8');
  assert.match(editor, /Search\(\{ value: this\.query/);
  for (const template of ['CUSTOM_TEMPLATE', 'CUSTOM_RELAY_TEMPLATE']) {
    assert.ok(editor.includes('onClick(() => this.onPick(' + template + '))'));
  }
});

check('normal demo contains only priced usage while the explicit scenario retains unpriced samples', () => {
  const stamp = Date.parse(now);
  const normal = buildMockUsage('normal', stamp);
  assert(normal.items.every((item) => item.pricingStatus === 'priced' && item.estimatedCostMicroUsd > 0));
  assert(normal.items.some((item) => item.provider === 'Gemini' && item.estimatedCostMicroUsd === 1_700_000));
  assert(summarizeWeeklyUsage(normal.items, stamp).every((row) => row.knownCostMicroUsd > 0 && row.unpricedCount === 0));
  assert(buildMockUsage('unpriced', stamp).items.some((item) => item.estimatedCostMicroUsd === null));
});

await checkAsync('pairing publishes Usage with the saved Relay connection and only reads weekly usage', async () => {
  await withRelayController(null, (route, me) => {
    if (route === '/health') return [200, { ok: true, protocol: 'subpulse-v2', schema_version: 3, server_time_utc: relayTime }];
    if (route === '/v1/pair/redeem') return [201, { ...identity, token: bearer }];
    if (route === '/v1/me') return [200, me];
    assert.equal(route, '/v1/usage/weekly');
    return [200, relayWeeklyWire];
  }, async (controller, requests, _me, hasToken, store, updates) => {
    await controller.mutate((ledger) => { ledger.usageTabEnabled = false; });
    await controller.pairRelay('https://relay.example.com', pairCode);
    const pairing = updates.find((update) => update.relay?.state === 'verifying');
    assert.equal(pairing.ledger.usageTabEnabled, true);
    assert.equal(pairing.ledger.relayEndpoint, 'https://relay.example.com');
    assert.equal((await store.load()).usageTabEnabled, true);
    assert.equal((await store.loadRelayState()).state, 'paired');
    assert.equal(hasToken(), true);
    assert.deepEqual(requests, [['GET', '/health'], ['POST', '/v1/pair/redeem'], ['GET', '/v1/me'], ['GET', '/v1/usage/weekly']]);
    await controller.mutate((ledger) => { ledger.usageTabEnabled = false; });
    assert.equal((await store.load()).usageTabEnabled, false);
    assert.equal((await store.loadRelayState()).state, 'paired');
  });
});

check('coverage chooses one recent active source and handles empty, single and legacy source lists', () => {
  const newer = { ...relaySource, source_id: 'newer', last_success_at_utc: '2026-11-24T12:00:00Z' };
  const rebuilding = { ...newer, source_id: 'rebuilding', rebuilding: true, last_success_at_utc: relayTime };
  const noSuccess = { ...newer, source_id: 'no-success', active_epoch: null, last_success_at_utc: null };
  assert.equal(primaryRelaySource([]), undefined);
  assert.equal(primaryRelaySource([noSuccess]), noSuccess);
  assert.equal(primaryRelaySource([rebuilding, newer, noSuccess, relaySource]), newer);
  assert.equal(primaryRelaySource([noSuccess, rebuilding]), rebuilding);
  const usage = readFileSync(resolve(app, 'entry/src/main/ets/pages/Usage.ets'), 'utf8');
  assert.match(usage, /this\.liveSourceCoverage\(primaryRelaySource\(/);
  assert.doesNotMatch(usage, /ForEach\(this\.relayState\.weeklyCache\.sources/);
  assert.match(usage, /this\.liveSourceWarnings\(source\), count/);
  assert.equal(relayRefreshStatusMessage({ status: 'completed', sources: [{ status: 'completed' }, { status: 'timeout' }] }),
    '部分电脑已完成采集，已读取 Relay 用量');
});

check('quota dismissal identity keeps separate providers, accounts, pools, periods and connections', () => {
  const expired = { ...weeklyQuota, provider: 'custom:a', account_ref: 'b', pool_id: 'team', resets_at_utc: relayTime };
  const another = { ...expired, provider: 'custom', account_ref: 'a:b' };
  const active = { ...weeklyQuota, pool_id: 'active', used_bps: 10000 };
  const stale = { ...weeklyQuota, pool_id: 'stale', stale: true };
  const state = { connectionId: 'a', state: 'paired', weeklyCache: { ...relayWeeklyWire,
    weekly_quota_snapshots: [expired, another, active, stale] } };
  const all = relayConnectionQuotaViews(state, relayNow);
  assert.equal(all.length, 4);
  const ended = all.find((row) => row.provider === 'custom:a');
  assert.deepEqual([ended.accountRef, ended.poolId, ended.quota.resetAtUtc, ended.ended], ['b', 'team', relayTime, true]);
  assert.equal(all.find((row) => row.poolId === 'active').ended, false);
  assert.equal(all.find((row) => row.poolId === 'stale').ended, false);
  const keys = [ended.periodKey];
  assert.equal(relayConnectionQuotaViews(state, relayNow, keys).length, 3);
  assert.equal(relayConnectionQuotaViews({ ...state, connectionId: 'b' }, relayNow, keys).length, 4);
  assert.equal(relayConnectionQuotas(state, relayNow, keys).length, 3);
  state.weeklyCache.weekly_quota_snapshots.push({ ...expired, resets_at_utc: weeklyQuota.resets_at_utc });
  const renewed = relayConnectionQuotaViews(state, relayNow, keys).find((row) => row.provider === 'custom:a');
  assert.equal(renewed.ended, false);
  assert.notEqual(renewed.periodKey, ended.periodKey);
});

await checkAsync('dismissing an ended Relay period persists and updates widgets without removing ledger data', async () => {
  const wire = { ...relayWeeklyWire, weekly_quota_snapshots: [
    { ...weeklyQuota, pool_id: 'ended', resets_at_utc: relayTime },
    { ...weeklyQuota, pool_id: 'active', used_bps: 10000 }, { ...weeklyQuota, pool_id: 'stale', stale: true }
  ] };
  await withRelayController('paired', () => [200, wire], async (controller, _requests, _me, _hasToken, store) => {
    await controller.mutate((ledger) => {
      ledger.book = webBackup(data, now);
      ledger.widgetConfigs = [{ formId: 'keep', style: 'quota', subscriptionIds: null }];
    });
    await controller.syncRelayNow(true);
    const all = relayConnectionQuotaViews(controller.getRelayState(), Date.now());
    for (const pool of ['active', 'stale']) {
      await assert.rejects(controller.dismissQuota(all.find((row) => row.poolId === pool).periodKey, false), /额度周期/);
    }
    const ended = all.find((row) => row.poolId === 'ended');
    const before = await store.load();
    await controller.dismissQuota(ended.periodKey, false);
    await controller.dismissQuota(ended.periodKey, false);
    const after = await store.load();
    assert.deepEqual(after.dismissedQuotas, [ended.periodKey]);
    assert.deepEqual(after.book, before.book);
    assert.deepEqual(after.widgetConfigs, before.widgetConfigs);
    assert.equal((await store.readSnapshot()).snapshot.quotas.length, 2);
    await controller.disconnectRelay();
    assert.deepEqual((await store.load()).dismissedQuotas, []);
  });
  const form = formAbilitySource;
  assert.match(form, /relayConnectionQuotas\(relay, now, ledger\.dismissedQuotas\)/);
  const usage = readFileSync(resolve(app, 'entry/src/main/ets/pages/Usage.ets'), 'utf8');
  assert.match(usage, /if \(t\.ended\) \{\s*ListItem\(\)[\s\S]+?\.swipeAction\(\{ end: /);
});

check('a dismissed demo quota is filtered for its scenario and period in scoped widget snapshots', () => {
  const stamp = Date.parse(now);
  const codex = { ...sub, name: 'Codex' };
  const book = webBackup({ ...data, subscriptions: [codex] }, now);
  const [sample] = buildMockQuotas('stalled', [codex], stamp);
  assert.equal(assessQuota(sample, stamp).unknownReason, 'reset_since_reading');
  const key = JSON.stringify(['demo', 'stalled', codex.id, sample.window, sample.resetAtUtc]);
  assert.equal(buildLedgerSnapshot(book, 'stalled', stamp, 1, null, [codex.id], 'bars', [key]).quotas.length, 0);
  assert.equal(buildLedgerSnapshot(book, 'normal', stamp, 1, null, [codex.id], 'bars', [key]).quotas.length, 1);
  assert.equal(buildLedgerSnapshot(book, 'stalled', stamp + 8 * 86_400_000, 1, null, null, 'bars', [key]).quotas.length, 1);
});

const { isCustomIconFilename, sanitizeSubscriptionIcons } = await core('customIcon');
const { customIconUri } = await nativeModule('platform/CustomIconFiles');
const iconA = '16cb5a70-eade-4b2a-b60b-a6f92e95d031.png';
const iconB = '16cb5a70-eade-4b2a-b60b-a6f92e95d032.png';
const iconPending = '16cb5a70-eade-4b2a-b60b-a6f92e95d033.png';

check('icons use validated relative filenames and stay outside v1 backup and gallery permissions', () => {
  assert.equal(isCustomIconFilename(iconA), true);
  for (const bad of ['../' + iconA, '/custom-icons/' + iconA, iconA.toUpperCase(), 'file://media/photo',
    iconA + '/..', iconA + '.jpg', iconA + '\n']) {
    assert.equal(isCustomIconFilename(bad), false);
    assert.equal(customIconUri('/files', bad), '');
  }
  assert.equal(customIconUri('/files', iconA), 'file:///files/custom-icons/' + iconA);
  const files = [{ subscriptionId: sub.id, filename: iconA }];
  assert.deepEqual(sanitizeSubscriptionIcons(files, [sub]), files);
  assert.deepEqual(sanitizeSubscriptionIcons(files, [{ ...sub, deletedAtUtc: now }]), []);
  const backup = serializeBackup({ ...webBackup(data, now), subscriptionIcons: files, dismissedQuotas: ['local'] });
  for (const localValue of [iconA, 'subscriptionIcons', 'dismissedQuotas']) assert(!backup.includes(localValue));
  const source = (file) => readFileSync(resolve(app, 'entry/src/main/ets', file + '.ets'), 'utf8');
  const picker = source('platform/CustomIconPicker');
  assert.match(picker, /PhotoViewPicker\(\)\.select\(options\)/);
  assert.match(picker, /fileIo\.openSync\(uri, fileIo\.OpenMode\.READ_ONLY\)/);
  assert.match(picker, /bytes > MAX_BYTES[\s\S]+width \* height > MAX_PIXELS[\s\S]+desiredSize:[\s\S]+format: 'image\/png'/);
  assert.doesNotMatch(readFileSync(resolve(app, 'entry/src/main/module.json5'), 'utf8'),
    /ohos\.permission\.(?:READ_IMAGEVIDEO|WRITE_IMAGEVIDEO|READ_MEDIA|WRITE_MEDIA)/);
  assert.match(source('pages/Index'), /draft\.book = incoming\.bundle;\s*draft\.subscriptionIcons = \[\];/);
  assert.match(source('pages/Index'), /draft\.book\.subscriptions = \[\];\s*draft\.subscriptionIcons = \[\];/);
  assert.match(source('pages/Subs'),
    /if \(prev\.length > 0\) \{\s*SubscriptionIcon\(\{[^}]+imageUri: customIconUri\([^}]+tileSize: 24/);
  assert.match(source('pages/Today'),
    /SubscriptionIcon\(\{[^}]+imageUri: customIconUri\([^}]+tileSize: 40/);
  assert.match(source('pages/Index'), /Today\(\{[^}]+iconFiles: this\.value\.subscriptionIcons[^}]+filesDir:/);
  assert.match(source('pages/SubscriptionDetail'), /imageUri: this\.iconUri/);
});

check('decision and subscription lists refresh on icon-only or category-only changes', () => {
  const source = (file) => readFileSync(resolve(app, 'entry/src/main/ets/pages', file + '.ets'), 'utf8');
  const today = source('Today');
  const start = today.indexOf('  decisionSection() {');
  const decisions = today.slice(start, today.indexOf('if (this.model.decided.length > 0)', start));
  const decisionKey = decisions.match(/\}, \(e: DecisionQueueEntry\) => JSON\.stringify\(\[([^\]]+)\]/)?.[1] ?? '';
  assert.match(decisionKey, /this\.model\.decisionCategories\.get\(e\.subscriptionId\)/);
  assert.match(decisionKey, /subscriptionIconFile\(this\.iconFiles, e\.subscriptionId\)/);
  assert.match(decisionKey, /e\.cancelByKnown/);
  assert.match(decisions, /Row\(\{ space: 12 \}\) \{\s*SubscriptionIcon\(/);
  assert.match(decisions, /e\.cancelByKnown \? '' : '截止日未知 · '\}\$\{fmtDateShort\(e\.nextRenewalLocalDate, this\.model\.today\)\}续费/);

  const subs = source('Subs');
  assert.match(subs, /subKey\(sub: Subscription\): string \{\s*return JSON\.stringify\(\[sub\.id, sub\.updatedAtUtc, sub\.category, subscriptionIconFile\(this\.iconFiles, sub\.id\)\]/);
  assert.match(subs, /cardKey\(pair: Subscription\[\]\): string \{\s*return JSON\.stringify\(pair\.map\(\(sub\) => this\.subKey\(sub\)\)\)/);
  assert.match(subs, /\}, \(pair: Subscription\[\]\) => this\.cardKey\(pair\)\)/);
  assert.match(subs, /\}, \(sub: Subscription\) => `\$\{this\.subKey\(sub\)\}:\$\{this\.terms\.length\}`\)/);
});

check('SubscriptionIcon retries changed URIs and repaints the Canvas fallback', () => {
  const ui = readFileSync(resolve(app, 'entry/src/main/ets/components/Ui.ets'), 'utf8');
  const icon = ui.slice(ui.indexOf('export struct SubscriptionIcon'), ui.indexOf('export struct IconTile'));
  assert.match(icon, /@Prop @Watch\('onImageUriChange'\) imageUri: string/);
  const watch = icon.match(/onImageUriChange\(\): void \{([^}]+)\}/)?.[1] ?? '';
  assert.match(watch, /this\.painted = ''/);
  assert.match(watch, /this\.failedImageUri = ''/);
  assert.match(watch, /else this\.redraw\(\)/);
  assert.match(icon, /ForEach\(\[this\.imageUri\], \(uri: string\) => \{\s*Image\(uri\)[\s\S]+?\.onError\(\(\) => \{\s*if \(uri === this\.imageUri\) this\.failedImageUri = uri/);
  assert.match(icon, /}, \(uri: string\) => uri\)/);
  assert.match(icon, /Canvas\(this\.ctx\)[\s\S]+?\.onReady\(\(\) => \{\s*this\.ready = true;\s*this\.painted = '';\s*this\.redraw\(\)/);
});

await checkAsync('icon replacement, cancellation, deletion and startup collect only unreferenced files', async () => {
  const { fileIo } = await import(coreFileMock);
  const sqlite = new DatabaseSync(':memory:');
  const db = sqliteRdb(sqlite);
  const context = { filesDir: '/files', openDatabase: () => db, config: { colorMode: 1 } };
  const files = new Set([iconA, iconB, 'unrelated.txt']);
  const fileNames = () => [...files].sort();
  fileIo.listFileSync = (dir) => { assert.equal(dir, '/files/custom-icons'); return [...files]; };
  fileIo.unlinkSync = (file) => { files.delete(file.split('/').at(-1)); };
  const filename = async (store) => (await store.load()).subscriptionIcons[0]?.filename;
  const replaceWith = (name) => (ledger) => { ledger.subscriptionIcons = [{ subscriptionId: sub.id, filename: name }]; };
  try {
    const store = new LedgerStore(context);
    const fixture = freshLedger();
    fixture.book = webBackup(data, now);
    replaceWith(iconA)(fixture);
    await store.save(fixture, buildLedgerSnapshot(fixture.book, 'normal', Date.parse(now), 0, null, null), []);
    const controller = new LedgerController(context, () => {});
    await controller.refresh(RELAY_SYNC_SKIP);
    assert.deepEqual(fileNames(), [iconA, 'unrelated.txt']);
    files.add(iconPending);
    controller.discardIcon(iconPending);
    controller.discardIcon(iconA);
    assert.deepEqual(fileNames(), [iconA, 'unrelated.txt']);
    files.add(iconB);
    const execute = db.executeSql;
    db.executeSql = async (...args) => { throw new Error('write failed'); };
    await assert.rejects(controller.mutate(replaceWith(iconB)), /账本保存失败/);
    db.executeSql = execute;
    assert.equal(await filename(store), iconA);
    assert.deepEqual(fileNames(), [iconA, iconB, 'unrelated.txt']);
    await controller.mutate(replaceWith(iconB));
    assert.equal(await filename(store), iconB);
    assert.deepEqual(fileNames(), [iconB, 'unrelated.txt']);
    await controller.mutate((ledger) => { ledger.book.subscriptions[0].deletedAtUtc = now; });
    assert.equal(await filename(store), undefined);
    assert.deepEqual(fileNames(), ['unrelated.txt']);
  } finally {
    delete fileIo.listFileSync;
    delete fileIo.unlinkSync;
    sqlite.close();
  }
});

check('Recorded payments have no dedicated UI and round-trip through legacy backups', () => {
  const source = (file) => readFileSync(resolve(app, 'entry/src/main/ets', file + '.ets'), 'utf8');
  for (const page of ['SubscriptionDetail', 'Index', 'Today', 'Settings']) {
    const withoutClearDataCopy = source('pages/' + page).replace('汇率、实付及其附属记录和自定义图标', '');
    assert.doesNotMatch(withoutClearDataCopy, /实付/, page);
  }
  assert.doesNotMatch(source('pages/SubscriptionDetail'), /UnconfirmedCharge|PaymentEvent/);
  assert.doesNotMatch(source('pages/Index'), /editPayment|savePayment|paymentDraft|PaymentEditor/);
  assert.doesNotMatch(source('pages/Today'), /summarizeMonthPayments/);
  const payment = { id: 'payment-example', subscriptionId: sub.id, paidLocalDate: '2026-11-25',
    amountMinor: 1200, currency: 'USD', billingOccurrence: null, note: '', createdAtUtc: now };
  const backup = serializeBackup({ ...webBackup(data, now), payments: [payment] });
  assert.deepEqual(parseBackup(backup).bundle.payments, [payment]);
});

// Opt-in Relay calendar windows and live-usage display.
const { aggregateRelayByProvider, formatLiveCostCompact } = await core('relayParse');
const { offsetMinutesAt } = await core('timezone');
const { relayUsageWindow } = await import(pathToFileURL(resolve(app, 'entry/src/main/ets/platform/RelayClient.ets')).href);
const noRelayUsage = Object.fromEntries(Object.keys(weeklyRelayTotals).map((key) =>
  [key, key.endsWith('cost_micro_usd') ? null : '0']));

function relayCalendarWire(days, localToday = '2026-11-25') {
  const dayMs = 86_400_000;
  const today = Date.parse(localToday);
  const first = today - (days - 1) * dayMs;
  return {
    ...relayWeeklyWire, days, from: new Date(first - 480 * 60_000).toISOString(),
    daily: Array.from({ length: days }, (_, i) => ({
      date: new Date(first + i * dayMs).toISOString().slice(0, 10),
      totals: i === days - 1 ? weeklyRelayTotals : noRelayUsage
    }))
  };
}

check('Relay calendar parsing accepts all windows, explicit zero days and legacy caches', () => {
  for (const days of [1, 7, 30]) {
    const wire = relayCalendarWire(days);
    assert.deepEqual(parseRelayWeekly(JSON.stringify(wire), relayNow - 7), { ...wire, clockOffsetMs: 7 });
  }
  assert.deepEqual(parseRelayWeekly(JSON.stringify(relayWeeklyWire)), relayWeeklyWire);
  const today = relayCalendarWire(1);
  const midnight = { ...today, to: today.from, as_of_utc: today.from,
    daily: [{ date: today.daily[0].date, totals: noRelayUsage }], totals: noRelayUsage };
  assert.deepEqual(parseRelayWeekly(JSON.stringify(midnight)), midnight);
  const week = relayCalendarWire(7);
  for (const invalid of [
    { daily: null }, { daily: week.daily.slice(1) }, { daily: week.daily.slice().reverse() },
    { daily: [{ ...week.daily[0], date: '2026-11-31' }, ...week.daily.slice(1)] },
    { daily: [{ ...week.daily[0], totals: { ...noRelayUsage, total_tokens: -1 } }, ...week.daily.slice(1)] },
    { from: week.from.replace(':00.000Z', ':01.000Z') }
  ]) {
    assert.equal(parseRelayWeekly(JSON.stringify({ ...week, ...invalid })), null);
  }
});

check('Relay calendar parsing uses IANA day boundaries across both DST transitions', () => {
  for (const [date, from, to] of [
    ['2026-03-09', '2026-03-03T05:00:00.000Z', '2026-03-09T04:00:00.000Z'],
    ['2026-11-01', '2026-10-26T04:00:00.000Z', '2026-11-02T04:59:59.999Z'],
  ]) {
    const wire = { ...relayCalendarWire(7, date), from, to, as_of_utc: to };
    assert.equal(parseRelayWeekly(JSON.stringify(wire)), null);
    assert.deepEqual(parseRelayWeekly(JSON.stringify(wire), undefined, 'America/New_York'), wire);
    assert.equal(parseRelayWeekly(JSON.stringify(wire), undefined, 'Asia/Shanghai'), null);
    const wrongStart = { ...wire, from: new Date(Date.parse(from) + 3_600_000).toISOString() };
    assert.equal(parseRelayWeekly(JSON.stringify(wrongStart), undefined, 'America/New_York'), null);
    const next = new Date(Date.parse(to) + 86_400_000).toISOString();
    const wrongEnd = { ...wire, to: next, as_of_utc: next };
    assert.equal(parseRelayWeekly(JSON.stringify(wrongEnd), undefined, 'America/New_York'), null);
  }
  const skippedMidnight = { ...relayCalendarWire(1, '2026-03-08'), from: '2026-03-08T05:00:00.000Z',
    to: '2026-03-08T06:00:00.000Z', as_of_utc: '2026-03-08T06:00:00.000Z' };
  assert.deepEqual(parseRelayWeekly(JSON.stringify(skippedMidnight), undefined, 'America/Havana'), skippedMidnight);
});

check('live Relay providers merge model rows and preserve exact token and pricing sums', () => {
  const unpriced = { ...weeklyRelayTotals, event_count: '1', unpriced_count: '1', known_cost_count: '0',
    known_cost_micro_usd: null, total_tokens: '30' };
  const small = { ...unpriced, total_tokens: '15' };
  const groups = aggregateRelayByProvider([
    { provider: 'opencode', model: null, totals: small },
    { provider: 'claude-cage', model: 'unknown', totals: unpriced },
    { provider: 'codex', model: 'unknown', totals: weeklyRelayTotals },
    { provider: 'kimi-code', model: null, totals: small },
    { provider: 'codex', model: '03dd73', totals: unpriced },
    { provider: 'codex', model: 'gpt-5', totals: weeklyRelayTotals }
  ]);
  assert.deepEqual(groups.map(row => row.provider), ['Codex', 'Claude usage snapshot', 'Kimi Code', 'OpenCode']);
  assert.deepEqual(groups[0].totals, {
    total_tokens: '180143985094819932', event_count: '5', unpriced_count: '3',
    known_cost_micro_usd: '18014398509481986246912', cost_micro_usd: null
  });
  assert.equal(groups[1].totals.known_cost_micro_usd, null);
  assert.equal(formatLiveCostCompact(groups[1].totals), '未计价');
});

check('live Relay cost rounds half up to exactly two decimal places and distinguishes unknown and zero', () => {
  const partial = { known_cost_micro_usd: '260757966', cost_micro_usd: null, unpriced_count: '1' };
  assert.equal(formatLiveCostCompact(partial), '$260.76');
  assert.equal(formatLiveCostCompact({ ...partial, known_cost_micro_usd: '0' }), '$0.00');
  assert.equal(formatLiveCostCompact({ ...partial, known_cost_micro_usd: null }), '未计价');
  assert.equal(formatLiveCostCompact(noRelayUsage), '$0.00');
  assert.equal(formatLiveCostCompact({ ...partial, cost_micro_usd: '999999' }), '$1.00');
  assert.equal(formatLiveCostCompact({ ...partial, cost_micro_usd: '5000' }), '$0.01');
  assert.equal(formatLiveCostCompact({ ...partial, cost_micro_usd: '9007199254740993123456' }), '$9007199254740993.12');
});

check('Relay display-zone offsets are local minus UTC, including half-hour offsets and DST', () => {
  const winter = Date.parse('2026-12-02T12:00:00Z');
  assert.equal(offsetMinutesAt(winter, 'Asia/Shanghai'), 480);
  assert.equal(offsetMinutesAt(winter, 'Asia/Kolkata'), 330);
  assert.equal(offsetMinutesAt(winter, 'America/New_York'), -300);
  assert.equal(offsetMinutesAt(Date.parse('2026-07-02T12:00:00Z'), 'America/New_York'), -240);
});

await checkAsync('the scoped Relay client requests the chosen window with existing pairing auth', async () => {
  await withRelayController('paired', () => assert.fail('unexpected request during setup'), async (controller) => {
    const { rcp } = await import(nativeReminderMock);
    const requests = [];
    let response = relayCalendarWire(30);
    let oldRelay = false;
    rcp.Request = class {
      constructor(url, method, headers) { Object.assign(this, { url, method, headers }); }
    };
    rcp.createSession = () => ({
      fetch: async ({ url, method, headers }) => {
        requests.push({ url, method, authorization: headers.Authorization });
        if (oldRelay && new URL(url).searchParams.has('tz')) return { statusCode: 400 };
        return { statusCode: 200, toString: () => JSON.stringify(response) };
      },
      close() {}
    });
    const state = controller.getRelayState();
    assert.equal((await relayUsageWindow({}, state, 30, 'Asia/Shanghai')).daily.length, 30);
    const offsetUrl = 'https://relay.example.com/v1/usage/weekly?days=30&tz_offset_minutes=480';
    const zonedUrl = `${offsetUrl}&tz=Asia%2FShanghai`;
    assert.deepEqual(requests.at(-1), {
      url: zonedUrl,
      method: 'GET', authorization: `Bearer ${bearer}`
    });
    oldRelay = true;
    assert.equal((await relayUsageWindow({}, state, 30, 'Asia/Shanghai')).daily.length, 30);
    assert.deepEqual(requests.slice(-2).map(({ url }) => url), [zonedUrl, offsetUrl]);
    oldRelay = false;
    response = relayCalendarWire(7);
    await assert.rejects(relayUsageWindow({}, state, 30, 'Asia/Shanghai'), { category: 'schema' });
    const springMidnight = '2026-03-09T04:00:00.000Z';
    response = { ...relayCalendarWire(7, '2026-03-09'), from: '2026-03-03T05:00:00.000Z',
      to: springMidnight, as_of_utc: springMidnight };
    assert.equal((await relayUsageWindow({}, state, 7, 'America/New_York')).to, springMidnight);
    assert.match(requests.at(-1).url, /[?]days=7&tz_offset_minutes=-(240|300)&tz=America%2FNew_York$/);
    const requestCount = requests.length;
    await assert.rejects(relayUsageWindow({}, { ...state, state: 'verifying' }, 7, 'Asia/Shanghai'), { category: 'auth' });
    await assert.rejects(relayUsageWindow({}, { ...state, connectionId: 'different' }, 7, 'Asia/Shanghai'), { category: 'auth' });
    assert.equal(requests.length, requestCount);
  });
});

check('Store has exactly three tabs and refuses every first-use Usage guide entry', () => {
  assert.deepEqual(visibleTabKeys(true, false), ['today', 'subs', 'usage', 'settings']);
  assert.deepEqual(visibleTabKeys(true, true), ['today', 'subs', 'settings']);
  assert.deepEqual(visibleTabKeys(false, true), ['today', 'subs', 'settings']);
  assert.equal(visiblePage('usage', true, true), 'today');
  assert.equal(visiblePage('settings', true, true), 'settings');
  for (const source of ['toggle', 'usage', 'settings']) {
    for (const enabled of [true, false]) {
      assert.equal(shouldShowUsageGuide(source, enabled, false, false, true), false);
    }
  }
});

await checkAsync('Store browsing drops only four named presets and matching drops their four marks', async () => {
  const { browseSubscriptionTemplates, CUSTOM_TEMPLATE } = await core('templateBrowsing');
  const exclusions = [
    ['icloud-plus-50gb', 'iCloud', 'apple'],
    ['netflix-standard', 'Netflix', 'netflix'],
    ['youtube-premium', 'YouTube', 'youtube'],
    ['spotify-premium', 'Spotify', 'spotify']
  ];
  const defaults = browseSubscriptionTemplates('', false).map(({ key }) => key);
  const store = browseSubscriptionTemplates('', true).map(({ key }) => key);
  assert.equal(SUBSCRIPTION_TEMPLATES.length, 45);
  assert.equal(Object.keys(BRAND_GLYPHS).length, 39);
  assert.equal(CUSTOM_TEMPLATE.key, 'custom');
  assert.equal(defaults.length, 43);
  assert.deepEqual(defaults.filter((key) => !store.includes(key)).sort(), exclusions.map(([key]) => key).sort());
  for (const [preset, name, glyph] of exclusions) {
    assert.equal(browseSubscriptionTemplates(preset, true).length, 0);
    assert.equal(browseSubscriptionTemplates(preset, false)[0].key, preset);
    assert.equal(brandOf(name, true), null);
    assert.equal(brandOf(name, false)?.key, glyph);
    assert.ok(BRAND_GLYPHS[glyph]);
  }
  assert.equal(brandOf('ChatGPT Plus', true)?.key, brandOf('ChatGPT Plus', false)?.key);
});

await checkAsync('Offline reference FX provides both directions and cross rates for every listed currency', async () => {
  const { offlineReferenceRate } = await core('offlineFx');
  const { resolvedFxRate } = await core('money');
  const codes = ['CNY', 'USD', 'EUR', 'GBP', 'JPY', 'HKD', 'TWD', 'KRW', 'SGD', 'AUD', 'CAD'];
  for (const base of codes) {
    assert.equal(offlineReferenceRate(base, base), '1');
    for (const quote of codes) {
      const direct = Number(offlineReferenceRate(base, quote));
      const inverse = Number(offlineReferenceRate(quote, base));
      assert.ok(direct > 0 && Math.abs(direct * inverse - 1) < 1e-8);
    }
  }
  assert.equal(resolvedFxRate([], 'USD', 'CNY', undefined, true), '7.2');
  assert.equal(resolvedFxRate([], 'CAD', 'USD', undefined, true), '0.708333333333');
  assert.equal(resolvedFxRate([], 'USD', 'CNY', undefined, false), null);
  assert.equal(resolvedFxRate([], 'CHF', 'CNY', undefined, true), null);
  assert.equal(resolvedFxRate([], 'CNY', 'CHF', undefined, true), null);
});

await checkAsync('Dated manual FX always displaces the reference and edits preserve other rate history', async () => {
  const { updateManualFxRate } = await core('offlineFx');
  const { resolvedFxRate } = await core('money');
  const a = { baseCurrency: 'USD', quoteCurrency: 'CNY', rateDecimalStr: '6.8', effectiveDate: '2026-01-01', source: 'manual' };
  const b = { ...a, rateDecimalStr: '7.5', effectiveDate: '2026-12-01' };
  const c = { ...b, rateDecimalStr: '7.3' };
  const unrelated = { ...a, baseCurrency: 'CHF', rateDecimalStr: '8.2' };
  const rates = updateManualFxRate([a, unrelated], null, b);
  assert.deepEqual(rates, [a, unrelated, b]);
  assert.equal(resolvedFxRate(rates, 'USD', 'CNY', '2025-12-31', true), '7.2');
  assert.equal(resolvedFxRate(rates, 'USD', 'CNY', '2026-05-01', true), '6.8');
  assert.equal(resolvedFxRate(rates, 'USD', 'CNY', '2026-12-01', true), '7.5');
  assert.equal(resolvedFxRate(rates, 'CHF', 'CNY', '2026-12-01', true), '8.2');
  assert.deepEqual(updateManualFxRate(rates, b, c), [a, unrelated, c]);
  assert.deepEqual(updateManualFxRate(rates, null, c), [a, unrelated, c]);
  assert.deepEqual(updateManualFxRate(rates, b, null), [a, unrelated]);
  assert.equal(resolvedFxRate([{ ...a, rateDecimalStr: '0' }], 'USD', 'CNY', undefined, true), '7.2');
});

await checkAsync('Store card registry and preview keep only subscription styles', async () => {
  const { widgetPreviewStyles } = await core('widgetPreview');
  const { supportedWidgetStyle } = await core('widgetConfig');
  const base = resolve(app, 'entry/src/main/resources/base/profile');
  const defaults = JSON.parse(readFileSync(resolve(base, 'form_config.json'), 'utf8')).forms;
  const store = JSON.parse(readFileSync(resolve(base, 'form_config_store.json'), 'utf8')).forms;
  assert.deepEqual(widgetPreviewStyles(false), ['countdown', 'timeline', 'ledger', 'calendar', 'quota', 'summary']);
  assert.deepEqual(widgetPreviewStyles(true), ['countdown', 'timeline', 'ledger', 'calendar', 'summary']);
  assert.equal(supportedWidgetStyle('quota', false), 'quota');
  assert.equal(supportedWidgetStyle('quota', true), 'summary');
  assert.deepEqual(store.map(({ name }) => name), defaults.filter(({ name }) => name !== 'widget_quota').map(({ name }) => name));
  for (const [locale, appName] of [['base', 'Xuxi'], ['en_US', 'Xuxi'], ['zh_CN', '续汐']]) {
    const path = resolve(app, `entry/src/main/resources/${locale}/element/xuxi.json`);
    const labels = new Map(JSON.parse(readFileSync(path, 'utf8')).string.map(({ name, value }) => [name, value]));
    assert.equal(labels.get('app_name_store'), appName);
    for (const card of store) assert.ok(labels.get(card.displayName.replace('$string:', ''))?.startsWith(appName + ' · '));
  }
});

await checkAsync('With the Store build flag, conversions, actual navigation and widget snapshots are offline', async () => {
  const { setOffline } = await import(buildProfileMock);
  const { isKnownFormName, formNameForStyle } = await import('../entry/src/main/ets/platform/WidgetData.ets');
  const book = freshLedger().book;
  const at = Date.parse('2026-12-01T12:00:00Z');
  const relayQuota = [{ name: 'Remote-only quota' }];
  setOffline(true);
  try {
    assert.equal(tabIndexOf('usage', true), -1);
    assert.equal(tabKeyAt(2, true), 'settings');
    assert.equal(resolveUsageTabEnabled(true, true), false);
    assert.equal(isKnownFormName('widget_quota'), false);
    assert.equal(formNameForStyle('quota'), 'widget');
    assert.equal(buildLedgerSnapshot(book, 'normal', at, 0, relayQuota, null).quotas, undefined);
    const amount = [{ currency: 'USD', amountMinor: 100 }];
    assert.equal(convertTotals(amount, 'CNY', [], '2026-12-01').convertedMinor, 720);
    const manual = { baseCurrency: 'USD', quoteCurrency: 'CNY', rateDecimalStr: '7.35', effectiveDate: '2026-10-01', source: 'manual' };
    assert.equal(convertTotals(amount, 'CNY', [manual], '2026-12-01').convertedMinor, 735);
    assert.deepEqual(convertTotals(amount, 'CHF', [], '2026-12-01').missingCurrencies, ['USD']);
    assert.deepEqual(book.fxRates, []);
  } finally {
    setOffline(false);
  }
});

await checkAsync('Store FX and all Relay entry points refuse before transport creation or credential access', async () => {
  const { setOffline } = await import(buildProfileMock);
  const { requests, http } = await import(networkMock);
  const { rcp } = await import(nativeReminderMock);
  const { fetchFxRateForDate } = await import('../entry/src/main/ets/platform/FxFetcher.ets');
  const {
    RelayClientError, relayCoverage, relayHealth, relayMe, relayRedeem, relayTriggerRefresh, relayUsageWindow, relayWeekly
  } = await import('../entry/src/main/ets/platform/RelayClient.ets');
  const before = requests.length;
  const createHttp = http.createHttp;
  const createSession = rcp.createSession;
  const request = rcp.Request;
  let attempted = 0;
  function unavailable() { attempted++; throw new Error('offline transport invoked'); }
  http.createHttp = unavailable;
  rcp.createSession = unavailable;
  rcp.Request = unavailable;
  setOffline(true);
  try {
    assert.equal(await fetchFxRateForDate('USD', 'CNY', '2026-12-01', '2026-12-01'), null);
    const origin = 'https://relay.example.com';
    const token = 'x'.repeat(40);
    const refuses = (error) => error instanceof RelayClientError && error.category === 'network';
    for (const attempt of [
      () => relayHealth(origin), () => relayMe(origin, token), () => relayWeekly(origin, token),
      () => relayRedeem(origin, token, 'installation'), () => relayCoverage(origin, token),
      () => relayTriggerRefresh(origin, token),
      () => relayUsageWindow(null, { state: 'paired' }, 7, 'Asia/Shanghai')
    ]) await assert.rejects(attempt, refuses);
    assert.equal(attempted, 0);
    assert.equal(requests.length, before);
  } finally {
    setOffline(false);
    http.createHttp = createHttp;
    rcp.createSession = createSession;
    rcp.Request = request;
  }
});

await checkAsync('Calendar exports brand cancellations and renewals for the active edition', async () => {
  const { setOffline } = await import(buildProfileMock);
  const options = { subscriptions: [sub], terms: [term], nowUtc: now, todayLocalDate: '2026-11-25',
    maxRenewalsPerSubscription: 1 };
  const readCalendar = () => buildIcsCalendar(options).replace(/\r\n[ \t]/g, '');
  const defaults = readCalendar();
  assert.ok(defaults.includes('PRODID:-//SubPulse//Subscriptions//ZH\r\n'));
  assert.ok(defaults.includes('X-WR-CALNAME:SubPulse 订阅\r\n'));
  assert.equal((defaults.match(/由 SubPulse 导出/g) ?? []).length, 2);
  setOffline(true);
  try {
    const store = readCalendar();
    assert.ok(store.includes('PRODID:-//Xuxi//Subscription Reminders//ZH\r\n'));
    assert.ok(store.includes('X-WR-CALNAME:续汐 订阅提醒\r\n'));
    assert.equal((store.match(/由 续汐 导出/g) ?? []).length, 2);
    assert.ok(!store.includes('SubPulse'));
    const uidLines = (ics) => ics.split('\r\n').filter((line) => line.startsWith('UID:'));
    assert.deepEqual(uidLines(store), uidLines(defaults));
  } finally {
    setOffline(false);
  }
});

await checkAsync('Manual FX rejects excessive, invalid and currency-specific unsafe rates before saving', async () => {
  const { MAX_AMOUNT_MINOR, isSafeManualFxRate } = await core('money');
  for (const input of ['', '0', '0.000000', '-7.2', '1e3', '0.0000001', '1000000.000001', '10000000']) {
    assert.equal(isSafeManualFxRate(input, 'USD', 'CNY'), false, input);
  }
  assert.equal(isSafeManualFxRate('7.234567', 'USD', 'CNY'), true);
  assert.equal(isSafeManualFxRate('0.000001', 'USD', 'CNY'), true);
  assert.equal(isSafeManualFxRate('1000000', 'KWD', 'JPY'), true);
  assert.equal(isSafeManualFxRate('9008', 'USD', 'CNY'), false);
  assert.equal(isSafeManualFxRate('9.007199', 'JPY', 'KWD'), true);
  assert.equal(isSafeManualFxRate('9.007200', 'JPY', 'KWD'), false);
  assert.equal(convertMinor(MAX_AMOUNT_MINOR, 'JPY', 'KWD', '9.007199'), 9_007_199_000_000_000);
  assert.throws(() => convertMinor(MAX_AMOUNT_MINOR, 'JPY', 'KWD', '9.007200'), RangeError);
});

await checkAsync('Resetting manual FX restores reference conversion and preserves every other book field', async () => {
  const { resetManualFxRates } = await core('offlineFx');
  const { resolvedFxRate } = await core('money');
  const override = { baseCurrency: 'USD', quoteCurrency: 'CNY', rateDecimalStr: '7.35', effectiveDate: '2026-11-25', source: 'manual' };
  const untouched = { ...freshLedger().book, subscriptions: [sub], terms: [term] };
  const book = { ...untouched, fxRates: [override, { ...override, baseCurrency: 'CHF' }] };
  assert.equal(resolvedFxRate(book.fxRates, 'USD', 'CNY', '2026-11-25', true), '7.35');
  resetManualFxRates(book);
  assert.deepEqual(book, untouched);
  assert.equal(book.subscriptions, untouched.subscriptions);
  assert.equal(book.terms, untouched.terms);
  assert.equal(resolvedFxRate(book.fxRates, 'USD', 'CNY', '2026-11-25', true), '7.2');
  assert.equal(resolvedFxRate(book.fxRates, 'CHF', 'CNY', '2026-11-25', true), null);
  resetManualFxRates(book);
  assert.deepEqual(book, untouched);
});

const {
  OFFLINE_POLICY_VERSION, needsOfflinePrivacyConsent, hasAcceptedOfflinePrivacy, offlineLegalDocument
} = await import('../entry/src/main/ets/core/legalConsent.ets');

check('Store privacy gate requires the exact current policy version', () => {
  assert.equal(OFFLINE_POLICY_VERSION, '2026-12-03');
  for (const version of ['', '2026-12-02', '2026-12-04', ` ${OFFLINE_POLICY_VERSION}`]) {
    assert.equal(needsOfflinePrivacyConsent(version, true), true);
    assert.equal(hasAcceptedOfflinePrivacy(version, true), false);
  }
  assert.equal(needsOfflinePrivacyConsent(OFFLINE_POLICY_VERSION, true), false);
  assert.equal(hasAcceptedOfflinePrivacy(OFFLINE_POLICY_VERSION, true), true);
});

check('Default product bypasses the offline privacy gate for every consent state', () => {
  for (const version of ['', 'outdated', OFFLINE_POLICY_VERSION]) {
    assert.equal(needsOfflinePrivacyConsent(version, false), false);
    assert.equal(hasAcceptedOfflinePrivacy(version, false), true);
  }
});

check('Offline legal reader supplies all three local documents', () => {
  const agreement = offlineLegalDocument('agreement');
  const privacy = offlineLegalDocument('privacy');
  const licenses = offlineLegalDocument('licenses');
  assert.equal(agreement.title, '用户协议');
  assert.equal(privacy.title, '隐私声明');
  assert.equal(licenses.title, '第三方开源许可说明');
  assert.ok(agreement.sections.some(({ body }) => body.includes('预计扣款')));
  assert.ok(privacy.sections.some(({ body }) => body.includes('ohos.permission.INTERNET')));
  assert.ok(licenses.sections.some(({ body }) => body.includes('Copyright (c) 2023 LobeHub')));
});

process.stdout.write(`\n${vectorCount}/${expected} billing vectors and ${regressionCount} additional regression checks passed.\n`);
