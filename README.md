# Magpie Manager (codexhost extension)

本机 [Magpie](https://usemagpie.ai) 网关的只读控制面板。设计文档见 [DESIGN.md](./DESIGN.md)。

## 功能（M1 / MVP，只读）

- **Widget / Web 首页**：Magpie 状态胶囊（服务/网关红绿灯 + 今日用量或 credits%），点开弹窗看服务、statusline、额度进度条。
- **扩展页 5 个 Tab**：
  - 概览 —— 服务状态卡、statusline、用量摘要（默认今日，可切 7d/30d）、provider 额度进度条
  - Agents —— Magpie 托管的全部 agent 及当前模型/effort/thinking/配置文件
  - 额度与用量 —— 配额窗口 + 最近 30 条请求明细
  - Profiles —— 已保存快照列表
  - 服务与日志 —— journalctl 实时日志流（暂停/过滤/条数）

## 数据源

| 数据 | 来源 |
|---|---|
| 状态 / 版本 / pid | `GET {gateway}/` |
| 用量 / 明细 | `GET /v1/magpie/usage?period=`、`/v1/magpie/usage/requests` |
| 额度 / statusline | `GET /v1/magpie/quotas`、`/v1/magpie/statusline` |
| Agent 列表 / models / profiles | `magpie` CLI（文本容错解析，见 `backend/parse.mjs`） |
| 服务状态 / 日志 | `systemctl --user`、`journalctl --user` |

安全约束：无 shell 拼接、不直写 `~/.config/magpie/*`、返回 UI 前统一 secret 打码；网关不可达时回退最近快照（`last-known.json`）。

## 开发

```sh
node --test test/parse.test.mjs   # 解析器与打码单测
node --check backend/index.mjs    # 语法检查
```

设置项：`gatewayUrl`（默认 `http://127.0.0.1:3425`）、`magpieBin`（默认 `~/.local/bin/magpie`）。

## 路线图（全部完成，当前 v1.1.2）

- ✅ M1（MVP）：只读监控（状态/Agents/额度/用量/Profiles/日志）+ widget/web 状态胶囊。
- ✅ M2（V1）：任意 agent 切模型（widget 两级选择 + Agents 页行内表单，均带确认）、profiles 保存/应用/重命名/删除、provider 连通测试、agent disconnect。
- ✅ M3（V2）：服务 start/stop/restart（确认 + restart 后轮询稳定）、update check/一键升级、安装/重装（官方 install.sh，gui/tui 可选）、卸载（输入 `uninstall` 确认 + 受影响 agent 点名）；长任务流式日志（install/update/uninstall 可终止）。
- ✅ v1.2：Provider 添加（预设/自定义，key 走 stdin/argv 不回显）、本机配置扫描导入、provider 删除、移动端卡片布局 + 防横向溢出。
- ✅ v1.3：Accounts 页——订阅账号列表（credits 进度条）、插件 provider 登录（`plugin login --no-open` 链接流 + stdin 交互）、订阅账号登录（accounts add）、从其他工具导入账号（`accounts import`）、账号操作（续签/签到/切换）、跨机迁移（passphrase 密封备份/恢复）。页面刷新改为纯手动。
