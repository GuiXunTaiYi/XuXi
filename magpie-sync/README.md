# SubPulse Magpie 游标采集器

要求 Node.js 24+；运行时只用 Node 标准库与 `node:sqlite`。从自己确认的权威 Magpie 读游标，不扫 Magpie 数据目录、不接触 Prompt/本地工作路径、不读取或转发 Magpie 网关密钥。正式使用前确认设备和授权范围，企业设备不能默认把用量传到个人 Relay。逻辑账本只选择一个权威端：若通过 Remote Magpie 转发，选择实际接住请求的网关；不要同时登记其客户端副本，也不要登记同一历史同步库的多个副本。采集器过滤标有 `computer` 的已同步行和可识别的 `remote-magpie` 客户端路由；无可信镜像标记的自定义路由必须由操作者按拓扑隔离，不能假定能识别。

## 快速开始

在 `magpie-sync/` 中执行（Relay origin 按实际地址替换）：

```sh
node src/cli.ts init --relay https://relay.example.net --pair-code <code> --magpie http://127.0.0.1:3425 --device-label workstation
node src/cli.ts sync --once
node src/cli.ts doctor
node src/cli.ts accounts list
node src/cli.ts accounts map <raw_account> --alias work-plan
```

`--pair-code` 也可不写在命令行，从临时环境变量 `SUBPULSE_PAIR_CODE` 读取。使用新的短期 `usage:write:self` 配对码，不传长效凭据。两个 URL 都必须是 origin：HTTPS 或 HTTP 回环，不接受嵌入的账号、密码、路径、查询或重定向。默认读本机 Magpie 的回环 usage 接口。远程 Magpie 只在**不需要本采集器托管上游密钥**且有独立可信访问控制时使用；不要为了接入把 Magpie 直接公开到网络。预检实际解析首个游标页的结构、事件和字段，空页能验证信封但不能代替真实样本验收；HTTP 200 不是兼容证明。

配置和状态库默认在 Windows `%LOCALAPPDATA%\subpulse-magpie-sync` 或 Linux `${XDG_CONFIG_HOME:-$HOME/.config}/subpulse-magpie-sync`，可用 `SUBPULSE_SYNC_HOME` 指定另一私有路径（不能是 Git 仓库内）。Linux 拒绝非当前用户拥有或组/其他用户可访问的状态文件；Windows 首次创建状态目录时关闭 ACL 继承，仅允许当前用户与 SYSTEM，后续验证目录和 SQLite 辅助文件。不兼容的 ACL 直接拒绝，不回退到不安全目录。不要把 SQLite 直接上传作为诊断或放进普通同步盘，它包含本机账号映射和独立写 token。

`init` 先预检 Relay 协议与 Magpie 游标；本地持久化随机 token，Relay 原子消费配对码并仅保存哈希。若兑换提交但回包丢失，重跑相同配置会通过 `/v1/me` 找回绑定，不重复消费。不覆盖既有配置；相同配置已配对可省略 `--pair-code`。Windows Task Scheduler、用户级 Linux systemd timer/service、cron 的可复制命令由 `init` 输出，均使用初始化同一用户；安装一种即可。Windows 不要把任务配置成另一个用户，否则访问不到私有状态。Linux user timer 在退出登录后是否继续，取决于主机用户服务设置。间隔默认五分钟。

`accounts list` 只本机显示原名、随机 `account_ref` 和本机别名，不要复制进远程诊断。`accounts map` 可预先登记账号；未登记但有可信 `providerAccount` 的首次记录自动分配独立随机伪名。`--alias` 仅本机显示，不改历史伪名，不上传。账号缺失时用 `null`，不以会话创建者、`default`、主机名或路径猜账单账号。归属键的 `service_kind` 包含服务端标识，避免同一账号在不同服务上的计量混绑。

## 游标、重放与覆盖

- 适配器 `src/magpie.ts` 对应 Magpie 官方 cursor 契约 `GET /v1/magpie/usage/requests?cursor=…`（源代码 `internal/usageapi/feed.go` 和 `internal/usage/usage.go`）。识别 `t`、`seq`、`req`、`served`、`providerAccount` 及 `in`/`out`/`cache_*`，读取 `deleted` 与 `has_more`。正常计量使用拆分输入与缓存写，无损解析整数词法；不让推理子项重复计入输出。公开标识只通过小型白名单，自定义 provider/model/tier 以每安装的 HMAC 伪名表示；不上传显示名、会话 ID、上游 ID 或 Prompt。
- feed `cost` 可能按读取时目录重算，不能证明历史估值或实际支出；适配器默认 `unpriced`，不把显示值或 `priced:true` 固化。Relay 契约可接收带明确版本与定价时间的上报值。当前适配器兼容性以官方响应型与合成夹具验证；上线前仍需运行 `doctor` 并固定现场实际通过的 Magpie 版本。
- 每页的 `next_cursor`、随机账号映射、最小 DTO 与 outbox 同一 SQLite 事务落盘。先发积压队首，再继续取页；只有匹配 source/epoch/batch/hash 的提交回执才能清 outbox。一次最多取 200 页，`caught_up:false` 时下次续跑。单机任务租约防重入；中断后可安全重试，不能手工把游标推进到 ACK 之外。
- 收到 Magpie 410 `cursor_expired` / `cursor_reset` 后从 `cursor=start` 建立暂存代次；最后一页提交才切换，旧账和水位不提前消失。400 `cursor_filter_changed` / `cursor_invalid`、权限缩小等不被当作删除：先暂停/标缺口，人工核对是同一权威账本、不是范围意外缩小，才运行 `sync --once --confirm-feed-reset`。网络错误保留队列及状态。
- `doctor` 不改游标或队列，报告接口、凭据过期时间、RTT、服务端时钟偏移、落后/积压。偏移超过五分钟时上报缺口，不改写发生时间。覆盖开始是该代次首次健康追平时的观察点，不保证之前历史，也不意味着覆盖网页、未登记设备或所有供应商；没有足够证据时，空账单不等于零使用。

**撤销与迁移**：先停止旧定时任务并撤销其 Relay principal。要换成新采集器，保留旧的私有状态供人工对账，用新的私有目录和绑定同一 `source_id` 的配对码初始化，再重建切换；旧账不直接清空。新安装使用新的本地伪名，若需要保留原归属，先记录旧伪名（不透出原名）并重新审核绑定。不要从备份恢复旧 credential 或旧 cursor 来解锁已撤销/过期的身份。

**验证**：`corepack pnpm install --frozen-lockfile`、`corepack pnpm typecheck`、`corepack pnpm test`。集成测试从模拟 Magpie 的真实 HTTP 端口出发，调用采集器命令，再查询真实 SQLite Relay。它不会部署服务器或修改本机已安装 Magpie。
