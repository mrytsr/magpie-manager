/**
 * Standalone extension page (Desktop + Web, ESM `mount(root, api)`).
 *
 * Tabs: Overview / Agents / Providers / Quotas & Usage / Profiles / Service & Logs / Maintenance.
 *
 * Click handling is DELEGATED on the persistent content element (one dispatcher)
 * so buttons survive the 3s polling re-render; only inputs keep per-render
 * listeners (change/input, no re-render on every keystroke).
 */

import { esc, fmtInt, fmtTokens, fmtCost, fmtDuration, fmtDate, quotaLeftPct } from "../shared/format.mjs";
import { askConfirm } from "../shared/confirm.mjs";

export async function mount(root, api) {
  const zh = String(api.locale || "").startsWith("zh");
  const invoke = async (m, p) => api.backend.invoke(m, p);
  let disposed = false;

  /* ------------------------------------------------------------- state */

  let tab = "overview";
  let busy = false;
  let usagePeriod = "today"; // 评审决议：默认今日

  const data = {
    status: null,
    statusline: null,
    usage: {}, // period -> response（必须是对象：tick 会按周期写入）
    quotas: null,
    usageReq: null,
    agents: null,
    providers: null,
    presets: null,
    accounts: null,
    profiles: null,
    logs: null,
  };
  let logPaused = false;
  let logFilter = "";
  let logLimit = 150;
  let modelsCache = {}; // agentId -> getModels response
  let agentFormOpen = null; // agentId with open switch form
  let testResults = {}; // providerId -> {ok, text}
  let providerMode = "preset"; // add-provider form mode
  let localFindings = null; // scanLocalConfigs response
  let updateCheckText = null;
  let updateCheckOk = null;
  let taskLog = null; // { taskId, kind, status, lines, nextSeq }
  const lastSig = {};
  let reqOpen = false; // 概览页请求记录折叠状态
  let maintLogsOpen = false; // 维护页服务日志折叠状态 // per-tab last rendered data signature（避免无变化重渲染）
  const lastRenderAt = {}; // per-tab last render time（节流：活数据页 6s 起步）

  /* ---------------------------------------------------------------- i18n */

  const L = zh
    ? {
        title: "Magpie 管家",
        subtitle: "本机 Magpie 网关的只读控制面板",
        tabs: { overview: "概览", agents: "Agents", providers: "Providers·账号", maintain: "维护" },
        service: "服务",
        version: "版本",
        uptime: "运行时长",
        pid: "PID",
        unitFile: "自启动",
        gateway: "网关",
        reachable: "可达",
        unreachable: "不可达",
        notInstalled: "未找到 magpie 二进制（可在“维护”页安装，或手动执行官方安装脚本）",
        lastKnown: "以下为最近一次成功读取的快照",
        statusline: "状态行",
        usageSummary: "用量摘要",
        today: "今日",
        d7: "7 天",
        d30: "30 天",
        calls: "调用",
        errors: "错误",
        canceled: "取消",
        cost: "费用",
        credits: "Credits",
        tokensIn: "输入",
        tokensOut: "输出",
        cacheRead: "缓存读",
        reasoning: "推理",
        quotas: "Provider 额度",
        resets: "重置",
        agentsTitle: "Magpie 托管的 Agent",
        colAgent: "Agent",
        colEffort: "Effort",
        colThinking: "Thinking",
        colHost: "主机",
        colModels: "模型",
        colFetched: "刷新",
        colUsedBy: "使用方",
        connected: "已接管",
        notConnected: "未接管",
        cliNotFound: "CLI 未找到",
        signedIn: "已登录",
        notSignedIn: "未登录",
        requests: "最近请求",
        reqIn: "入",
        reqOut: "出",
        reqCache: "缓存",
        noReq: "所选周期内没有请求记录",
        profilesTitle: "已保存的 Profiles",
        noProfiles: "暂无 profile（保存快照后显示，管理操作见下方）",
        saveSnapshot: "保存当前快照",
        profileNamePh: "profile 名称",
        applyBtn: "应用",
        renameBtn: "重命名",
        deleteBtn: "删除",
        switchModel: "切模型",
        disconnect: "断开",
        applyAction: "应用",
        cancel: "取消",
        customModel: "自定义 provider/model",
        noModels: "该 agent 没有可选模型（可手动输入）",
        loadingModels: "加载模型…",
        switchOk: "已切换，列表即将刷新",
        switchFail: "切换失败",
        disconnected: "已断开，列表即将刷新",
        confirmSwitchTitle: "切换模型",
        confirmDisconnectTitle: "断开 agent",
        confirmDisconnectBody: "将从该 agent 移除 magpie 并还原它接管前的模型设置。",
        confirmApplyTitle: "应用 profile",
        confirmApplyBody: "将改写所有 agent 的模型配置文件（可在 Agents 页逐个断开还原）。",
        confirmDeleteTitle: "删除 profile",
        confirmRenameTitle: "重命名 profile",
        testConn: "测试连通",
        testing: "测试中…",
        testOk: "连通正常",
        testFail: "测试失败",
        testConfirmBody: "将向该 provider 发送一次真实请求（可能产生计费）。",
        addTitle: "添加 Provider",
        addModePreset: "从预设",
        addModeCustom: "自定义",
        presetLabel: "预设厂商",
        presetPh: "选择预设厂商…",
        keyLabel: "API Key",
        keyPh: "API Key（只写入，不回显）",
        nameLabel: "名称",
        namePh: "provider id（字母数字.-）",
        urlLabel: "Base URL",
        urlPh: "https://api.example.com/v1",
        modelsLabel: "模型列表",
        modelsPh: "模型 id，逗号分隔（可空，自动拉取）",
        apiTypeLabel: "API 协议",
        apiChat: "Chat（默认）",
        apiAnthropic: "Anthropic",
        apiResponses: "Responses",
        apiGemini: "Gemini",
        addBtn: "添加",
        addConfirmTitle: "添加 Provider",
        addConfirmBody: "将执行 magpie provider add，key 与配置一并写入 magpie（界面不回显）。",
        removeBtn: "删除",
        removeConfirmTitle: "删除 provider",
        removeConfirmBody: "将从 magpie 移除该 provider（使用它的 agent 需重新选型）。",
        importTitle: "导入",
        scanBtn: "扫描本机配置",
        scanning: "扫描中…",
        scanDesc: "扫描本机 agent 配置（pi / codebuddy / opencode / openclaw）中的可用 API key（指向 magpie 网关的会被跳过）。",
        noFindings: "没有发现可导入的本地配置",
        scanAgain: "重新扫描",
        importBtn: "导入",
        importConfirmTitle: "导入本地配置",
        importConfirmBody: "将作为自定义 provider 添加，连同其 API key 一起导入（写入 magpie 配置，界面只显示掩码）：",
        importAsPreset: "按预设导入",
        linkLabel: "magpie://import 链接",
        linkPh: "magpie://import?…",
        linkImportBtn: "导入链接",
        linkConfirmBody: "将执行 magpie import -y",
        suggestedPreset: "建议预设",
        svcStart: "启动",
        svcStop: "停止",
        svcRestart: "重启",
        svcStopConfirm: "将停止 magpie 网关：所有走 magpie 的模型请求会立即中断。",
        svcRestartConfirm: "将重启 magpie 网关，等待在飞请求排空（最长 10 分钟）。",
        svcStartConfirm: "将启动 magpie 网关服务。",
        maintainTitle: "安装 · 升级 · 卸载",
        installTitle: "安装 / 重装",
        installDesc: "从官方 usemagpie.ai 下载 install.sh 并执行（自带 SHA-256 校验）。已安装时将覆盖 ~/.local/bin/magpie。",
        modeDefault: "默认",
        modeGui: "桌面应用",
        modeTui: "终端版",
        installBtn: "安装 / 重装",
        installConfirmBody: "将下载并执行官方安装脚本",
        notInstalledNow: "当前未安装",
        updateTitle: "升级",
        checkUpdate: "检查更新",
        checking: "检查中…",
        updateBtn: "立即升级",
        updateConfirmBody: "将运行 magpie update：网关会重启并等待在飞请求排空（最长 10 分钟）。",
        uninstallTitle: "卸载（危险）",
        uninstallDesc: "断开所有 agent 并还原各自的模型配置，然后移除 magpie。默认连数据目录一起删除。",
        keepData: "保留数据目录（~/.config/magpie）",
        uninstallPhrase: "输入 uninstall 以确认",
        uninstallBtn: "卸载",
        uninstallConfirmBody: "将断开所有 agent 并还原配置，然后移除 magpie。",
        affectedAgents: "当前连着 magpie 的 agent",
        taskLog: "任务输出",
        taskRunning: "运行中…",
        stopTask: "终止",
        noTask: "暂无任务",
        opOk: "操作成功",
        opFail: "操作失败",
        logsTitle: "magpie.service 日志",
        pause: "暂停",
        resume: "继续",
        autoscroll: "自动滚动",
        filter: "过滤…",
        noLogs: "暂无日志",
        readErr: "读取失败",
        loading: "加载中…",
        refresh: "刷新",
        refreshing: "刷新中…",
        logsExpand: "日志（magpie.service）——点击展开",
        logsLoading: "展开时加载…",
        maintainSvcTitle: "服务与日志",
        accountsTitle: "订阅账号",
        noAccounts: "暂无账号（可在下方登录或导入）",
        signinTitle: "登录 / 加账号",
        pluginLoginTitle: "插件 provider 登录",
        providerIdPh: "provider id（如 workbuddy）",
        startLogin: "开始登录",
        accountsAddTitle: "订阅账号登录",
        addAgentPh: "选择 agent…",
        agentClaude: "Claude",
        agentChatgpt: "ChatGPT (Codex)",
        agentGoogle: "Google (Gemini)",
        agentAntigravity: "Antigravity",
        agentCopilot: "GitHub Copilot",
        ghePh: "GHE host（可选，如 .my.ghe.com）",
        loginLinkHint: "点击链接在浏览器完成授权，完成后回来贴 code（如页面给出）",
        openLink: "打开授权链接",
        codePh: "粘贴 code（如页面给出）",
        submitCode: "提交 code",
        stdinPh: "发送到命令 stdin…",
        sendBtn: "发送",
        importAccTitle: "从其他工具导入账号",
        importAccDesc: "支持 Codex auth.json、claude、antigravity、factory 或插件 id；导入后原工具会被登出。",
        sourceLabel: "来源",
        filesLabel: "文件路径（每行一个，须在服务器上）",
        filesPh: "~/.codex/auth.json",
        accessOnly: "仅保留 access token（codex；原工具保持登录）",
        importAccBtn: "导入账号",
        importAccConfirmTitle: "导入账号",
        importAccConfirmBody: "将执行 magpie accounts import --yes；部分来源会把原工具登出。",
        opsTitle: "账号操作",
        refreshAccBtn: "立即续签",
        checkinBtn: "WorkBuddy 签到",
        switchTitle: "切换账号",
        whoPh: "email 或别名",
        switchBtn: "切换",
        testAcc: "测试",
        delAcc: "删除",
        migrationTitle: "跨机迁移（备份 / 恢复）",
        backupTitle: "备份",
        backupDesc: "生成 passphrase 密封的备份文件（providers/keys/profiles/agent 设置/用量历史），保存在服务器上。",
        signInsLabel: "包含订阅登录态（--sign-ins）",
        noKeysLabel: "不含密钥（--no-keys）",
        passphrasePh: "passphrase（≥8 字符，务必记住）",
        backupBtn: "创建备份",
        restoreTitle: "恢复（危险）",
        restoreFilePh: "服务器上的备份文件路径",
        restoreBtn: "恢复",
        restoreConfirmBody: "将覆盖本机 providers / keys / profiles / agent 模型配置！确认恢复？",
        noAgentsLabel: "不动 agent 接线（--no-agents）",
        fileSaved: "备份已保存到",
        taskInteractiveHint: "此任务支持向 stdin 发送内容（如确认 y、code）：",
      }
    : {
        title: "Magpie Manager",
        subtitle: "Read-only control panel for the local Magpie gateway",
        tabs: { overview: "Overview", agents: "Agents", providers: "Providers·Accounts", maintain: "Maintenance" },
        service: "Service",
        version: "Version",
        uptime: "Uptime",
        pid: "PID",
        unitFile: "Autostart",
        gateway: "Gateway",
        reachable: "reachable",
        unreachable: "unreachable",
        notInstalled: "magpie binary not found (install it on the Maintenance tab, or via the official install script)",
        lastKnown: "Showing the last successful snapshot",
        statusline: "Statusline",
        usageSummary: "Usage summary",
        today: "Today",
        d7: "7 days",
        d30: "30 days",
        calls: "calls",
        errors: "errors",
        canceled: "canceled",
        cost: "cost",
        credits: "Credits",
        tokensIn: "Input",
        tokensOut: "Output",
        cacheRead: "Cache read",
        reasoning: "Reasoning",
        quotas: "Provider quotas",
        resets: "resets",
        agentsTitle: "Agents managed by Magpie",
        colAgent: "Agent",
        colEffort: "Effort",
        colThinking: "Thinking",
        colHost: "Host",
        colModels: "Models",
        colFetched: "Refreshed",
        colUsedBy: "Used by",
        connected: "connected",
        notConnected: "not connected",
        cliNotFound: "CLI not found",
        signedIn: "signed in",
        notSignedIn: "not signed in",
        requests: "Latest requests",
        reqIn: "In",
        reqOut: "Out",
        reqCache: "Cache",
        noReq: "No requests in the selected period",
        profilesTitle: "Saved profiles",
        noProfiles: "No profiles yet (management actions below once saved)",
        saveSnapshot: "Save current as profile",
        profileNamePh: "profile name",
        applyBtn: "Apply",
        renameBtn: "Rename",
        deleteBtn: "Delete",
        switchModel: "Switch model",
        disconnect: "Disconnect",
        applyAction: "Apply",
        cancel: "Cancel",
        customModel: "custom provider/model",
        noModels: "No selectable models (type one manually)",
        loadingModels: "Loading models…",
        switchOk: "Switched; list refreshes shortly",
        switchFail: "Switch failed",
        disconnected: "Disconnected; list refreshes shortly",
        confirmSwitchTitle: "Switch model",
        confirmDisconnectTitle: "Disconnect agent",
        confirmDisconnectBody: "Magpie will be removed from this agent and its previous model settings restored.",
        confirmApplyTitle: "Apply profile",
        confirmApplyBody: "This rewrites the model config of every managed agent (restore per-agent via Disconnect on the Agents page).",
        confirmDeleteTitle: "Delete profile",
        confirmRenameTitle: "Rename profile",
        testConn: "Test",
        testing: "Testing…",
        testOk: "reachable",
        testFail: "test failed",
        testConfirmBody: "A real request will be sent to this provider (may be billed).",
        addTitle: "Add provider",
        addModePreset: "From preset",
        addModeCustom: "Custom",
        presetLabel: "Preset vendor",
        presetPh: "pick a preset…",
        keyLabel: "API key",
        keyPh: "API key (never echoed)",
        nameLabel: "Name",
        namePh: "provider id (alphanumeric .-)",
        urlLabel: "Base URL",
        urlPh: "https://api.example.com/v1",
        modelsLabel: "Models",
        modelsPh: "model ids, comma-separated (optional)",
        apiTypeLabel: "API protocol",
        apiChat: "Chat (default)",
        apiAnthropic: "Anthropic",
        apiResponses: "Responses",
        apiGemini: "Gemini",
        addBtn: "Add",
        addConfirmTitle: "Add provider",
        addConfirmBody: "Runs magpie provider add; the key is stored with the provider (never echoed here).",
        removeBtn: "Remove",
        removeConfirmTitle: "Remove provider",
        removeConfirmBody: "The provider is removed from magpie (agents using it must re-pick models).",
        importTitle: "Import",
        scanBtn: "Scan local configs",
        scanning: "scanning…",
        scanDesc: "Scans local agent configs (pi / codebuddy / opencode / openclaw) for usable API keys (entries pointing at the magpie gateway are skipped).",
        noFindings: "No importable local configs found",
        scanAgain: "Rescan",
        importBtn: "Import",
        importConfirmTitle: "Import local config",
        importConfirmBody: "Will be added as a custom provider together with its API key (stored in magpie; only masked here):",
        importAsPreset: "Import via preset",
        linkLabel: "magpie://import link",
        linkPh: "magpie://import?…",
        linkImportBtn: "Import link",
        linkConfirmBody: "Runs magpie import -y",
        suggestedPreset: "suggested preset",
        svcStart: "Start",
        svcStop: "Stop",
        svcRestart: "Restart",
        svcStopConfirm: "The magpie gateway will stop: every model request via magpie breaks immediately.",
        svcRestartConfirm: "The gateway restarts, waiting for in-flight requests to drain (up to 10 minutes).",
        svcStartConfirm: "The magpie gateway service will start.",
        maintainTitle: "Install · Update · Uninstall",
        installTitle: "Install / Reinstall",
        installDesc: "Downloads the official install.sh from usemagpie.ai and runs it (SHA-256 verified). If already installed it overwrites ~/.local/bin/magpie.",
        modeDefault: "Default",
        modeGui: "Desktop app",
        modeTui: "Terminal",
        installBtn: "Install / Reinstall",
        installConfirmBody: "The official installer will be downloaded and executed:",
        notInstalledNow: "not installed",
        updateTitle: "Update",
        checkUpdate: "Check for updates",
        checking: "Checking…",
        updateBtn: "Update now",
        updateConfirmBody: "Runs magpie update: the gateway restarts and waits for in-flight requests (up to 10 minutes).",
        uninstallTitle: "Uninstall (dangerous)",
        uninstallDesc: "Disconnects every agent (restoring its own model settings) and removes magpie. The data directory is deleted unless kept.",
        keepData: "Keep the data directory (~/.config/magpie)",
        uninstallPhrase: "type uninstall to confirm",
        uninstallBtn: "Uninstall",
        uninstallConfirmBody: "All agents will be disconnected and their settings restored; magpie is then removed.",
        affectedAgents: "Agents currently on magpie",
        taskLog: "Task output",
        taskRunning: "running…",
        stopTask: "Stop",
        noTask: "No task yet",
        opOk: "done",
        opFail: "failed",
        logsTitle: "magpie.service logs",
        pause: "Pause",
        resume: "Resume",
        autoscroll: "Autoscroll",
        filter: "Filter…",
        noLogs: "No logs",
        readErr: "read failed",
        loading: "Loading…",
        refresh: "Refresh",
        refreshing: "Refreshing…",
        logsExpand: "Logs (magpie.service) — click to expand",
        logsLoading: "loads on expand…",
        maintainSvcTitle: "Service & logs",
        accountsTitle: "Subscription accounts",
        noAccounts: "No accounts yet (sign in or import below)",
        signinTitle: "Sign in / add account",
        pluginLoginTitle: "Plugin provider sign-in",
        providerIdPh: "provider id (e.g. workbuddy)",
        startLogin: "Start sign-in",
        accountsAddTitle: "Subscription sign-in",
        addAgentPh: "pick an agent…",
        agentClaude: "Claude",
        agentChatgpt: "ChatGPT (Codex)",
        agentGoogle: "Google (Gemini)",
        agentAntigravity: "Antigravity",
        agentCopilot: "GitHub Copilot",
        ghePh: "GHE host (optional, e.g. .my.ghe.com)",
        loginLinkHint: "Open the link in a browser, finish the OAuth, then come back and paste the code (if the page gives one)",
        openLink: "Open authorization link",
        codePh: "paste code (if shown)",
        submitCode: "Submit code",
        stdinPh: "send to the command's stdin…",
        sendBtn: "Send",
        importAccTitle: "Import accounts from other tools",
        importAccDesc: "Supports Codex auth.json, claude, antigravity, factory or a plugin id; the tool a ChatGPT/Claude file came from is signed out of it.",
        sourceLabel: "Source",
        filesLabel: "File paths (one per line, on the server)",
        filesPh: "~/.codex/auth.json",
        accessOnly: "Access token only (codex; the other tool stays signed in)",
        importAccBtn: "Import accounts",
        importAccConfirmTitle: "Import accounts",
        importAccConfirmBody: "Runs magpie accounts import --yes; some sources sign the other tool out.",
        opsTitle: "Account actions",
        refreshAccBtn: "Refresh sign-ins now",
        checkinBtn: "WorkBuddy check-in",
        switchTitle: "Switch account",
        whoPh: "email or alias",
        switchBtn: "Switch",
        testAcc: "Test",
        delAcc: "Remove",
        migrationTitle: "Cross-machine (backup / restore)",
        backupTitle: "Backup",
        backupDesc: "Creates a passphrase-sealed backup (providers/keys/profiles/agent settings/usage), saved on the server.",
        signInsLabel: "Include subscription sign-ins (--sign-ins)",
        noKeysLabel: "No keys (--no-keys)",
        passphrasePh: "passphrase (≥8 chars, keep it safe)",
        backupBtn: "Create backup",
        restoreTitle: "Restore (dangerous)",
        restoreFilePh: "backup file path on the server",
        restoreBtn: "Restore",
        restoreConfirmBody: "This overwrites local providers / keys / profiles / agent model wiring! Restore?",
        noAgentsLabel: "Leave agent wiring alone (--no-agents)",
        fileSaved: "backup saved to",
        taskInteractiveHint: "This task accepts stdin (confirmations like y, codes):",
      };

  /* ------------------------------------------------------------- shell */

  root.classList.add("mm-page");
  root.innerHTML = `
    <div class="mm-header">
      <div>
        <h2 class="mm-title">${esc(L.title)}</h2>
        <p class="mm-subtitle">${esc(L.subtitle)}</p>
      </div>
      <div class="mm-header-status" id="mm-header-status"></div>
    </div>
    <nav class="mm-tabbar" id="mm-tabbar"></nav>
    <div class="mm-content" id="mm-content"></div>
  `;
  const contentEl = root.querySelector("#mm-content");
  const tabbarEl = root.querySelector("#mm-tabbar");
  const headerStatusEl = root.querySelector("#mm-header-status");

  const TABS = ["overview", "agents", "providers", "maintain"];
  function renderTabbar() {
    tabbarEl.innerHTML = TABS.map(
      (t) =>
        `<button type="button" class="mm-tab${t === tab ? " mm-tab--active" : ""}" data-tab="${t}">${esc(L.tabs[t])}</button>`,
    ).join("");
  }
  renderTabbar();

  /* ------------------------------------------------------------ helpers */

  function dotHtml(status) {
    let cls = "none";
    if (status) {
      const active = status.service?.active === "active";
      const gw = status.gateway?.reachable === true;
      if (status.installed === false || status.service?.unitFound === false) cls = "none";
      else if (active && gw) cls = "ok";
      else if (active) cls = "warn";
      else cls = "down";
    }
    return `<span class="mm-dot mm-dot--${cls}"></span>`;
  }

  function staleBadge(res) {
    return res?.stale ? `<span class="mm-badge mm-badge--warn">${esc(L.lastKnown)}</span>` : "";
  }

  function renderHeaderStatus() {
    const s = data.status;
    if (!s) return;
    const gw = s.gateway?.reachable
      ? `${esc(L.gateway)} ${esc(L.reachable)}${s.gateway.version ? ` · v${esc(s.gateway.version)}` : ""}`
      : `${esc(L.gateway)} ${esc(L.unreachable)}`;
    headerStatusEl.innerHTML =
      dotHtml(s) +
      `<span>${s.service?.unitFound ? `${esc(L.service)} ${esc(s.service.active || "—")}` : esc(L.notInstalled)}</span>` +
      `<span class="mm-dim">· ${gw}</span>`;
  }

  function periodChips() {
    return (
      `<div class="mm-period">` +
      ["today", "7d", "30d"]
        .map(
          (p) =>
            `<button type="button" class="mm-chip${p === usagePeriod ? " mm-chip--active" : ""}" data-period="${p}">${esc(p === "today" ? L.today : p === "7d" ? L.d7 : L.d30)}</button>`,
        )
        .join("") +
      `</div>`
    );
  }

  function toast(text, ok = true) {
    const t = document.createElement("div");
    t.className = `mm-toast${ok ? "" : " mm-toast--err"}`;
    t.textContent = text;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 3500);
  }

  async function mutate(rpc, params, dialog, okText) {
    const ok = await askConfirm(dialog);
    if (!ok) return;
    try {
      const res = await invoke(rpc, { ...params, confirm: true });
      if (res?.ok) {
        toast(okText || L.opOk, true);
        if (rpc === "setAgentModel" || rpc === "disconnectAgent" || rpc === "applyProfile") {
          data.agents = null;
          modelsCache = {};
        }
        if (rpc.includes("Profile")) data.profiles = null;
        tick();
      } else {
        const detail = res?.error || res?.output?.slice(-1)?.[0] || "";
        toast(`${L.opFail}: ${String(detail).slice(0, 160)}`, false);
      }
    } catch (err) {
      toast(`${L.opFail}: ${String(err?.message || err).slice(0, 160)}`, false);
    }
  }

  async function followTaskIfAny() {
    if (!taskLog?.taskId) return;
    try {
      const res = await invoke("getTaskOutput", { taskId: taskLog.taskId, fromSeq: taskLog.nextSeq ?? 0 });
      if (!res?.ok) return;
      taskLog.status = res.status;
      taskLog.kind = res.kind;
      taskLog.nextSeq = res.nextSeq;
      if (res.lines.length) taskLog.lines = [...(taskLog.lines || []), ...res.lines].slice(-400);
      if (tab === "maintain") renderTaskLogInto(contentEl.querySelector("#mm-tasklog"));
    } catch {
      /* retried next tick */
    }
  }

  let taskTimer = null;

  function stopTaskTimer() {
    if (taskTimer) {
      clearInterval(taskTimer);
      taskTimer = null;
    }
  }

  async function startFollow(taskId) {
    taskLog = { taskId, kind: null, status: "running", lines: [], nextSeq: 0 };
    tab = "maintain";
    lastSig.maintain = "";
    renderTabbar();
    await followTaskIfAny();
    renderMaintain();
    // the ONLY automatic updating left: live output of a user-started task
    stopTaskTimer();
    taskTimer = setInterval(async () => {
      if (disposed || !taskLog) return stopTaskTimer();
      await followTaskIfAny();
      if (taskLog.status !== "running") stopTaskTimer();
    }, 2000);
  }

  function renderTaskLogInto(el) {
    if (!el) return;
    if (!taskLog) {
      el.innerHTML = `<div class="mm-note mm-dim">${esc(L.noTask)}</div>`;
      return;
    }
    const running = taskLog.status === "running";
    const urls = [...new Set((taskLog.lines || []).slice(-25).join("\n").match(/https?:\/\/[^\s"'<>]+/g) || [])]
      .filter((u) => !/usemagpie\.ai\/api|github\.com\/yetone/.test(u))
      .slice(0, 3);
    el.innerHTML =
      `<div class="mm-task-head"><span>${esc(taskLog.kind || "task")} · <b class="${running ? "mm-err" : taskLog.status === "exited" ? "mm-ok" : "mm-err"}">${esc(running ? L.taskRunning : taskLog.status || "?")}</b></span>` +
      (running ? `<button type="button" class="mm-button mm-btn-danger mm-btn-small" data-action="stop-task">${esc(L.stopTask)}</button>` : "") +
      `</div>` +
      (urls.length
        ? `<div class="mm-task-links">${urls.map((u) => `<a class="mm-button mm-btn-primary mm-task-link" href="${esc(u)}" target="_blank" rel="noreferrer">${esc(L.openLink)} ↗</a>`).join("")}</div>`
        : "") +
      `<pre class="mm-log">${esc(taskLog.lines?.map((l) => l.text).join("\n") || "…")}</pre>` +
      (running && taskLog.interactive
        ? `<div class="mm-note mm-dim">${esc(L.taskInteractiveHint)}</div>` +
          `<div class="mm-inline-form"><input class="mm-input mm-task-stdin" type="text" spellcheck="false" placeholder="${esc(L.stdinPh)}"/>` +
          `<button type="button" class="mm-button" data-action="task-stdin">${esc(L.sendBtn)}</button></div>`
        : "");
    const pre = el.querySelector(".mm-log");
    if (pre) pre.scrollTop = pre.scrollHeight;
  }

  /* ------------------------------------------------------------ renderers */

  function renderOverview() {
    const s = data.status;
    const u = data.usage?.[usagePeriod]?.data;
    const q = data.quotas?.data;
    const parts = [];

    parts.push(`<div class="mm-card"><div class="mm-card-title">${esc(L.service)} / ${esc(L.gateway)}</div>`);
    if (s) {
      if (s.installed === false || s.service?.unitFound === false) {
        parts.push(`<div class="mm-note">${esc(L.notInstalled)}</div>`);
      } else {
        const svc = s.service || {};
        const gw = s.gateway || {};
        parts.push(
          `<div class="mm-kv-grid">` +
            `<div class="mm-kv"><span>${esc(L.service)}</span><b>${esc(svc.active || "—")}${svc.sub ? ` (${esc(svc.sub)})` : ""}</b></div>` +
            (svc.uptimeMs ? `<div class="mm-kv"><span>${esc(L.uptime)}</span><b>${esc(fmtDuration(svc.uptimeMs))}</b></div>` : "") +
            (svc.mainPid ? `<div class="mm-kv"><span>${esc(L.pid)}</span><b>${esc(svc.mainPid)}</b></div>` : "") +
            (svc.unitFileState ? `<div class="mm-kv"><span>${esc(L.unitFile)}</span><b>${esc(svc.unitFileState)}</b></div>` : "") +
            `<div class="mm-kv"><span>${esc(L.gateway)}</span><b>${gw.reachable ? `<span class="mm-ok">${esc(L.reachable)}</span>` : `<span class="mm-err">${esc(L.unreachable)}</span>`}</b></div>` +
            (gw.version ? `<div class="mm-kv"><span>${esc(L.version)}</span><b>v${esc(gw.version)}</b></div>` : "") +
            `</div>`,
        );
      }
      if (s.lastKnown) {
        parts.push(`<div class="mm-note mm-dim">${esc(L.lastKnown)} · v${esc(s.lastKnown.version || "?")} · ${esc(fmtDate(s.lastKnown.savedAt))}</div>`);
      }
    } else {
      parts.push(`<div class="mm-note">${esc(L.loading)}</div>`);
    }
    parts.push(`</div>`);

    if (data.statusline?.line) {
      parts.push(`<div class="mm-card"><div class="mm-card-title">${esc(L.statusline)}</div><div class="mm-statusline">${esc(data.statusline.line)}</div></div>`);
    }

    parts.push(`<div class="mm-card"><div class="mm-card-title">${esc(L.usageSummary)}</div>`);
    parts.push(periodChips());
    if (u && u.calls !== undefined) {
      const errRate = Number(u.calls) ? Number(u.errors) / Number(u.calls) : 0;
      parts.push(
        `<div class="mm-stat-grid">` +
          `<div class="mm-stat"><b>${esc(fmtInt(u.calls))}</b><span>${esc(L.calls)}</span></div>` +
          `<div class="mm-stat"><b class="${Number(u.errors) ? "mm-err" : ""}">${esc(fmtInt(u.errors))}</b><span>${esc(L.errors)}</span></div>` +
          `<div class="mm-stat"><b>${esc(fmtInt(u.canceled))}</b><span>${esc(L.canceled)}</span></div>` +
          `<div class="mm-stat"><b>${esc(fmtCost(u.cost))}</b><span>${esc(L.cost)}</span></div>` +
          `<div class="mm-stat"><b>${esc(fmtTokens(u.input))}</b><span>${esc(L.tokensIn)}</span></div>` +
          `<div class="mm-stat"><b>${esc(fmtTokens(u.output))}</b><span>${esc(L.tokensOut)}</span></div>` +
          `<div class="mm-stat"><b>${esc(fmtTokens(u.cache_read))}</b><span>${esc(L.cacheRead)}</span></div>` +
          `<div class="mm-stat"><b>${esc(fmtTokens(u.reasoning))}</b><span>${esc(L.reasoning)}</span></div>` +
          `</div>` +
          (errRate > 0 ? `<div class="mm-note mm-dim">error rate ${esc((errRate * 100).toFixed(2))}%</div>` : ""),
      );
    } else {
      parts.push(`<div class="mm-note">${esc(L.readErr)}</div>`);
    }
    parts.push(staleBadge(data.usage?.[usagePeriod]));
    parts.push(`</div>`);

    if (q && Array.isArray(q.data) && q.data.length) {
      parts.push(`<div class="mm-card"><div class="mm-card-title">${esc(L.quotas)}</div>`);
      for (const p of q.data) {
        parts.push(`<div class="mm-provider"><div class="mm-provider-name">${esc(p.name || p.provider)}${p.plan ? ` <span class="mm-dim">${esc(p.plan)}</span>` : ""}${p.user ? ` <span class="mm-dim">· ${esc(p.user)}</span>` : ""}</div>`);
        const wins = Array.isArray(p.windows) ? p.windows : [];
        if (!wins.length) parts.push(`<div class="mm-note mm-dim">—</div>`);
        for (const w of wins) {
          const pct = quotaLeftPct(w);
          const cls = pct === null ? "ok" : pct > 0.3 ? "ok" : pct > 0.1 ? "warn" : "down";
          parts.push(
            `<div class="mm-q"><span class="mm-q-name">${esc(w.name || "quota")}</span>` +
              `<span class="mm-bar"><span class="mm-bar-fill mm-bar--${cls}" style="width:${pct === null ? 100 : (pct * 100).toFixed(1)}%"></span></span>` +
              `<span class="mm-q-val">${esc(w.display || (pct === null ? w.unit || "—" : `${Math.round(pct * 100)}%`))}</span>` +
              (w.resetsAt ? `<span class="mm-dim">${esc(L.resets)} ${esc(fmtDate(w.resetsAt))}</span>` : "") +
              `</div>`,
          );
        }
        parts.push(`</div>`);
      }
      parts.push(staleBadge(data.quotas));
      parts.push(`</div>`);
    }

    // 最近请求（原「额度与用量」Tab 合并进来，默认折叠）
    const req = data.usageReq?.rows;
    parts.push(`<div class="mm-card"><details class="mm-details" id="mm-ov-reqdetails"${reqOpen ? " open" : ""}><summary class="mm-card-title">${esc(L.requests)}（点击展开）</summary>`);
    if (Array.isArray(req) && req.length) {
      parts.push(`<div class="mm-cards">`);
      for (const r of req.slice(0, 15)) {
        const st = Number(r.status);
        parts.push(
          `<div class="mm-card-item mm-card-item--tight">` +
            `<div class="mm-card-head">` +
              `<span class="mm-dim">${esc(fmtDate(r.t))}</span>` +
              `<b>${esc(r.agent || "—")}</b>` +
              `<span class="mm-dim">→</span>` +
              `<code>${esc(r.req || r.model || "—")}</code>` +
              `<span class="mm-badge ${st === 200 ? "mm-badge--ok" : "mm-badge--down"}">${esc(r.status ?? "—")}</span>` +
            `</div>` +
            `<div class="mm-card-meta">` +
              `${esc(L.reqIn)} ${esc(fmtTokens(r.in))} <span class="mm-dim">·</span> ${esc(L.reqOut)} ${esc(fmtTokens(r.out))} <span class="mm-dim">·</span> ${esc(L.reqCache)} ${esc(fmtTokens(r.cache_read))}` +
              (r.cost != null ? ` <span class="mm-dim">·</span> ${esc(fmtCost(r.cost))}` : "") +
              (r.ms != null ? ` <span class="mm-dim">·</span> ${(Math.round(Number(r.ms) / 100) / 10).toFixed(1)}s` : "") +
            `</div>` +
            `</div>`,
        );
      }
      parts.push(`</div>`);
      if (req.length > 15) parts.push(`<div class="mm-note mm-dim">… ${esc(fmtInt(req.length - 15))} more</div>`);
    } else {
      parts.push(`<div class="mm-note mm-dim">${esc(L.noReq)}</div>`);
    }
    parts.push(`</details></div>`);

    contentEl.innerHTML = parts.join("");

    // 折叠状态记录进 sig（重渲染后保持展开/收起）
    const reqDetails = contentEl.querySelector("#mm-ov-reqdetails");
    reqDetails?.addEventListener("toggle", () => {
      reqOpen = reqDetails.open;
    });
  }

  function renderAgents() {
    const a = data.agents;
    const parts = [`<div class="mm-card"><div class="mm-card-title">${esc(L.agentsTitle)}</div>`];
    if (!a) {
      parts.push(`<div class="mm-note">${esc(L.loading)}</div></div>`);
      contentEl.innerHTML = parts.join("");
      return;
    }
    if (!a.ok) {
      parts.push(`<div class="mm-note mm-err">${esc(a.notInstalled ? L.notInstalled : `${L.readErr}: ${a.error || ""}`)}</div>`);
      if (a.raw && a.raw.length) parts.push(`<pre class="mm-raw">${esc(a.raw.join("\n"))}</pre>`);
      parts.push(`</div>`);
      contentEl.innerHTML = parts.join("");
      return;
    }
    const agents = [...a.agents].sort((x, y) => Number(y.connected) - Number(x.connected) || x.name.localeCompare(y.name));
    parts.push(`<div class="mm-cards">`);
    for (const ag of agents) {
      const notFound = /CLI not found/i.test(ag.statusText || "");
      const badge = notFound
        ? `<span class="mm-badge mm-badge--down">${esc(L.cliNotFound)}</span>`
        : ag.connected
          ? `<span class="mm-badge mm-badge--ok">${esc(L.connected)}</span>`
          : `<span class="mm-badge">${esc(L.notConnected)}</span>`;
      const meta = [];
      if (ag.effort) meta.push(`${esc(L.colEffort)} ${esc(ag.effort)}`);
      if (ag.thinking) meta.push(`${esc(L.colThinking)} ${esc(ag.thinking)}`);
      const canManage = ag.id && ag.idKnown !== false && !notFound;
      const formOpen = agentFormOpen === ag.id;
      const mc = modelsCache[ag.id];
      parts.push(
        `<div class="mm-card-item${ag.connected ? "" : " mm-card-item--dim"}" data-agent="${esc(ag.id || "")}">` +
          `<div class="mm-card-head"><b>${esc(ag.name)}</b>${badge}` +
          (canManage
            ? `<span class="mm-card-actions"><button type="button" class="mm-button mm-btn-small mm-act-switch" data-agent="${esc(ag.id)}">${esc(L.switchModel)}</button>` +
              `<button type="button" class="mm-button mm-btn-small mm-btn-danger mm-act-disconnect" data-agent="${esc(ag.id)}" data-name="${esc(ag.name)}">${esc(L.disconnect)}</button></span>`
            : "") +
          `</div>` +
          (ag.model ? `<div class="mm-card-model"><code>${esc(ag.model)}</code></div>` : `<div class="mm-card-model mm-dim">—</div>`) +
          (meta.length ? `<div class="mm-card-meta">${meta.join(" <span class=\"mm-dim\">·</span> ")}</div>` : "") +
          (ag.configPath ? `<div class="mm-card-path mm-dim">${esc(ag.configPath)}</div>` : "") +
          (formOpen
            ? `<div class="mm-inline-form">` +
              `<select class="mm-select mm-sw-modelsel" aria-label="model">` +
              (mc?.ok && mc.models.length
                ? mc.models.map((m) => `<option value="${esc(m.id)}">${esc(m.id)}${m.name && m.name !== m.id ? ` · ${esc(m.name)}` : ""}</option>`).join("")
                : `<option value="">${esc(mc ? L.noModels : L.loadingModels)}</option>`) +
              `</select>` +
              `<div class="mm-inline-actions">` +
              `<button type="button" class="mm-button mm-btn-primary mm-sw-apply" data-agent="${esc(ag.id)}">${esc(L.applyAction)}</button>` +
              `<button type="button" class="mm-button mm-sw-cancel">${esc(L.cancel)}</button></div></div>`
            : "") +
          `</div>`,
      );
    }
    parts.push(`</div></div>`);
    contentEl.innerHTML = parts.join("");
  }

  function renderProviders() {
    const p = data.providers;
    const parts = [];

    // add + import actions
    const presets = data.presets?.ok ? data.presets.presets : [];
    const findings = localFindings?.ok ? localFindings.findings : null;
    parts.push(`<div class="mm-card"><div class="mm-card-title">${esc(L.addTitle)}</div>`);
    parts.push(
      `<div class="mm-period">` +
        `<button type="button" class="mm-chip${providerMode === "preset" ? " mm-chip--active" : ""}" data-pmode="preset">${esc(L.addModePreset)}</button>` +
        `<button type="button" class="mm-chip${providerMode === "custom" ? " mm-chip--active" : ""}" data-pmode="custom">${esc(L.addModeCustom)}</button>` +
      `</div>`,
    );
    if (providerMode === "preset") {
      parts.push(
        `<div class="mm-inline-form">` +
          `<select class="mm-select mm-add-preset">` +
            `<option value="">${esc(L.presetPh)}</option>` +
            presets.map((pr) => `<option value="${esc(pr.id)}">${esc(pr.name)} · ${esc(pr.id)}</option>`).join("") +
          `</select>` +
          `<input class="mm-input mm-add-key" type="password" spellcheck="false" autocomplete="off" placeholder="${esc(L.keyPh)}"/>` +
          `<button type="button" class="mm-button mm-btn-primary" data-action="add-provider">${esc(L.addBtn)}</button>` +
        `</div>`,
      );
    } else {
      parts.push(
        `<div class="mm-inline-form">` +
          `<input class="mm-input mm-add-name" type="text" spellcheck="false" placeholder="${esc(L.namePh)}"/>` +
          `<input class="mm-input mm-add-url" type="text" spellcheck="false" placeholder="${esc(L.urlPh)}"/>` +
        `</div>` +
        `<div class="mm-inline-form">` +
          `<input class="mm-input mm-add-key" type="password" spellcheck="false" autocomplete="off" placeholder="${esc(L.keyPh)}"/>` +
          `<input class="mm-input mm-add-models" type="text" spellcheck="false" placeholder="${esc(L.modelsPh)}"/>` +
          `<select class="mm-select mm-add-apitype">` +
            `<option value="">${esc(L.apiChat)}</option>` +
            `<option value="anthropic">${esc(L.apiAnthropic)}</option>` +
            `<option value="responses">${esc(L.apiResponses)}</option>` +
            `<option value="gemini">${esc(L.apiGemini)}</option>` +
          `</select>` +
          `<button type="button" class="mm-button mm-btn-primary" data-action="add-provider">${esc(L.addBtn)}</button>` +
        `</div>`,
      );
    }

    // import: local scan + link
    parts.push(`<div class="mm-section"><div class="mm-section-title">${esc(L.importTitle)}</div>`);
    parts.push(`<div class="mm-note mm-dim">${esc(L.scanDesc)}</div>`);
    if (findings === null) {
      parts.push(`<div class="mm-inline-form"><button type="button" class="mm-button" data-action="scan-configs">${esc(L.scanBtn)}</button></div>`);
    } else if (findings.length) {
      parts.push(`<div class="mm-cards">`);
      for (const f of findings) {
        parts.push(
          `<div class="mm-card-item">` +
            `<div class="mm-card-head"><b>${esc(f.name || f.id)}</b><code>${esc(f.keyMasked)}</code></div>` +
            `<div class="mm-card-meta">${esc(f.source)} · ${esc(f.url)}${f.models.length ? ` · ${f.models.length} models` : ""}${f.suggestedPreset ? ` · ${esc(L.suggestedPreset)}: <code>${esc(f.suggestedPreset)}</code>` : ""}</div>` +
            `<div class="mm-inline-actions">` +
              `<button type="button" class="mm-button mm-btn-small mm-btn-primary" data-action="import-finding" data-id="${esc(f.id)}">${esc(L.importBtn)}</button>` +
              (f.suggestedPreset ? `<button type="button" class="mm-button mm-btn-small" data-action="import-finding-preset" data-id="${esc(f.id)}" data-preset="${esc(f.suggestedPreset)}">${esc(L.importAsPreset)} · ${esc(f.suggestedPreset)}</button>` : "") +
            `</div></div>`,
          );
      }
      parts.push(`</div>`);
    } else {
      parts.push(`<div class="mm-note mm-dim">${esc(L.noFindings)}</div>`);
    }
    parts.push(
      `<div class="mm-inline-form">` +
        (findings !== null ? `<button type="button" class="mm-button mm-btn-small" data-action="scan-configs">${esc(L.scanAgain)}</button>` : "") +
        `<input class="mm-input mm-import-link" type="text" spellcheck="false" placeholder="${esc(L.linkPh)}"/>` +
        `<button type="button" class="mm-button" data-action="import-link">${esc(L.linkImportBtn)}</button>` +
      `</div>`,
    );
    parts.push(`</div>`);
    parts.push(`</div>`);

    // existing providers
    parts.push(`<div class="mm-card"><div class="mm-card-title">${esc(L.tabs.providers)}</div>`);
    if (p?.ok && p.providers.length) {
      parts.push(`<div class="mm-cards">`);
      for (const pr of p.providers) {
        const account = pr.signedIn
          ? `<span class="mm-badge mm-badge--ok"><span class="mm-dot mm-dot--ok" style="width:6px;height:6px"></span> ${esc(L.signedIn)}${pr.user ? ` · ${esc(pr.user)}` : ""}</span>`
          : pr.signedIn === false
            ? `<span class="mm-badge">${esc(L.notSignedIn)}</span>`
            : "";
        const meta = [];
        if (pr.host) meta.push(`${esc(L.colHost)} ${esc(pr.host)}`);
        if (pr.modelsTotal != null) meta.push(`${esc(L.colModels)} ${pr.modelsExposed ?? "—"} / ${pr.modelsTotal}`);
        if (pr.fetchedAgo) meta.push(`${esc(L.colFetched)} ${esc(pr.fetchedAgo)}`);
        const tr = testResults[pr.id];
        parts.push(
          `<div class="mm-card-item">` +
            `<div class="mm-card-head"><b>${esc(pr.name)}</b><code>${esc(pr.id)}</code>${account}` +
            `<span class="mm-card-actions"><button type="button" class="mm-button mm-btn-small mm-act-test" data-id="${esc(pr.id)}">${esc(L.testConn)}</button>` +
            `<button type="button" class="mm-button mm-btn-small mm-btn-danger" data-action="remove-provider" data-id="${esc(pr.id)}">${esc(L.removeBtn)}</button></span></div>` +
            (meta.length ? `<div class="mm-card-meta">${meta.join(" <span class=\"mm-dim\">·</span> ")}</div>` : "") +
            (pr.agents.length ? `<div class="mm-card-meta">${esc(L.colUsedBy)} ${pr.agents.map((x) => `<code>${esc(x)}</code>`).join(" ")}</div>` : "") +
            (tr ? `<div class="mm-card-meta ${tr.ok ? "mm-ok" : "mm-err"}">${esc(tr.ok ? L.testOk : L.testFail)}${tr.text ? ` — ${esc(tr.text)}` : ""}</div>` : "") +
            `</div>`,
        );
      }
      parts.push(`</div>`);
    } else if (p?.ok) {
      parts.push(`<div class="mm-note">${esc(zh ? "没有 provider（添加 provider 后显示）" : "No providers yet")}</div>`);
    } else {
      parts.push(`<div class="mm-note">${esc(p?.notInstalled ? L.notInstalled : L.readErr)}</div>`);
      if (p?.raw && p.raw.length) parts.push(`<pre class="mm-raw">${esc(p.raw.join("\n"))}</pre>`);
    }
    parts.push(`</div>`);

    // ---------- 订阅账号（原「账号」Tab 并入） ----------
    const a = data.accounts;
    parts.push(`<div class="mm-card"><div class="mm-card-title">${esc(L.accountsTitle)}</div>`);
    if (a?.ok && a.accounts.length) {
      parts.push(`<div class="mm-cards">`);
      for (const acc of a.accounts) {
        const wins = Array.isArray(acc.windows) ? acc.windows : [];
        parts.push(
          `<div class="mm-card-item">` +
            `<div class="mm-card-head"><b>${esc(acc.agent)}</b>${acc.plan ? `<span class="mm-badge">${esc(acc.plan)}</span>` : ""}${acc.user ? `<span class="mm-dim">${esc(acc.user)}</span>` : ""}` +
            `<span class="mm-card-actions"><button type="button" class="mm-button mm-btn-small" data-action="acc-refresh">${esc(L.refreshAccBtn)}</button><button type="button" class="mm-button mm-btn-small" data-action="acc-checkin">${esc(L.checkinBtn)}</button><button type="button" class="mm-button mm-btn-small mm-act-test" data-id="${esc(acc.agent)}">Test</button><button type="button" class="mm-button mm-btn-small mm-btn-danger mm-act-accdel" data-agent="${esc(acc.agent)}">Del</button></span></div>` +
            (acc.active === false ? `<div class="mm-card-meta mm-dim">inactive</div>` : "") +
            wins
              .map((w) => {
                const pct = quotaLeftPct(w);
                const cls = pct === null ? "ok" : pct > 0.3 ? "ok" : pct > 0.1 ? "warn" : "down";
                return `<div class="mm-q"><span class="mm-q-name">${esc(w.name || "")}</span>` +
                  `<span class="mm-bar"><span class="mm-bar-fill mm-bar--${cls}" style="width:${pct === null ? 100 : (pct * 100).toFixed(1)}%"></span></span>` +
                  `<span class="mm-q-val">${esc(w.display || (pct === null ? w.unit || "—" : `${Math.round(pct * 100)}%`))}</span>` +
                  (w.resetsAt ? `<span class="mm-dim">${esc(L.resets)} ${esc(fmtDate(w.resetsAt))}</span>` : "") +
                  `</div>`;
              })
              .join("") +
            `</div>`,
        );
      }
      parts.push(`</div>`);
    } else if (a?.ok) {
      parts.push(`<div class="mm-note">${esc(L.noAccounts)}</div>`);
    } else {
      parts.push(`<div class="mm-note">${esc(a?.notInstalled ? L.notInstalled : L.readErr)}</div>`);
    }
    parts.push(`</div>`);

    // 任务输出（登录/导入流式日志）
    parts.push(`<div class="mm-card"><div class="mm-card-title">${esc(L.taskLog)}</div><div id="mm-tasklog"></div></div>`);

    contentEl.innerHTML = parts.join("");
    renderTaskLogInto(contentEl.querySelector("#mm-tasklog"));

    // 账号卡片按钮事件
    for (const btn of contentEl.querySelectorAll('[data-action="acc-refresh"]')) {
      btn.addEventListener("click", async () => {
        const res = await invoke("accountOp", { op: "refresh", confirm: true }).catch(() => null);
        toast(res?.ok ? "✓" : "✗", Boolean(res?.ok));
      });
    }
    for (const btn of contentEl.querySelectorAll('[data-action="acc-checkin"]')) {
      btn.addEventListener("click", async () => {
        const res = await invoke("accountOp", { op: "checkin", confirm: true }).catch(() => null);
        toast(res?.ok ? "✓" : "✗", Boolean(res?.ok));
      });
    }
    for (const btn of contentEl.querySelectorAll(".mm-act-test")) {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.id;
        btn.disabled = true;
        btn.textContent = zh ? "测试中…" : "…";
        try {
          const res = await invoke("testProvider", { id, confirm: true });
          const last = res?.output?.slice(-2)?.join(" · ") || "";
          if (res?.ok) {
            toast(zh ? "✓ 连通" : "✓ OK", true);
            btn.textContent = zh ? "✓ 连通" : "✓ OK";
          } else {
            toast(`${zh ? "✗ 失败" : "✗ fail"} — ${String(res?.error || last || "").slice(0, 160)}`, false);
            btn.textContent = zh ? "✗ 失败" : "✗ fail";
          }
        } catch (err) {
          toast(zh ? "✗ 失败" : "✗ fail", false);
          btn.textContent = zh ? "✗ 失败" : "✗ fail";
        } finally {
          setTimeout(() => { btn.disabled = false; btn.textContent = zh ? "测试" : "Test"; }, 5000);
        }
      });
    }
    for (const btn of contentEl.querySelectorAll(".mm-act-accdel")) {
      btn.addEventListener("click", async () => {
        const agent = btn.dataset.agent;
        const okc = confirm(zh ? `Forget ${agent}?` : `Forget ${agent}?`);
        if (!okc) return;
        const res = await invoke("accountForget", { agent, confirm: true }).catch(() => null);
        toast(res?.ok ? "✓" : "✗", Boolean(res?.ok));
      });
    }
  }

  function renderMaintain() {
    const s = data.status;
    const parts = [];

    // ---------- 服务与日志（原「服务与日志」Tab 并入，默认折叠） ----------
    const lg = data.logs;
    parts.push(`<div class="mm-card">` +
      `<details class="mm-details" id="mm-maint-logdetails"${maintLogsOpen ? " open" : ""}>` +
        `<summary class="mm-card-title">${esc(L.maintainSvcTitle)}（点击展开）</summary>` +
        `<div class="mm-svc-row" id="mm-svc-row"></div>` +
        `<div class="mm-log-controls">` +
          `<button type="button" class="mm-button" data-action="log-pause">${esc(logPaused ? L.resume : L.pause)}</button>` +
          `<label class="mm-dim mm-log-limit"><input type="checkbox" id="mm-log-auto" ${logPaused ? "" : "checked"}/> ${esc(L.autoscroll)}</label>` +
          `<select id="mm-log-limit" class="mm-select">` +
          [50, 150, 300, 500].map((n) => `<option value="${n}"${n === logLimit ? " selected" : ""}>${n}</option>`).join("") +
          `</select>` +
          `<input id="mm-log-filter" class="mm-input" type="search" placeholder="${esc(L.filter)}" value="${esc(logFilter)}"/>` +
          `</div>` +
        (lg?.ok
          ? (() => {
              const f = logFilter.toLowerCase();
              const lines = f ? lg.lines.filter((l) => l.toLowerCase().includes(f)) : lg.lines;
              return `<pre class="mm-log" id="mm-log-pre">${esc(lines.length ? lines.join("\n") : L.noLogs)}</pre>`;
            })()
          : `<div class="mm-note mm-err">${esc(lg ? `${L.readErr}: ${lg.error || ""}` : L.loading)}</div>`) +
      `</details>` +
    `</div>`);

    // ---------- Profiles（原「Profiles」Tab 并入） ----------
    const pf = data.profiles;
    parts.push(`<div class="mm-card"><div class="mm-card-title">${esc(L.profilesTitle)}</div>`);
    if (pf?.ok && pf.profiles.length) {
      parts.push(`<div class="mm-cards">`);
      for (const pr of pf.profiles) {
        parts.push(
          `<div class="mm-card-item">` +
            `<div class="mm-card-head"><b>${esc(pr.name)}</b>` +
            `<span class="mm-card-actions">` +
            `<button type="button" class="mm-button mm-btn-small mm-btn-primary mm-pf-apply" data-name="${esc(pr.name)}">${esc(L.applyBtn)}</button>` +
            `<button type="button" class="mm-button mm-btn-small mm-pf-rename" data-name="${esc(pr.name)}">${esc(L.renameBtn)}</button>` +
            `<button type="button" class="mm-button mm-btn-small mm-btn-danger mm-pf-delete" data-name="${esc(pr.name)}">${esc(L.deleteBtn)}</button>` +
            `</span></div>` +
            (pr.detail ? `<div class="mm-card-meta mm-dim">${esc(pr.detail)}</div>` : "") +
            `</div>`,
        );
      }
      parts.push(`</div>`);
    } else if (pf?.ok) {
      parts.push(`<div class="mm-note">${esc(L.noProfiles)}</div>`);
    } else {
      parts.push(`<div class="mm-note">${esc(pf?.notInstalled ? L.notInstalled : L.readErr)}</div>`);
      if (pf?.raw) parts.push(`<pre class="mm-raw">${esc(pf.raw)}</pre>`);
    }
    parts.push(
      `<div class="mm-inline-form">` +
        `<input class="mm-input mm-pf-name" type="text" spellcheck="false" placeholder="${esc(L.profileNamePh)}"/>` +
        `<button type="button" class="mm-button mm-btn-primary mm-pf-save">${esc(L.saveSnapshot)}</button>` +
      `</div>`,
    );
    parts.push(`</div>`);

    parts.push(`<div class="mm-card"><div class="mm-card-title">${esc(L.maintainTitle)}</div>`);

    const installed = s?.installed !== false && s?.service?.unitFound !== false;
    parts.push(
      `<div class="mm-section">` +
        `<div class="mm-section-title">${esc(L.installTitle)}</div>` +
        `<div class="mm-note mm-dim">${esc(L.installDesc)}${s ? ` ${esc(zh ? "当前：" : "Currently: ")}${installed ? `v${esc(s.gateway?.version || "?")}` : esc(L.notInstalledNow)}` : ""}</div>` +
        `<div class="mm-inline-form">` +
          `<select class="mm-select mm-install-mode">` +
            `<option value="default">${esc(L.modeDefault)}</option>` +
            `<option value="gui">${esc(L.modeGui)}</option>` +
            `<option value="tui">${esc(L.modeTui)}</option>` +
          `</select>` +
          `<button type="button" class="mm-button mm-btn-primary" data-action="install-run">${esc(L.installBtn)}</button>` +
        `</div>` +
      `</div>`,
    );

    parts.push(
      `<div class="mm-section">` +
        `<div class="mm-section-title">${esc(L.updateTitle)}</div>` +
        (updateCheckText !== null ? `<pre class="mm-raw">${esc(updateCheckText)}</pre>` : `<div class="mm-note mm-dim">magpie update check</div>`) +
        `<div class="mm-inline-form">` +
          `<button type="button" class="mm-button" data-action="check-update">${esc(L.checkUpdate)}</button>` +
          `<button type="button" class="mm-button mm-btn-danger" data-action="update-run">${esc(L.updateBtn)}</button>` +
        `</div>` +
      `</div>`,
    );

    parts.push(`<div class="mm-section"><div class="mm-section-title">${esc(L.taskLog)}</div><div id="mm-tasklog"></div></div>`);

    // ---------- 跨机迁移（备份 / 恢复） ----------
    parts.push(`<div class="mm-section"><div class="mm-section-title">${esc(L.migrationTitle)}</div>` +
      `<div class="mm-section"><div class="mm-section-title">${esc(L.backupTitle)}</div>` +
        `<div class="mm-note mm-dim">${esc(L.backupDesc)}</div>` +
        `<label class="mm-note mm-keepdata"><input type="checkbox" class="mm-backup-signins"/> ${esc(L.signInsLabel)}</label>` +
        `<label class="mm-note mm-keepdata"><input type="checkbox" class="mm-backup-nokeys"/> ${esc(L.noKeysLabel)}</label>` +
        `<div class="mm-inline-form">` +
          `<input class="mm-input mm-backup-pass" type="password" spellcheck="false" autocomplete="off" placeholder="${esc(L.passphrasePh)}"/>` +
          `<button type="button" class="mm-button mm-btn-primary" data-action="backup-run">${esc(L.backupBtn)}</button>` +
        `</div>` +
      `</div>` +
      `<div class="mm-section mm-section-danger"><div class="mm-section-title">${esc(L.restoreTitle)}</div>` +
        `<div class="mm-inline-form">` +
          `<input class="mm-input mm-restore-file" type="text" spellcheck="false" placeholder="${esc(L.restoreFilePh)}"/>` +
        `</div>` +
        `<label class="mm-note mm-keepdata"><input type="checkbox" class="mm-restore-signins"/> ${esc(L.signInsLabel)}</label>` +
        `<label class="mm-note mm-keepdata"><input type="checkbox" class="mm-restore-noagents"/> ${esc(L.noAgentsLabel)}</label>` +
        `<div class="mm-inline-form">` +
          `<input class="mm-input mm-restore-pass" type="password" spellcheck="false" autocomplete="off" placeholder="${esc(L.passphrasePh)}"/>` +
          `<button type="button" class="mm-button mm-btn-danger" data-action="restore-run">${esc(L.restoreBtn)}</button>` +
        `</div>` +
      `</div>` +
    `</div>`);

    const affected = (data.agents?.ok ? data.agents.agents : []).filter((a) => a.connected).map((a) => a.name);
    parts.push(
      `<div class="mm-section mm-section-danger">` +
        `<div class="mm-section-title">${esc(L.uninstallTitle)}</div>` +
        `<div class="mm-note">${esc(L.uninstallDesc)}</div>` +
        (affected.length ? `<div class="mm-note"><b>${esc(L.affectedAgents)}:</b> ${affected.map((a) => `<code>${esc(a)}</code>`).join(" ")}</div>` : "") +
        `<label class="mm-note mm-keepdata"><input type="checkbox" class="mm-uninstall-keep"/> ${esc(L.keepData)}</label>` +
        `<div class="mm-inline-form">` +
          `<input class="mm-input mm-uninstall-word" type="text" spellcheck="false" placeholder="${esc(L.uninstallPhrase)}"/>` +
          `<button type="button" class="mm-button mm-btn-danger" data-action="uninstall-run">${esc(L.uninstallBtn)}</button>` +
        `</div>` +
      `</div>`,
    );

    parts.push(`</div>`);
    contentEl.innerHTML = parts.join("");

    const logDetails = contentEl.querySelector("#mm-maint-logdetails");
    logDetails?.addEventListener("toggle", () => {
      maintLogsOpen = logDetails.open;
    });

    renderTaskLogInto(contentEl.querySelector("#mm-tasklog"));

    // 服务控制按钮（确认门在 actions 里）
    const svcRow = contentEl.querySelector("#mm-svc-row");
    if (svcRow && data.status) {
      const active = data.status.service?.active === "active";
      svcRow.innerHTML =
        `<button type="button" class="mm-button mm-svc-btn" data-action="svc-start" ${active ? "disabled" : ""}>${esc(L.svcStart)}</button>` +
        `<button type="button" class="mm-button mm-btn-danger mm-svc-btn" data-action="svc-stop" ${!active ? "disabled" : ""}>${esc(L.svcStop)}</button>` +
        `<button type="button" class="mm-button mm-svc-btn" data-action="svc-restart" ${!active ? "disabled" : ""}>${esc(L.svcRestart)}</button>`;
    }

    // 日志控件（change/input 事件，手动刷新后保留状态）
    contentEl.querySelector("#mm-log-limit")?.addEventListener("change", (e) => {
      logLimit = Number(e.target.value) || 150;
    });
    contentEl.querySelector("#mm-log-filter")?.addEventListener("input", (e) => {
      logFilter = e.target.value;
      const f = logFilter.toLowerCase();
      const lines = data.logs?.ok ? (f ? data.logs.lines.filter((l) => l.toLowerCase().includes(f)) : data.logs.lines) : [];
      const pre2 = contentEl.querySelector("#mm-log-pre");
      if (pre2) pre2.textContent = lines.length ? lines.join("\n") : L.noLogs;
    });
  }

  const RENDERERS = {
    overview: renderOverview,
    agents: renderAgents,
    providers: renderProviders,
    maintain: renderMaintain,
  };

  /** Signature of the data the active tab renders — skip re-render when unchanged. */
  function renderSig() {
    switch (tab) {
      case "overview":
        return JSON.stringify([data.status, data.usage[usagePeriod], data.quotas, data.statusline, usagePeriod, data.usageReq, reqOpen]);
      case "agents":
        return JSON.stringify([data.agents, agentFormOpen, modelsCache]);
      case "providers":
        return JSON.stringify([data.providers, data.presets, providerMode, localFindings, testResults, data.accounts]);
      case "maintain":
        return JSON.stringify([
          data.status?.installed, data.status?.gateway?.version, data.status?.gateway?.reachable,
          data.status?.service?.active,
          data.agents?.ok ? data.agents.agents.map((a) => a.name + a.connected) : null,
          updateCheckText,
          taskLog ? [taskLog.taskId, taskLog.status, taskLog.nextSeq] : null,
          data.profiles,
          maintLogsOpen,
          data.logs ? [data.logs.lines.length, data.logs.lines.slice(-3), logPaused, logFilter, logLimit] : null,
        ]);
      default:
        return "";
    }
  }

  function findScrollParent(el) {
    let node = el?.parentElement;
    while (node && node !== document.body) {
      const oy = getComputedStyle(node).overflowY;
      if (/(auto|scroll|overlay)/.test(oy) && node.scrollHeight > node.clientHeight + 2) return node;
      node = node.parentElement;
    }
    return null;
  }

  function renderIfChanged() {
    // Never yank the DOM while the user is interacting: dialog open or an
    // input inside the page has focus (typing a profile name, filtering logs,
    // picking a model) — defer to the next tick instead.
    const dialogOpen = document.querySelector(".mm-dialog-overlay");
    const ae = document.activeElement;
    const typing =
      !dialogOpen &&
      ae &&
      contentEl.contains(ae) &&
      ["INPUT", "TEXTAREA", "SELECT"].includes(ae.tagName) &&
      ae.type !== "checkbox";
    if (dialogOpen || typing) return;
    const sig = renderSig();
    if (sig === (lastSig[tab] ?? "")) return;
    // live-data tabs (overview / usage): don't yank the DOM while the user has
    // scrolled down — data refreshes when they return to the top / re-enter.
    const live = tab === "overview";
    const scroller = findScrollParent(contentEl);
    const scrollTop = scroller ? scroller.scrollTop : null;
    if (live && scrollTop && scrollTop > 4) return;
    // live-data tabs re-render at most every 10s
    const minInterval = live ? 10000 : 0;
    if (Date.now() - (lastRenderAt[tab] || 0) < minInterval) return;
    lastSig[tab] = sig;
    lastRenderAt[tab] = Date.now();
    RENDERERS[tab]?.();
    if (scroller && scrollTop) scroller.scrollTop = scrollTop;
  }

  /* ---------------------------------------- delegated click actions */

  const refreshAgentsWithModels = async () => {
    data.agents = null;
    modelsCache = {};
    lastSig.agents = "";
    tick();
  };

  const actions = {
    "plugin-login": async (btn) => {
      const provider = contentEl.querySelector(".mm-login-provider")?.value.trim();
      if (!provider) return;
      const warn = zh
        ? "部分厂商（如腾讯）可能暂停检测到在非官方客户端使用的账号；继续登录？"
        : "Some vendors may suspend accounts seen used outside their own app; continue?";
      const ok = await askConfirm({ title: L.pluginLoginTitle, body: `${provider} — ${warn}`, danger: true, okLabel: L.startLogin, cancelLabel: L.cancel });
      if (!ok) return;
      try {
        const res = await invoke("pluginLogin", { provider, confirm: true });
        if (res?.ok && res.taskId) await startFollow(res.taskId, "providers");
        else toast(`${L.opFail}: ${String(res?.error || "").slice(0, 160)}`, false);
      } catch (err) {
        toast(`${L.opFail}: ${String(err?.message || err).slice(0, 160)}`, false);
      }
    },
    "accounts-add": async () => {
      const agent = contentEl.querySelector(".mm-add-agent")?.value;
      const host = contentEl.querySelector(".mm-add-ghe")?.value.trim();
      try {
        const res = await invoke("accountsAdd", { agent, host: host || undefined, confirm: true });
        if (res?.ok && res.taskId) await startFollow(res.taskId, "providers");
        else toast(`${L.opFail}: ${String(res?.error || "").slice(0, 160)}`, false);
      } catch (err) {
        toast(`${L.opFail}: ${String(err?.message || err).slice(0, 160)}`, false);
      }
    },
    "acc-refresh": () => {
      mutate("accountOp", { op: "refresh" }, { title: L.refreshAccBtn, body: "magpie accounts refresh", okLabel: L.refreshAccBtn, cancelLabel: L.cancel }, L.opOk);
    },
    "acc-checkin": () => {
      mutate("accountOp", { op: "checkin" }, { title: L.checkinBtn, body: "magpie accounts checkin", okLabel: L.checkinBtn, cancelLabel: L.cancel }, L.opOk);
    },
    "acc-switch-form": (btn) => {
      const form = contentEl.querySelector(".mm-sw-switchform");
      if (form) {
        form.style.display = form.style.display === "none" ? "flex" : "none";
        form.dataset.agent = btn.dataset.agent || "";
      }
    },
    "account-switch": async () => {
      const form = contentEl.querySelector(".mm-sw-switchform");
      const agent = form?.dataset.agent;
      const who = form?.querySelector(".mm-sw-who")?.value.trim();
      if (!agent || !who) return;
      const ok = await askConfirm({
        title: L.switchTitle,
        body: [`${agent} → `, { code: who }],
        okLabel: L.switchBtn,
        cancelLabel: L.cancel,
      });
      if (!ok) return;
      try {
        const res = await invoke("accountSwitch", { agent, who, confirm: true });
        if (res?.ok) {
          toast(L.opOk, true);
          data.accounts = null;
          lastSig.accounts = "";
          tick();
        } else toast(`${L.opFail}: ${String(res?.error || res?.output?.slice(-1)?.[0] || "").slice(0, 160)}`, false);
      } catch (err) {
        toast(`${L.opFail}: ${String(err?.message || err).slice(0, 160)}`, false);
      }
    },
    "backup-run": async () => {
      const passphrase = contentEl.querySelector(".mm-backup-pass")?.value || "";
      if (passphrase.length < 8) {
        toast(`${L.passphrasePh}`, false);
        return;
      }
      const signIns = contentEl.querySelector(".mm-backup-signins")?.checked === true;
      const noKeys = contentEl.querySelector(".mm-backup-nokeys")?.checked === true;
      const ok = await askConfirm({
        title: L.backupTitle,
        body: L.backupDesc,
        okLabel: L.backupBtn,
        cancelLabel: L.cancel,
      });
      if (!ok) return;
      try {
        const res = await invoke("backup", { passphrase, signIns, noKeys, confirm: true });
        if (res?.ok && res.taskId) {
          await startFollow(res.taskId, "maintain");
          toast(`${L.fileSaved}: ${res.file}`, true);
        } else toast(`${L.opFail}: ${String(res?.error || "").slice(0, 160)}`, false);
      } catch (err) {
        toast(`${L.opFail}: ${String(err?.message || err).slice(0, 160)}`, false);
      }
    },
    "restore-run": async () => {
      const file = contentEl.querySelector(".mm-restore-file")?.value.trim();
      const passphrase = contentEl.querySelector(".mm-restore-pass")?.value || "";
      if (!file) return;
      if (passphrase.length < 8) {
        toast(`${L.passphrasePh}`, false);
        return;
      }
      const signIns = contentEl.querySelector(".mm-restore-signins")?.checked === true;
      const noAgents = contentEl.querySelector(".mm-restore-noagents")?.checked === true;
      const ok = await askConfirm({
        title: L.restoreTitle,
        body: [L.restoreConfirmBody, { code: file }],
        danger: true,
        okLabel: L.restoreBtn,
        cancelLabel: L.cancel,
      });
      if (!ok) return;
      try {
        const res = await invoke("restore", { file, passphrase, signIns, noAgents, confirm: true });
        if (res?.ok && res.taskId) await startFollow(res.taskId, "maintain");
        else toast(`${L.opFail}: ${String(res?.error || "").slice(0, 160)}`, false);
      } catch (err) {
        toast(`${L.opFail}: ${String(err?.message || err).slice(0, 160)}`, false);
      }
    },
    "task-stdin": async () => {
      const input = contentEl.querySelector(".mm-task-stdin");
      const text = input?.value;
      if (!text || !taskLog?.taskId) return;
      input.value = "";
      await invoke("writeTaskStdin", { taskId: taskLog.taskId, text }).catch(() => {});
    },
    "mm-tab": (btn) => {
      tab = btn.dataset.tab;
      lastSig[tab] = "";
      renderTabbar();
      tick();
    },
    "mm-chip": (btn) => {
      if (btn.dataset.pmode) {
        providerMode = btn.dataset.pmode;
        lastSig[tab] = "";
        renderProviders();
        return;
      }
      usagePeriod = btn.dataset.period;
      lastSig[tab] = "";
      RENDERERS[tab]?.();
    },
    "add-provider": async () => {
      const key = contentEl.querySelector(".mm-add-key")?.value || "";
      const ok = await askConfirm({
        title: L.addConfirmTitle,
        body: L.addConfirmBody,
        okLabel: L.addBtn,
        cancelLabel: L.cancel,
      });
      if (!ok) return;
      if (providerMode === "preset") {
        const preset = contentEl.querySelector(".mm-add-preset")?.value;
        if (!preset) return;
        const res = await invoke("addProvider", { as: "preset", preset, key, confirm: true }).catch((err) => ({ ok: false, error: String(err?.message || err) }));
        if (res?.ok) {
          toast(L.opOk, true);
          data.providers = null;
          tick();
        } else toast(`${L.opFail}: ${String(res?.error || res?.output?.slice(-1)?.[0] || "").slice(0, 160)}`, false);
        return;
      }
      const name = contentEl.querySelector(".mm-add-name")?.value.trim();
      const url = contentEl.querySelector(".mm-add-url")?.value.trim();
      const models = contentEl.querySelector(".mm-add-models")?.value.trim() || "";
      const apiType = contentEl.querySelector(".mm-add-apitype")?.value || "";
      if (!name || !url) return;
      const res = await invoke("addProvider", { as: "custom", name, url, key, models, apiType, confirm: true }).catch((err) => ({ ok: false, error: String(err?.message || err) }));
      if (res?.ok) {
        toast(L.opOk, true);
        data.providers = null;
        tick();
      } else toast(`${L.opFail}: ${String(res?.error || res?.output?.slice(-1)?.[0] || "").slice(0, 160)}`, false);
    },
    "scan-configs": async () => {
      localFindings = { ok: true, findings: [] };
      renderProviders();
      try {
        localFindings = await invoke("scanLocalConfigs");
      } catch (err) {
        localFindings = { ok: false, findings: [], error: String(err?.message || err) };
      }
      lastSig[tab] = "";
      renderProviders();
    },
    "import-finding": async (btn) => {
      const f = (localFindings?.findings || []).find((x) => x.id === btn.dataset.id);
      const ok = await askConfirm({
        title: L.importConfirmTitle,
        body: [L.importConfirmBody, { code: f ? `${f.name || f.id} · ${f.url} · key ${f.keyMasked}` : btn.dataset.id }],
        okLabel: L.importBtn,
        cancelLabel: L.cancel,
      });
      if (!ok) return;
      const res = await invoke("importFinding", { findingId: btn.dataset.id, as: "custom", confirm: true }).catch((err) => ({ ok: false, error: String(err?.message || err) }));
      if (res?.ok) {
        toast(L.opOk, true);
        data.providers = null;
        localFindings = null;
        tick();
      } else toast(`${L.opFail}: ${String(res?.error || res?.output?.slice(-1)?.[0] || "").slice(0, 160)}`, false);
    },
    "import-finding-preset": async (btn) => {
      const f = (localFindings?.findings || []).find((x) => x.id === btn.dataset.id);
      const ok = await askConfirm({
        title: L.importConfirmTitle,
        body: [L.importConfirmBody, { code: f ? `${btn.dataset.preset} · ${f.url} · key ${f.keyMasked}` : `${btn.dataset.preset} · ${btn.dataset.id}` }],
        okLabel: L.importBtn,
        cancelLabel: L.cancel,
      });
      if (!ok) return;
      const res = await invoke("importFinding", { findingId: btn.dataset.id, as: "preset", preset: btn.dataset.preset, confirm: true }).catch((err) => ({ ok: false, error: String(err?.message || err) }));
      if (res?.ok) {
        toast(L.opOk, true);
        data.providers = null;
        localFindings = null;
        tick();
      } else toast(`${L.opFail}: ${String(res?.error || res?.output?.slice(-1)?.[0] || "").slice(0, 160)}`, false);
    },
    "import-link": async () => {
      const link = contentEl.querySelector(".mm-import-link")?.value.trim();
      if (!link) return;
      const ok = await askConfirm({
        title: L.linkImportBtn,
        body: [L.linkConfirmBody, { code: link.slice(0, 120) }],
        okLabel: L.linkImportBtn,
        cancelLabel: L.cancel,
      });
      if (!ok) return;
      const res = await invoke("importLink", { link, confirm: true }).catch((err) => ({ ok: false, error: String(err?.message || err) }));
      if (res?.ok) {
        toast(L.opOk, true);
        data.providers = null;
        tick();
      } else toast(`${L.opFail}: ${String(res?.error || res?.output?.slice(-1)?.[0] || "").slice(0, 200)}`, false);
    },
    "remove-provider": (btn) => {
      mutate(
        "removeProvider",
        { id: btn.dataset.id },
        { title: L.removeConfirmTitle, body: [btn.dataset.id, " — ", L.removeConfirmBody], danger: true, okLabel: L.removeBtn, cancelLabel: L.cancel },
        L.opOk,
      );
    },
    "mm-act-switch": async (btn) => {
      const id = btn.dataset.agent;
      if (agentFormOpen === id) {
        agentFormOpen = null;
      } else {
        agentFormOpen = id;
        if (!modelsCache[id]) {
          modelsCache[id] = await invoke("getModels", { agent: id }).catch(() => ({ ok: false, models: [] }));
        }
      }
      lastSig[tab] = "";
      renderAgents();
    },
    "mm-act-disconnect": (btn) => {
      mutate(
        "disconnectAgent",
        { agent: btn.dataset.agent },
        {
          title: L.confirmDisconnectTitle,
          body: [`${btn.dataset.name} — `, L.confirmDisconnectBody],
          danger: true,
          okLabel: L.disconnect,
          cancelLabel: L.cancel,
        },
        L.disconnected,
      );
    },
    "mm-sw-cancel": () => {
      agentFormOpen = null;
      lastSig[tab] = "";
      renderAgents();
    },
    "mm-sw-apply": async (btn) => {
      const id = btn.dataset.agent;
      const card = contentEl.querySelector(`.mm-card-item[data-agent="${CSS.escape(id)}"]`);
      const model = (card?.querySelector(".mm-sw-modelsel")?.value || "").trim();
      if (!model) return;
      const ok = await askConfirm({
        title: L.confirmSwitchTitle,
        body: [`${id} → `, { code: model }],
        okLabel: L.applyAction,
        cancelLabel: L.cancel,
      });
      if (!ok) return;
      btn.disabled = true;
      try {
        const res = await invoke("setAgentModel", { agent: id, model, confirm: true });
        if (res?.ok) {
          toast(L.switchOk, true);
          agentFormOpen = null;
          await refreshAgentsWithModels();
        } else {
          toast(`${L.switchFail}: ${String(res?.error || res?.output?.slice(-1)?.[0] || "").slice(0, 160)}`, false);
        }
      } catch (err) {
        toast(`${L.switchFail}: ${String(err?.message || err).slice(0, 160)}`, false);
      } finally {
        btn.disabled = false;
      }
    },
    "mm-act-test": async (btn) => {
      const id = btn.dataset.id;
      const ok = await askConfirm({
        title: `${L.testConn} · ${id}`,
        body: L.testConfirmBody,
        okLabel: L.testConn,
        cancelLabel: L.cancel,
      });
      if (!ok) return;
      btn.disabled = true;
      testResults[id] = { ok: null, text: L.testing };
      renderProviders();
      try {
        const res = await invoke("testProvider", { id, confirm: true });
        const last = res?.output?.slice(-2)?.join(" · ") || "";
        testResults[id] = { ok: Boolean(res?.ok), text: String(last).slice(0, 160) };
      } catch (err) {
        testResults[id] = { ok: false, text: String(err?.message || err).slice(0, 160) };
      } finally {
        renderProviders();
      }
    },
    "mm-pf-apply": (btn) => {
      mutate(
        "applyProfile",
        { name: btn.dataset.name },
        { title: L.confirmApplyTitle, body: [`${btn.dataset.name} — `, L.confirmApplyBody], danger: true, okLabel: L.applyBtn, cancelLabel: L.cancel },
        L.opOk,
      );
    },
    "mm-pf-delete": (btn) => {
      mutate(
        "deleteProfile",
        { name: btn.dataset.name },
        { title: L.confirmDeleteTitle, body: btn.dataset.name, danger: true, okLabel: L.deleteBtn, cancelLabel: L.cancel },
        L.opOk,
      );
    },
    "mm-pf-rename": async (btn) => {
      const oldName = btn.dataset.name;
      const input = contentEl.querySelector(".mm-pf-name")?.value.trim();
      const newName = input || window.prompt(`${L.confirmRenameTitle}: ${oldName}`, oldName);
      if (!newName || newName === oldName) return;
      mutate(
        "renameProfile",
        { oldName, newName },
        { title: L.confirmRenameTitle, body: [`${oldName} → `, { code: newName }], okLabel: L.renameBtn, cancelLabel: L.cancel },
        L.opOk,
      );
    },
    "mm-pf-save": async () => {
      const name = contentEl.querySelector(".mm-pf-name")?.value.trim();
      if (!name) return;
      mutate(
        "saveProfile",
        { name },
        { title: L.saveSnapshot, body: [{ code: name }], okLabel: L.saveSnapshot, cancelLabel: L.cancel },
        L.opOk,
      );
    },
    "svc-start": () => {
      mutate("serviceAction", { action: "start" }, { title: L.svcStart, body: L.svcStartConfirm, okLabel: L.svcStart, cancelLabel: L.cancel }, L.opOk);
    },
    "svc-stop": () => {
      mutate("serviceAction", { action: "stop" }, { title: L.svcStop, body: L.svcStopConfirm, danger: true, okLabel: L.svcStop, cancelLabel: L.cancel }, L.opOk);
    },
    "svc-restart": () => {
      mutate("serviceAction", { action: "restart" }, { title: L.svcRestart, body: L.svcRestartConfirm, danger: true, okLabel: L.svcRestart, cancelLabel: L.cancel }, L.opOk);
    },
    "log-pause": () => {
      logPaused = !logPaused;
      lastSig[tab] = "";
      tick();
    },
    "install-run": async () => {
      const mode = contentEl.querySelector(".mm-install-mode")?.value || "default";
      const ok = await askConfirm({
        title: L.installTitle,
        body: [L.installConfirmBody, { code: `sh install.sh${mode === "default" ? "" : ` --${mode}`}` }],
        danger: true,
        okLabel: L.installBtn,
        cancelLabel: L.cancel,
      });
      if (!ok) return;
      try {
        const res = await invoke("install", { mode, confirm: true });
        if (res?.ok && res.taskId) await startFollow(res.taskId);
        else toast(`${L.opFail}: ${String(res?.error || "").slice(0, 160)}`, false);
      } catch (err) {
        toast(`${L.opFail}: ${String(err?.message || err).slice(0, 160)}`, false);
      }
    },
    "check-update": async (btn) => {
      btn.disabled = true;
      updateCheckText = L.checking;
      renderMaintain();
      try {
        const res = await invoke("updateCheck");
        updateCheckOk = Boolean(res?.ok);
        updateCheckText = (res?.output || []).join("\n") || (res?.ok ? "" : String(res?.error || "check failed"));
      } catch (err) {
        updateCheckOk = false;
        updateCheckText = String(err?.message || err);
      } finally {
        lastSig[tab] = "";
        renderMaintain();
      }
    },
    "update-run": async () => {
      const ok = await askConfirm({ title: L.updateBtn, body: L.updateConfirmBody, danger: true, okLabel: L.updateBtn, cancelLabel: L.cancel });
      if (!ok) return;
      try {
        const res = await invoke("updateRun", { confirm: true });
        if (res?.ok && res.taskId) await startFollow(res.taskId);
        else toast(`${L.opFail}: ${String(res?.error || "").slice(0, 160)}`, false);
      } catch (err) {
        toast(`${L.opFail}: ${String(err?.message || err).slice(0, 160)}`, false);
      }
    },
    "uninstall-run": async () => {
      const word = contentEl.querySelector(".mm-uninstall-word")?.value.trim();
      if (word !== "uninstall") {
        toast(L.uninstallPhrase, false);
        return;
      }
      const keepData = contentEl.querySelector(".mm-uninstall-keep")?.checked === true;
      const ok = await askConfirm({
        title: L.uninstallTitle,
        body: [L.uninstallConfirmBody, { code: `magpie uninstall --yes${keepData ? " --keep-data" : ""}` }],
        danger: true,
        requireText: "uninstall",
        okLabel: L.uninstallBtn,
        cancelLabel: L.cancel,
      });
      if (!ok) return;
      try {
        const res = await invoke("uninstall", { confirmText: word, keepData });
        if (res?.ok && res.taskId) await startFollow(res.taskId);
        else toast(`${L.opFail}: ${String(res?.error || "").slice(0, 160)}`, false);
      } catch (err) {
        toast(`${L.opFail}: ${String(err?.message || err).slice(0, 160)}`, false);
      }
    },
    "stop-task": async () => {
      if (taskLog?.taskId) await invoke("stopTask", { taskId: taskLog.taskId }).catch(() => {});
    },
  };

  // Delegated on the page ROOT (not just content) so the tab bar is covered too;
  // survives the 3s polling re-render of every tab.
  root.addEventListener("click", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    for (const cls of Object.keys(actions)) {
      const t = target.closest(`.${cls}, [data-action="${cls.replace(/^mm-/, "")}"]`);
      if (t && root.contains(t)) {
        e.preventDefault();
        try {
          actions[cls](t);
        } catch (err) {
          console.warn("[magpie-manager] action failed:", cls, String(err?.stack || err).slice(0, 300));
        }
        return;
      }
    }
  });

  /* --------------------------------------------------------------- tick */

  async function tick() {
    if (disposed || busy) return;
    busy = true;
    try {
      const jobs = [invoke("getStatus")];
      if (tab === "overview") {
        jobs.push(
          invoke("getUsage", { period: usagePeriod }),
          invoke("getQuotas"),
          invoke("getStatusline"),
          invoke("getUsageRequests", { period: usagePeriod }),
        );

      } else if (tab === "agents") {
        jobs.push(invoke("getAgents"));
      } else if (tab === "providers") {
        jobs.push(invoke("getProviders"), invoke("getPresets"), invoke("getAccounts"));
      } else if (tab === "maintain") {
        jobs.push(invoke("getAgents"), invoke("getProfiles"));
        if (!logPaused) jobs.push(invoke("getLogs", { limit: logLimit }));
      }
      const [status, ...rest] = await Promise.all(jobs);
      if (disposed) return;
      data.status = status?.ok ? status : data.status;
      if (tab === "overview") {
        if (rest[0]?.ok || rest[0]?.stale) data.usage[usagePeriod] = rest[0];
        if (rest[1]?.ok || rest[1]?.stale) data.quotas = rest[1];
        data.statusline = rest[2]?.ok ? rest[2] : data.statusline;
        if (rest[3]?.ok) data.usageReq = rest[3];
        if (rest[4]?.ok) data.logs = rest[4];
      } else if (tab === "agents") {
        data.agents = rest[0];
      } else if (tab === "providers") {
        data.providers = rest[0];
        if (rest[1]?.ok) data.presets = rest[1];
        if (rest[2]?.ok) data.accounts = rest[2];
      } else if (tab === "maintain") {
        data.agents = rest[0];
        if (rest[1]?.ok) data.profiles = rest[1];
        if (rest[2]?.ok) data.logs = rest[2];
      }
      renderHeaderStatus();
      renderIfChanged();
    } catch (err) {
      console.warn("[magpie-manager] tick failed:", String(err?.stack || err).slice(0, 400));
      /* transient — next tick retries */
    } finally {
      busy = false;
    }
  }

  tick(); // initial load; afterwards only manual refresh re-fetches

  /* ------------------------------------------------------------ cleanup */

  return function dispose() {
    disposed = true;
    stopTaskTimer();
    root.replaceChildren();
  };
}
