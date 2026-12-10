# Codexhost 扩展设计：Magpie Manager（magpie-manager）

> 状态：已全部实现并上线（v1.1.2，M1+M2+M3 完成）——评审决议见 §11
> 目标：在 codexhost 中管理本机 Magpie 网关——监控、配置、服务控制、安装/卸载/更新，一站式。

---

## 1. 背景与目标

本机 Magpie 是一个 Go 编写的 AI agent 模型网关（v0.1.5807）：

- 二进制：`~/.local/bin/magpie`
- 运行：systemd **user** service `magpie.service`（`magpie serve`，网关绑 `127.0.0.1:3425`）
- 配置：`~/.config/magpie/`（providers / routing / logins / quotas…，带 `.lock` 文件）
- 托管 20+ 个 agent 的模型配置（Claude Code / Codex / Pi / Kimi Code / OpenClaw…）

本扩展要解决：在 codexhost 界面里**不开终端**完成 Magpie 的日常管理——
看状态、看额度、切模型、切 profile、重启服务、装/卸/更新。

## 2. 能力基线（已实测验证，设计依据）

| 通道 | 内容 | 备注 |
|---|---|---|
| HTTP `GET 127.0.0.1:3425/` | 网关健康信息（version / pid / apis / serves） | 无鉴权，JSON ✅ |
| HTTP `/v1/magpie/quotas` | 各 provider 配额窗口（plan、credits、resetsAt） | JSON ✅ |
| HTTP `/v1/magpie/usage` | 用量汇总（calls / tokens / cost / credits / TTFT） | JSON ✅，支持周期 |
| HTTP `/v1/magpie/usage/requests` | 逐请求明细 | JSON，用于明细表 |
| HTTP `/v1/magpie/statusline` | 一行状态摘要 | 文本 ✅ |
| HTTP `/v1/magpie/accounts` `/route` `/trace` | 账号 / 路由 / 追踪 | 备用数据源 |
| CLI `magpie ls` | 各 agent 当前模型与配置文件路径 | **纯文本表格，无 --json**（实测被当 agent 名拒绝）→ 需容错解析 |
| CLI `magpie models <agent>` | 某 agent 可选模型及原因 | 文本；`magpie models --json` 无效 |
| CLI `magpie <agent> <model>` | 切换 agent 模型（magpie 自带备份回滚） | 变更类 |
| CLI `magpie save/use/profiles/rm` | profile 快照与切换 | 变更类 |
| CLI `magpie provider test <id>` | provider 连通性测试 | 变更类（发起真实请求） |
| CLI `magpie update [check]` | 自更新（check 只查询；更新会重启网关，最长等 10min 排空在飞请求） | 高危 |
| CLI `magpie uninstall [--yes] [--keep-data]` | 官方卸载：断开全部 agent 并还原其原配置 | 高危 |
| 官方安装脚本 | `curl -fsSL https://usemagpie.ai/install.sh | sh`（Linux 装 `~/.local/bin`，自动选桌面/终端构建，SHA-256 校验） | 已确认可用 ✅ |
| systemctl --user | magpie.service start/stop/restart/status | 无 root ✅ |
| journalctl --user -u magpie.service | 服务日志 | ✅ |

**设计原则：能用 HTTP 端点的绝不用 CLI 解析；CLI 只用于 HTTP 覆盖不到的变更操作与安装/卸载。绝不直读/直写 `~/.config/magpie/*.json`**（有 `.lock` 与格式漂移风险）。

## 3. 架构

```
magpie-manager/
├── manifest.json          # manifestVersion 2，照 script-runner 模式
├── assets/                # icon / preview
├── backend/index.mjs      # Node 单例后端，全部 RPC
├── page/index.mjs+css     # 全功能扩展页面（Tab 布局）
├── web/index.mjs+css      # Web 首页 composer-dock 注入状态卡片
├── widget/index.mjs+css   # 主窗口挂件：状态胶囊 + 快速下拉
└── shared/
    ├── format.mjs         # token/cost/credits 格式化（前后端共用）
    └── confirm.mjs        # 危险操作确认组件（双层确认）
```

数据流：UI（page/web/widget）→ `api.backend.invoke(rpc, args)` → backend →
（fetch 网关 3425 | spawn magpie CLI | spawn systemctl/journalctl）→ 返回结构化结果。

后端轮询不做：由 UI 按自身节奏拉（widget 15s / page 5s），backend 只做请求合并与缓存。

## 4. Backend RPC 设计

### 4.1 只读（MVP，无确认）

| RPC | 实现 | 返回 |
|---|---|---|
| `getStatus` | 并发：GET `/`（version/pid/apis）+ `systemctl --user is-active/show magpie.service`（active、uptime、主 PID） | `{gateway:{version,pid,up}, service:{active,uptimeMs,unit}}`；网关不通时 `gateway:null`，服务照报 |
| `getAgents` | `magpie ls` 文本解析（列宽不定的分隔符表：agent 名白名单来自 CLI 报错中已知 agent 列表 + 行首列）；容错：解析失败返回原始行 | `{agents:[{id,name,model,effort,configPath,connected}]}` |
| `getQuotas` | GET `/v1/magpie/quotas` | 原样透传（`{data:[{provider,plan,windows:[…]}]}`） |
| `getUsage` | GET `/v1/magpie/usage`（参数 `period`: today/7d/30d） | 汇总 + 关键率（错误率、缓存命中率） |
| `getStatusline` | GET `/v1/magpie/statusline` | `{line}` |
| `getLogs` | `journalctl --user -u magpie.service -n N --no-pager -o short-iso`，内存 ring buffer（上限 500 行，seq 递增） | `{lines:[{seq,ts,text}], nextSeq}` 增量拉取 |
| `getProfiles` | `magpie profiles` | `{profiles:[name]}` |
| `getModels` | `magpie models <agent>` 解析可选模型列表 | `{models:[{id,name,provider,reason}]}` |

缓存策略：`getStatus/getQuotas/getUsage` 结果在内存缓存 5s，防止 page+widget+web 三处同时打。

降级：任一数据源失败不整体失败——返回 `{ok:true, partial:true, degraded:[...]}`，UI 显示"最后已知状态"（backend 内存保留最近一次成功快照，网关 down 时尤其重要）。

### 4.2 变更类（V1，需 confirm）

| RPC | 实现 | 确认要求 |
|---|---|---|
| `setAgentModel` | `magpie <agent> <model>`；`agent` 必须 ∈ getAgents 返回的 id 列表，`model` 必须 `provider/model` 格式（正则 `^[a-z0-9][a-z0-9._-]*/[a-z0-9][a-z0-9._/-]{0,127}$`） | UI 弹确认框（显示 agent 与目标模型）+ `confirm:true` 参数 |
| `disconnectAgent` | `magpie <agent> disconnect`（移除 magpie 注入并还原该 agent 原配置）；`agent` 白名单同上 | 确认框（明示该 agent 将还原为 magpie 接管前的模型设置） |
| `saveProfile` | `magpie save <name>`；name 校验 `^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$` | 确认框（快照将覆盖同名） |
| `applyProfile` | `magpie use <name>`；name 必须 ∈ getProfiles | 确认框（明示会改写所有 agent 配置文件） |
| `deleteProfile` | `magpie rm <name>` | 确认框 |
| `testProvider` | `magpie provider test <id>`（超时 30s，发起真实计费请求） | 确认框（提示会发一次真实请求） |

### 4.3 高危（V2，强确认 + 流式输出）

| RPC | 实现 | 确认要求 |
|---|---|---|
| `serviceAction` | `systemctl --user {start\|stop\|restart} magpie.service`；仅这三个动作白名单；restart 返回前等待 `is-active` 稳定 | UI 双层确认；stop 需勾选"我知道这会断开所有走 magpie 的模型请求" |
| `updateCheck` | `magpie update check`（超时 60s） | 无 |
| `updateRun` | `magpie update`（流式输出到 ring buffer；默认不加 `--force`，排空在飞请求） | 确认框明示"将重启网关，在飞请求等待最长 10 分钟" |
| `install` | ① GET `https://usemagpie.ai/install.sh` 下载到 `ctx.dataDir/install.sh`；② UI 展示脚本头部摘要+SHA 校验说明；③ `sh install.sh [--gui\|--tui]` 流式输出；④ 完成后探测 `~/.local/bin/magpie` 与服务状态。**同时承担全新安装与重装**（已装时 UI 先展示当前版本并明示覆盖行为——评审决议）；支持 `--tui`/`--gui` 透传 | 确认框 + 显示将执行的命令原文 |
| `uninstall` | `magpie uninstall [--keep-data]`（加 `--yes` 跳过其交互提示） | **最强确认**：输入框须键入 `uninstall` 四词之一才可提交；UI 红色警告"所有 agent 的模型配置将被还原" |

**卸载特有警告（本机实测）**：当前 Pi 正通过 `magpie/workbuddy/glm-5.3-flash` 出流量——卸载 magpie 会立刻断掉正在使用 magpie 网关的 agent（包括 codexhost 里跑着的会话）。uninstall 确认页需动态检测并点名列出当前连着 magpie 的 agent。

### 4.4 Backend 通用约束

- spawn 一律白名单参数校验，无 shell 拼接（install.sh 例外：下载内容落盘后 `sh <file>`，URL 固定不可配）。
- 长任务（install/update/uninstall）带任务 id，复用 script-runner 的 ring-buffer 输出模式（`getTaskOutput {taskId, fromSeq}` 增量拉取），UI 显示实时终端。
- 所有 CLI 默认超时 15s（test 30s / install·update·uninstall 15min，超时杀进程树并报错）。
- 日志与任务输出单行截断 4KB，总量 ring buffer 500 行。
- 返回给 UI 的所有内容过滤 secret 模式（`(?i)auth|key|token|secret|cookie|session|password` 行打码）——provider 列表、日志都可能含 key。

## 5. UI 设计

### 5.1 Widget（主窗口挂件）

状态胶囊：`● Magpie v0.1.58 · 46% credits`（绿=服务 active 且网关通 / 黄=服务 active 网关不通 / 红=服务 inactive / 灰=未安装）。
点击弹出下拉（两级：先选 agent，再选模型）：

```
服务      active · 3d 9h          [重启] [停止]
额度      WorkBuddy Total 46%     resets 12-31
今日      12 calls · $0.03 · 0 err
——
[切换模型 ▸]              （子菜单：agent 列表（按 getAgents）▸ 二级子菜单：
                            该 agent 的 getModels 前 10 个 + 自定义输入）
[打开 Magpie 面板]        （跳转扩展页）
```

切模型入口为**任意 agent**（评审决议）：下拉第一级列出全部已连接 agent（带当前模型名），
第二级为该 agent 可选模型（getModels）+ 自定义 `provider/model` 输入框。

### 5.2 Web 首页注入（composer-dock）

一条紧凑状态条：`● magpie · credits 46% · 3d 调用 3344 · err 0.06%`，点击进扩展页。15s 轮询，失败静默收缩为小圆点。

### 5.3 扩展页（全功能面板，Tab）

| Tab | 内容 |
|---|---|
| **概览** | 服务状态卡（版本/uptime/PID/重启按钮）、statusline、**usage 摘要卡（默认今日，可切 7d/30d）**（calls/cost/errors/tokens 迷你图）、额度窗口进度条列表（remaining%、resetsAt） |
| **Agents** | 表格：agent 名 / 当前模型 / effort / 配置文件路径；行内操作：切模型（下拉 + 搜索框，getModels 数据）、断开（`magpie <agent> disconnect`，确认框，保留——评审决议） |
| **额度与用量** | quotas 全量窗口卡 + usage/requests 明细表（最近 50 条：时间/agent/model/tokens/cost/延迟） |
| **Profiles** | 现有 profile 卡片：应用（确认）/重命名/删除；顶部"保存当前为 profile" |
| **Providers** | `magpie providers` 解析列表（host、签名状态、服务哪些 agent）；行内"测试连通"（testProvider） |
| **服务与日志** | 服务控制按钮组（**start / stop / restart 全量提供——评审决议保留 stop**，stop 确认框明示"将断开所有走 magpie 的模型请求"）+ journalctl 实时日志流（自动滚底、暂停、关键字过滤） |
| **安装·更新·卸载** | 四区布局：① **安装/重装**（未安装→全新安装；已安装→重装：检测已装版本并明示"重装将再次执行官方脚本覆盖 `~/.local/bin/magpie`"，gui/tui 模式可选）；② **升级**（当前版本 vs `magpie update check` 结果，一键升级 + 日志流——日常升级走这里，不重装）；③ 危险区（卸载，红色，输入 `uninstall` 确认，`--keep-data` 勾选，动态列出受影响 agent） |

## 6. manifest 要点

- `id: "magpie-manager"`，categories: `["tools", "infrastructure"]`
- settingsSchema：
  - `gatewayUrl`（string，默认 `http://127.0.0.1:3425`）
  - `magpieBin`（string，默认 `~/.local/bin/magpie`，仅允许 HOME 内路径）
  - `pollSeconds`（number，默认 15，5–120）
  - `confirmDangerous`（boolean，默认 true——关闭后 V2 操作仍保留双层确认，此项只简化 V1）
- page / web / widget / backend 四入口全挂。

## 7. 持久化与状态

- `ctx.dataDir/last-known.json`：最近一次成功的 status/quotas/usage 快照（网关 down 时 UI 展示）。
- `ctx.dataDir/install.sh`：仅安装流程临时文件，用后删除。
- 任务 ring buffer 仅内存，不落盘（codexhost 重启即清，符合工具类扩展惯例）。

## 8. 风险与对策

| 风险 | 对策 |
|---|---|
| `magpie ls`/`models` 无 JSON 输出，文本格式随版本变 | 解析器独立模块 + 单元测试钉住样本；解析失败降级返回原始文本行，UI 显示"原始输出"折叠块，不阻塞其他 Tab |
| magpie 迭代快，HTTP 端点可能增删 | 所有 HTTP 调用包 try + 端点探测（根 `/` 的 `apis` 数组先查再调），未提供则该卡片显示"此版本不支持" |
| 卸载/停止会断正在跑的模型请求（**Pi 当前就挂在 magpie 上**） | 危险区动态检测受影响 agent 并点名；uninstall 要求输入确认词 |
| install.sh 在缺 GTK/WebKit 的机器上可能触发 sudo apt（需要密码、交互） | 后端流式透传输出；检测输出含 sudo 提示时 UI 提示"去终端手动完成依赖安装"，安装 RPC 可中断 |
| 更新重启网关最长 10 分钟排空 | updateRun 确认框明示；期间 UI 自动切"更新中"态并轮询服务状态 |
| CLI 输出/日志含 provider key | 后端统一 secret 打码后再返回 UI |

## 9. 里程碑

| 阶段 | 内容 | 预估 |
|---|---|---|
| **M1（MVP）** | manifest + backend 只读 RPC（status/agents/quotas/usage/statusline/logs/profiles/models）+ page 全只读 Tab + widget 胶囊 + web 状态条 | 1 天 |
| **M2（V1）** | setAgentModel / profiles CRUD / provider test + Agents、Profiles、Providers Tab 交互 + confirm 组件 | 0.5–1 天 |
| **M3（V2）** | serviceAction / updateCheck·updateRun / install / uninstall + 安装卸载 Tab + 任务流式输出 | 1 天 |
| **收尾** | 单测（CLI 解析器 + 参数校验 + secret 打码）、真机验收、打包 zip → publish/ | 0.5 天 |

验收标准（每个里程碑）：backend RPC 可独立驱动（curl 语义级自测脚本）；UI 全部操作无 shell 注入面；危险操作均有确认且文案点名后果。

## 11. 评审决议（2026-12-10，全部通过）

| # | 问题 | 决议 |
|---|---|---|
| 1 | 切模型入口粒度 | **widget 支持任意 agent 切换**（两级下拉：agent → 模型），Agents 表格行内下拉保留 |
| 2 | usage 周期默认值 | **今日**（概览卡与 widget 均默认今日，可切 7d/30d） |
| 3 | install 场景 | **同时支持全新安装、重装、升级**：重装走 install 脚本（已装时明示覆盖），日常升级走 `magpie update`，gui/tui 可选 |
| 4 | stop 服务 | **保留**，与 start/restart 并列，stop 确认框明示断流后果 |
| 5 | agent disconnect | **保留**（V1 Agents 表格行内操作） |
