# SubPulse CLI 用量采集器

用 Node.js 24 直接运行 TypeScript，使用内置 `node:sqlite`。运行采集器无需安装 npm 包。默认采集 Claude usage snapshot、Codex CLI 和 Kimi Code CLI，按需通过 `--sources` 加入标准 Claude Code。

## 配对、预览与同步

在此目录下运行。请让 Relay 管理员签发一枚 `usage:write:self` 配对码，交给这个独立的电脑采集源。Relay 使用 HTTPS，环回地址开发环境可用 HTTP。

```powershell
node src/cli.ts init --relay https://relay.example.com --pair-code "<一次性配对码>" --device-label "Desktop"
node src/cli.ts scan --dry-run
node src/cli.ts sync --once
node src/cli.ts daemon --interval-minutes 30
node src/cli.ts doctor
```

已配对的桌面采集器可以切换到 CC Switch，并保留 Claude usage snapshot：

```powershell
node src/cli.ts switch-sources --sources "cc-switch,claude-cage"
```

此命令在原 Relay 来源上重建用量快照，最终批次提交后生效。若中途退出，运行
`node src/cli.ts sync --once` 或由守护进程继续。CC Switch 数据库暂不可用时，重建等待恢复，Relay 继续展示上一版快照。

启用 `cc-switch` 后，Codex、Kimi Code、Antigravity、OpenCode、DSH 和 ZCode 的 token 与参考费用直接从
`~/.cc-switch/cc-switch.db` 的用量记录读取。可用 `SUBPULSE_CC_SWITCH_DB` 指定其他数据库路径。
已报告的正数美元金额按最近的微美元转换。零、负数及无效金额视为未计价。Codex 的 7 天配额和网关配额照常采集。
增量扫描回看最近水位之前的 5 分钟，并按事件内容去重。

启用标准 Claude Code 时，在 `init` 加上 `--sources claude-cage,codex,kimi-code,claude-code`。只采集单一来源时可用 `--sources codex`。也可从 `SUBPULSE_CLI_PAIR_CODE` 传入一次性配对码，以免把它写进命令行历史。Relay 的设备标签对工作区可见，建议使用设备别名。

- `init` 在兑换前保存本地生成的写入凭据与 installation ID。兑换响应丢失后，按相同配置重跑 `init` 可通过 `/v1/me` 恢复。配对码不会写入数据库。首次配对使用新的 Relay 来源。凭据有效期由 Relay 决定，`doctor` 会显示到期时间。
- `scan --dry-run` 只在本地运行，以只读方式打开 SQLite。它显示本次检查点之后发现的唯一记录数和计量汇总，另外预览待发送事件与 outbox 样本。`weekly_usage` 按来源汇总截至当前的近 7 天，包含本地已同步记录和本次新增记录。`cost_micro_usd` 为 `null` 时可查看已计价小计和未计价数。`weekly_quota_snapshots` 预览最新 Codex 周额度采样。Cage 是日快照，每次都会重新读快照并比较已入队版本。
- `sync --once` 先重放未获确认的批次，再扫描和排队。首次以快照激活 Relay epoch，后续按同一 epoch 发送增量。检查点、事件版本与 outbox 一起提交。批次哈希及四项回执标识校验成功后才移除对应队列项。
- `daemon` 等待手机在「今日」或「用量」页下拉后发起采集，默认每 30 分钟兜底采集一次。每次成功同步后重新计时，等待期间关闭本地数据库。可通过 `--interval-minutes` 设置 1 到 1440 分钟。
- `doctor` 检查日志路径、Relay 协议连通性、独立凭据、时钟偏移和队列长度。两端时差显著超过五分钟时暂停同步。文件缺失、正在写入的末行和可识别的读取缺口会反映在状态里。

用户状态默认位于 Windows 的 `%LOCALAPPDATA%\subpulse-cli-usage-sync` 或 Linux 的 `${XDG_CONFIG_HOME:-$HOME/.config}/subpulse-cli-usage-sync`。可用 `SUBPULSE_CLI_SYNC_HOME` 指定仓库外的目录。Windows 状态目录只授予当前用户和 SYSTEM 权限，POSIX 的状态目录与文件须为当前用户所有，权限分别为 `0700` 和 `0600` 或更严格。

`init` 输出守护进程的注册命令。Windows 将 `windows_schtasks_powershell` 整段粘贴到 PowerShell，在登录的用户下执行。任务在该用户登录时启动。Linux 将 service 存为 `~/.config/systemd/user/subpulse-cli-usage.service`，再运行输出的启用命令。迁移旧 Linux 配置时，可停用旧的 `subpulse-cli-usage.timer` 并移除先前添加的两条 cron 计划。调度使用当前 Node 和脚本的绝对路径。

## 计量和隐私

| 来源 | 读取范围 | 计量规则 |
| --- | --- | --- |
| Claude usage snapshot | `~/.claude-cage/token-usage.json` | 用快照时区定位日界。日期、模型、来源、客户端决定事件 ID，后续增长以更高版本替换。 |
| Codex CLI | `~/.codex/sessions/**/*.jsonl` | 读取增量 token_count，按累计计数及轮次去重。缺少累计计数时，同一轮内相同计量按重发处理，因此这一情形下两个恰好同量的调用可能合并。缺少 ordinal 时使用完整行序号。旧日志缺省的 reasoning 标志按输出已含 reasoning 处理。 |
| Kimi Code CLI | `~/.kimi-code/sessions/**/wire.jsonl` | 按相对路径哈希、字节偏移和记录时间确定事件。 |
| Claude Code | `~/.claude/projects/**/*.jsonl` | 按 requestId 和 message.id 组合生成事件，缺失其中一项时使用另一项。重复和流式增长归入同一个事件。 |

JSONL 检查点保留在完整换行的位置。请保持历史日志的相对路径稳定，路径和偏移参与 Codex、Kimi 的事件标识。各 CLI 独立计量，同时开启可观察到同一次调用的两个适配器时，可能跨来源重复统计。

读取日志时使用操作系统的只读打开方式。路径检查拒绝黑名单、符号链接、目录联接和多硬链接文件。上传前会再次验证精确字段白名单及哈希。上报数据包括计数、时间、固定计量枚举、事件哈希、Relay 来源 ID，以及已知模型枚举或安装范围内的模型伪名。用量事件的账户字段为空。日志内容、Prompt、路径、会话标题、凭据和邮箱原名均不进入事件。

Codex 周额度读取默认额度池的 `token_count` 行的 `payload.rate_limits.secondary`（10080 分钟），支持仅包含额度的日志行。只输出整数万分比、采样和重置时间、固定的额度池与匿名账户标识。现有 Codex 安装共用工作区内的 `codex-unidentified` 快照槽位，适用于同一个 Codex 账户在多台设备上的采集。此槽位无法区分同一工作区内的不同 Codex 账户。同步只在识别到更新的内容时发送快照，需先将 Relay 迁移到 schema v2。

## 定价

将随附的 `pricing.json` 模板复制到用户状态目录后编辑。默认表为空。模型键使用 CLI 的原始模型名，以便在本地匹配。值为**每百万 token 的微美元整数费率**，用十进制字符串填写。下面是演示费率。

```json
{
  "version": "my-rates-v1",
  "models": {
    "gpt-5": {
      "input_uncached": "1250000",
      "cache_read": "125000",
      "cache_write_5m": "1250000",
      "output_tokens": "10000000",
      "reasoning_tokens": "10000000"
    }
  }
}
```

缺少模型或该事件涉及的费率时，事件使用 `unpriced` 和空金额。上游未提供缓存写入时长时，写入计数归入 `cache_write_5m`。更新本地表后，下次同步也会对已有检查点重新计价，成本是按该表估算的用量价格。POSIX 编辑后保持权限为 `0600`，Windows 保持继承状态目录的 ACL。

## 开发验证

```text
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
```

测试依赖只用于开发。套件在本目录下创建合成临时目录，以真实的 `relay/` HTTP 服务接收请求，并测试回执丢失后的原批次重放。运行测试无需配置生产 Relay 或真实 CLI 日志。
