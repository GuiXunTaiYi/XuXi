# CLAUDE.md — SubPulse (`ai-subpulse`) 开发与设计规范

你是 **SubPulse** 的首席产品设计师与前端/核心架构工程师。本项目是一款面向 AI 重度用户的**极简、克制、高质感**的移动端优先（Mobile-First Web / PWA）订阅管理与用量追踪应用。

> **范围约束**：请严格在当前仓库根目录（`ai-subpulse`）内工作，所有产品、数据与验收标准以本目录下的 `SPEC.md` 与 `spec/test-vectors/` 为唯一事实源。

---

## 1. 设计审美与交互铁律

1. **气质定位**：现代极简个人财务/效率工具（参考 Things 3、Linear、Apple Wallet 与冷静的瑞士排版美学），**严禁**廉价 AI 模板风（禁止紫粉渐变发光背景、无意义装饰徽章、过度玻璃拟态、花哨图标堆砌）。
2. **移动端优先视口**：
   - 主设计视口 `390×844`（手机单手操作优先），桌面端访问时优雅居中展示为拟真手机画布（并可一键切换全宽预览与“桌面小组件预览模式”）。
   - 同时完整支持 **浅色（Light）** 与 **深色（Dark）** 两套精调主题，所有数字严格使用等宽数字 `font-variant-numeric: tabular-nums`。
3. **Design Tokens 单一事实源**：
   - 所有色板、字体层级、圆角、阴影、间距与小组件尺寸必须沉淀到 `design/tokens.json`，并映射到 Tailwind / CSS Variables，确保视觉规范可审计、可被后续其他端无损复用。
4. **首屏信息克制**：
   - 首屏永远只突出三件事：**未来 30 天预计扣款**、**近期需要做决定的续费/取消截止项**、**用量概览（V2 Mock 卡片，显式标明覆盖状态）**。
   - **诚实原则**：没有已确认实付流水（`payment_events`）时，绝不显示“本月已花”；缺少汇率时不强行折算合计，直接分币种清晰列出。

---

## 2. 技术栈与目录结构

采用 pnpm/npm Workspace（Monorepo）分层解耦，确保核心逻辑与 UI 彻底分离：

```text
ai-subpulse/
├── CLAUDE.md                        # 本规范
├── SPEC.md                          # 产品、数据模型、账期算法与交互规格书
├── design/
│   └── tokens.json                  # 视觉 Design Tokens（颜色/字号/间距/圆角/卡片尺寸）
├── spec/
│   └── test-vectors/
│       └── billing-edge-cases.json  # Phase 0 自动化边界测试向量（必须 100% 通过）
├── packages/
│   └── core/                        # 纯 TypeScript 核心领域引擎（零 DOM / 零 Node 依赖）
└── apps/
    └── web/                         # React 19 + TypeScript + Vite + Tailwind CSS PWA
```

### 分层硬约束
- **`packages/core`**：
  - **纯 TypeScript（strict 模式）**，禁止依赖 DOM、Browser API、React 或 Node 专属模块（确保纯计算引擎可在任意 JS/TS 运行时无痛复用）。
  - 包含：日期/锚点/时区推算、取消截止日决策队列排序、多币种汇率换算（整数最小货币单位 `amountMinor`，防浮点漂移）、提醒排程期望计算、持久化小组件快照生成、版本化备份序列化/校验，以及 V2 Mock 覆盖状态与待认领用量归属计算。
  - 使用 **Vitest** 编写单元测试，必须 100% 跑通 `spec/test-vectors/billing-edge-cases.json` 中的全部边界用例。
- **`apps/web`**：
  - React + TypeScript + Vite + Tailwind CSS + Lucide 图标（简洁线性风格）。
  - **离线优先本地持久化**：使用 IndexedDB（或封装良好的异步存储层，降级 localStorage），所有读写走统一 Repository；提供 JSON 版本化备份导出与恢复（不含任何密钥/令牌）。
  - **V1 全部真实可用**：订阅完整 CRUD、常用 AI 服务模板（Claude / ChatGPT / Cursor / Gemini / OpenRouter / DeepSeek / 自定义）、取消截止日与决策状态切换、手动汇率管理、提醒排程状态预览、2×2 / 2×4 桌面小组件实时预览、JSON 导入导出。
  - **V2 用量看板（Mock 驱动）**：在独立 Tab 中完整呈现设计稿中的“多设备用量聚合 + 覆盖状态标签（同步停滞 / 已知缺口 / 已观测零用量 / 待认领 / 未计价）+ 待认领用量一键归属订阅”交互体验，数据由结构化 Mock Fixture 驱动并可一键切换场景。

---

## 3. 安全与数据工程底线

1. **金额与大整数精度**：订阅金额一律使用最小货币单位整数（`amountMinor`，如美分/分），绝不用浮点直接加减；涉及可能超过 JS 安全整数的 Token 总量在序列化协议中预留十进制字符串兼容。
2. **日期与时区隔离**：账单日期使用 `YYYY-MM-DD` 本地日期 + IANA `billingZone` + `anchorDay` + `monthEndPolicy`；看板“今日”使用独立 `displayZone`，切换展示时区不得修改账单归属日。
3. **无敏感信息泄露**：导出的备份文件与前端日志中绝不写入任何 API Key 或长期凭据；不在生产构建中暴露任意本地调试写接口。
4. **交付自检**：
   - 运行 `packages/core` 全部单测与 `billing-edge-cases.json` 校验通过；
   - 运行 `apps/web` 类型检查与生产构建通过，并在浏览器 390×844 移动端视口下核验浅色/深色主题与全部核心交互流程无报错、无溢出。
