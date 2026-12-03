# SubPulse (`ai-subpulse`) — V1 产品与核心规格书

> **版本**：v1.0（Phase 0 契约 + V1 完整交互参考实现 + V2 Mock 看板）  
> **目标**：打造一款面向 AI 重度用户的极简订阅与用量伴侣应用。第一阶段优先打磨出高审美移动端交互界面、纯 TypeScript 核心领域引擎与全套边界测试向量。

---

## 1. 核心产品价值与信息架构

### 1.1 首屏优先回答的三个问题
1. **未来 30 天预计要付多少钱？**
   - 按原币或用户配置的手动汇率折算为主币种展示；
   - 缺汇率时不强行置零合计，必须清晰列出未换算原币明细；
   - 未记录实付流水时，标签严格写为**「未来 30 天预计扣款」**，不虚标「本月已花」。
2. **最近哪些订阅需要我做决定（留 or 退）？**
   - 优先围绕**最后可取消日（`cancelByLocalDate`）**排序展示决策队列；
   - 未填写截止日时明确显示「截止日未知」，不自动猜测；
   - 每项提供一键切换决策状态：`undecided`（待决定）/ `keep`（继续留用）/ `cancel_planned`（计划取消）/ `cancel_confirmed`（已确认取消），并可直达退订入口链接（`cancelActionUrl`）。
3. **我的 AI 用量数据可信吗？（V2 Mock 展示）**
   - 展示多台桌面设备通过网关汇总的已观测 Token 与 API 等价估值，并与订阅费对比展示**「已观测用量估值 / 同期订阅费」**；
   - 显式展示每个数据源的覆盖状态，绝不把“同步中断或未覆盖网页端”伪装成“0 消耗”，也不在覆盖不足时盲目建议退订。

### 1.2 页面导航（底部 4 Tab，单手直达）

| Tab | 名称 | 核心内容 |
| :--- | :--- | :--- |
| **Tab 1** | **概览（Today）** | 未来 30 天预计扣款主卡（含缺汇率提示） + 决策队列（即将到达取消截止日/续费日的项目） + 桌面小组件实时预览入口 |
| **Tab 2** | **订阅（Subs）** | 全部订阅列表（按状态/分类筛选、搜索；按「显示样式 → 订阅」为单列列表 + 周期进度条，或两列卡片 + 周期圆环；订阅图标按名称显示主流 AI 服务标志，未识别时为分类图标） + 一键新增（含主流 AI 模板与自定义） + 订阅详情抽屉（价格版本、取消日、决策状态、提醒排程状态、退订链接） |
| **Tab 3** | **用量（Usage · Mock）** | V2 交互预演：场景切换器（正常多设备 / 同步停滞 / 含待认领用量 / 含未计价模型） + 多设备用量汇总 + 覆盖状态徽章 + 「待认领用量」一键归属订阅并预览近 4 周统计变化 |
| **Tab 4** | **设置（Settings）** | 主币种与展示时区（`displayZone`） + 手动汇率表管理 + 主题切换（浅色/深色/跟随系统） + 显示样式（二级面板：一键全部长条 / 全部卡片，或概览、订阅、用量、桌面小组件各自设置；本机偏好 `layouts`，旧存档的单一 `quotaLayout` 自动初始化四项，不进备份） + 桌面小组件实验室（2×2 / 2×4 快照预览与过期状态演示） + JSON 备份导出/恢复 + 示例数据重置 |

---

## 2. 核心领域数据模型（TypeScript 契约）

所有字段语义为跨端唯一规范，全部在 `packages/core` 中定义与校验：

### 2.1 订阅与条款
```ts
export type SubscriptionCategory = 'chat' | 'coding' | 'api_credit' | 'infra' | 'other';
export type SubscriptionStatus = 'active' | 'paused' | 'canceled';
export type CycleUnit = 'day' | 'week' | 'month' | 'year';
export type MonthEndPolicy = 'clamp_to_month_end'; // 短月截断至月末，下月回归 anchorDay
export type DecisionState = 'undecided' | 'keep' | 'cancel_planned' | 'cancel_confirmed';

export interface SubscriptionTerm {
  id: string;
  subscriptionId: string;
  effectiveFromLocalDate: string; // YYYY-MM-DD
  amountMinor: number;            // 最小货币单位整数(如 cent/分)，非负安全整数
  currency: string;               // ISO 4217，如 'USD' | 'CNY' | 'EUR' | 'JPY'
  cycleUnit: CycleUnit;
  cycleInterval: number;          // 正整数，如 1 表示每月/每年，3 表示每季
}

export interface Subscription {
  id: string;                     // UUID v7
  name: string;
  category: SubscriptionCategory;
  status: SubscriptionStatus;
  billingZone: string;            // IANA 时区，如 'America/Los_Angeles' | 'Asia/Shanghai'
  anchorDay: number;              // 1..31，月/年周期的锚定日
  monthEndPolicy: MonthEndPolicy;
  nextRenewalLocalDate: string;   // YYYY-MM-DD
  renewalAtUtc?: string | null;   // 已知精确扣款时刻才填，未知绝不填午夜
  cancelByLocalDate?: string | null;
  cancelActionUrl?: string | null;
  decisionState: DecisionState;
  autoRenew: boolean;
  remindOffsetsDays: number[];    // 如 [3, 1]，提前提醒天数
  notes: string;
  createdAtUtc: string;
  updatedAtUtc: string;
  deletedAtUtc?: string | null;   // 软删除标记
}
```

### 2.2 汇率、提醒对账与小组件快照
```ts
export interface FxRate {
  baseCurrency: string;           // 如 'USD'
  quoteCurrency: string;          // 如 'CNY'
  rateDecimalStr: string;         // 十进制字符串如 '7.25'，避免浮点精度误差
  effectiveDate: string;          // YYYY-MM-DD
  source: 'manual';
}

export type ReminderStatus = 'pending' | 'scheduled' | 'degraded' | 'failed' | 'canceled';

export interface ReminderSchedule {
  id: string;                     // 唯一键: `${subscriptionId}:${billingOccurrence}:${offsetDays}`
  subscriptionId: string;
  billingOccurrence: string;      // 对应的到期/取消基准日 YYYY-MM-DD
  targetKind: 'cancel_by' | 'renewal';
  offsetDays: number;
  desiredRevision: number;
  fireAtUtc: string;
  backend: 'native_reminder' | 'calendar_fallback' | 'in_app_queue';
  systemId?: string | null;
  status: ReminderStatus;
  lastError?: string | null;
}

export interface WidgetSnapshot {
  snapshotRev: number;
  asOfUtc: string;
  displayZone: string;
  nextDueLocalDate?: string | null;
  nextDueName?: string | null;
  upcoming30dTotals: Array<{ currency: string; amountMinor: number }>;
  convertedTotal?: { currency: string; amountMinor: number; complete: boolean } | null;
  pendingDecisionsCount: number;
  stale: boolean;                 // 超过展示日界线或缓存过期时显式标为 true
}
```

### 2.3 V2 用量看板与覆盖状态（V1 阶段由 Mock Fixture 驱动）
```ts
export type CoverageStatus =
  | 'healthy'
  | 'sync_stalled'      // 同步停滞
  | 'known_gap'         // 已知数据缺口
  | 'observed_zero'     // 已观测但无用量
  | 'unassigned_usage'  // 有用量待认领
  | 'unpriced_usage';   // 有用量但未计价

export interface SourceCoverage {
  sourceId: string;
  deviceLabel: string;            // 如 "公司电脑" / "家里台式机"
  lastSuccessAtUtc: string;
  coverageStartUtc: string;
  coverageEndUtc: string;
  status: CoverageStatus;
  statusDetail: string;
}

export interface UsageAllocationItem {
  id: string;
  provider: string;
  accountRef: string;             // 伪名账号标识，不含明文邮箱
  deviceLabels: string[];
  servedModel: string;
  inputUncached: number;
  cacheRead: number;
  cacheWrite: number;
  outputTokens: number;
  reasoningTokens: number;
  estimatedCostMicroUsd?: number | null; // null 表示未计价，绝不默认为 0
  pricingStatus: 'priced' | 'unpriced' | 'upstream_reported';
  assignedSubscriptionId?: string | null; // null 表示“待认领用量”
  periodLabel: string;
}
```

### 2.4 版本化备份包（导出与恢复）
```ts
export interface BackupBundle {
  schemaVersion: 1;
  exportedAtUtc: string;
  displayCurrency: string;
  displayZone: string;
  subscriptions: Subscription[];
  terms: SubscriptionTerm[];
  fxRates: FxRate[];
  // 严禁包含任何令牌、API Key 或敏感凭据
}
```

---

## 3. 核心业务规则（`packages/core` 必须严格实现）

1. **周期递推与锚点回归**：
   - `month` / `year` 周期推进必须基于 `anchorDay` 而非上次截断后的日期：
     - 例：`anchorDay = 31`，`2026-01-31` + 1 月 → `2026-02-28`；再 + 1 月 → `2026-03-31`（不能漂移成 28 号）。
     - 闰年示例：`anchorDay = 31`，`2028-01-31` + 1 月 → `2028-02-29`；再 + 1 月 → `2028-03-31`。
     - 闰日年付：`anchorDay = 29`，`2028-02-29` + 1 年 → `2029-02-28`；继续年付到 `2032` → `2032-02-29`。
2. **时区与账期区间 `[startUtc, endUtc)`**：
   - 按订阅的 `billingZone` 计算本地日期 `00:00:00` 对应的精确 UTC 瞬时（必须正确处理非整点时区如 `Asia/Kolkata` UTC+05:30，以及北美/欧洲夏令时 DST 跳变日，确保 23 小时/25 小时日不偏移日期）。
   - 看板“今日”仅由 `displayZone` 决定；用户修改 `displayZone` 不改变任何订阅的 `nextRenewalLocalDate` 或 `billingZone`。
3. **未来 30 天预计扣款与汇率缺失处理**：
   - 统计窗口为 `[todayInDisplayZone, todayInDisplayZone + 30 days]` 内所有 `status === 'active'` 且 `autoRenew === true` 的有效到期事件（一个周付/双周付订阅在 30 天内可能命中多次，需全部计入）。
   - 汇率换算使用定点数整数运算（解析 `rateDecimalStr`，四舍五入至目标币种最小单位）；若存在任何原币缺失到主币种的汇率，返回 `complete: false` 并同时列出 `unconvertedTotals`，**严禁**将缺失汇率项当作 `0` 混入总计。
4. **提醒基准与决策队列排序**：
   - 优先按 `cancelByLocalDate` 距今剩余天数升序排列；未填 `cancelByLocalDate` 的项目在卡片上显式标「截止日未知」并按 `nextRenewalLocalDate` 排序。
   - `decisionState === 'cancel_confirmed'` 或 `status !== 'active'` 的项目不再生成新的未来续费提醒。

---

## 4. 视觉与交互体验要求

1. **主流 AI 预设模板（一键填充）**：
   - 内置至少 8 个常用 AI 订阅模板：Claude Pro / Max、ChatGPT Plus / Pro、Cursor Pro、Gemini AI Pro、GitHub Copilot、OpenRouter（按量备忘）、DeepSeek API、自定义中转站。
2. **桌面小组件实验室（Widget Lab）**：
   - 在设置或概览页中提供可交互的 **2×2 小卡** 与 **2×4 宽卡** 真机比例预览，支持一键模拟“数据过期（stale）”状态，直观验证卡片展示绝对日期、`asOf` 更新时间与过期提示，不把昨日数据伪装成今日。
   - 用户可自定义多个小组件（最多 8 个，按手机桌面网格排列）：每个各选样式、尺寸（2×1 / 2×2 / 2×4）与统计哪些订阅，可排序、编辑、删除；只统计部分订阅的小组件使用独立快照。额度类小组件随额度网关每次刷新而更新；其 2×2 / 2×4 跟随「设置 → 显示样式 → 桌面小组件」画进度条或圆环（未知读数只画虚线空环，不画弧），2×1 始终只显示最紧一项的百分比与进度条。
   - 每个小组件对读屏软件给出一句文字摘要：与画面相同的金额、日期、订阅名与额度（数量与该尺寸显示的相当），附“截至”时间，快照过期时先说“数据已过期”；同样只取自快照。
3. **待认领用量交互（V2 Mock Tab）**：
   - 用户点击某条“待认领用量”并选择归属到某条订阅后，页面实时预览“归属后近 4 周的估值与覆盖率变化”，点击确认后即时更新视图状态。

---

## 5. 验收清单

- [ ] `design/tokens.json` 完整覆盖 Light/Dark 语义色、排版、间距、圆角与小组件尺寸，并被 `apps/web` 实际消费；
- [ ] `packages/core` 零外部运行时依赖，通过 Vitest 100% 跑通 `spec/test-vectors/billing-edge-cases.json`；
- [ ] `apps/web` 完成全部 4 个 Tab + 新增/编辑抽屉 + 备份导入导出 + 浅色/深色主题 + 390×844 移动端视口自适应；
- [ ] TypeScript 严格模式类型检查零报错，`vite build` 生产构建零报错。
