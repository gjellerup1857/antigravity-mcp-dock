/**
 * Shared UI utilities, i18n (zh-TW / en), MCP form renderer, JSON preview renderer
 * & probe result renderer for both MCP Dock Inline Card and Side Panel.
 */

export const SERVER_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export const I18N = {
  "zh-TW": {
    appName: "MCP Dock",
    langToggle: "EN",
    newMcp: "+ 新增 MCP",
    pasteJson: "📋 貼上 JSON",
    refresh: "重新整理",
    workspaceLabel: "專案工作區",
    workspaceGlobalOnly: "僅全域模式（未偵測到專案）",
    workspacePlaceholder: "輸入專案絕對路徑...",
    workspaceSwitch: "切換",
    filterAll: "全部",
    filterProject: "專案",
    filterGlobal: "全域",
    filterPlugin: "外掛",
    searchServers: "搜尋 MCP 名稱、指令、URL 或快取工具...",
    scopeProjectPlugin: "專案外掛 (推薦 · App/CLI/IDE 全通)",
    scopeProjectConfig: "專案設定 (.agents/mcp_config.json)",
    scopeGlobal: "全域常駐 (~/.gemini/config/mcp_config.json)",
    badgeProjectPlugin: "專案外掛",
    badgeProjectConfig: "專案設定",
    badgeGlobal: "全域",
    badgeGlobalPlugin: "全域外掛 (唯讀)",
    badgeDisabled: "已停用",
    transportStdio: "Stdio 本地指令",
    transportHttp: "Streamable HTTP 遠端",
    tabForm: "表單建立",
    tabJson: "貼上 JSON 匯入",
    inlineTitle: "對話內聯建立／匯入 MCP Server",
    modalCreateTitle: "建立 MCP Server",
    modalEditTitle: "編輯 MCP Server",
    modalJsonTitle: "貼上 JSON 匯入 MCP Servers",
    fieldTemplate: "精選範本快速帶入",
    fieldName: "伺服器名稱（唯一識別碼）",
    fieldScope: "作用範圍",
    fieldTransport: "傳輸協定",
    fieldCommand: "執行指令（command）",
    fieldArgs: "啟動參數（args，每行一個參數）",
    fieldCwd: "工作目錄（cwd，選填）",
    fieldUrl: "遠端端點 URL（Streamable HTTP）",
    fieldUrlKeepHint: "原 URL 含查詢參數或憑證已遮罩；留空將保留原真實 URL。",
    fieldAuthProvider: "內建身分驗證（選填）",
    authNone: "無（使用自訂 Headers 或自動 OAuth）",
    authGoogle: "Google Credentials (gcloud ADC)",
    fieldEnv: "環境變數（env — 密鑰僅本機落盤，不經模型）",
    fieldHeaders: "HTTP 標頭（headers — 密鑰僅本機落盤，不經模型）",
    fieldTimeout: "逾時秒數（預設連線 300s / 呼叫 180s）",
    fieldEager: "Eager 預載核心工具（逗號分隔，選填）",
    fieldDisabledTools: "隱藏工具黑名單（disabledTools，逗號分隔）",
    btnAddRow: "+ 新增欄位",
    btnTest: "⚡ 測試連線",
    btnTesting: "探測中...",
    btnSave: "儲存 MCP Server",
    btnSaving: "儲存中...",
    btnCancel: "取消",
    btnPreviewJson: "🔍 預覽解析",
    btnImportJson: "匯入並儲存",
    btnConvertSse: "一鍵轉為 mcp-remote Stdio 橋接",
    btnEnable: "啟用",
    btnDisable: "停用",
    btnEdit: "編輯",
    btnToProject: "轉成單專案",
    btnToGlobal: "複製到全域",
    btnDelete: "刪除",
    btnConfirmDelete: "確認刪除？",
    kvKeyPh: "KEY（例如 API_KEY）",
    kvValPh: "輸入值（絕不送給模型）",
    kvKeepPh: "••••••（留空保留原值）",
    jsonPlaceholder: '{\n  "mcpServers": {\n    "sqlite-explorer": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-sqlite", "./app.db"]\n    }\n  }\n}',
    jsonHint: "支援標準 {\"mcpServers\": {...}}、多筆映射或單一伺服器物件；自動偵測不支援的 httpUrl 與舊版 /sse。",
    reloadNotice: "已寫入設定檔！請至左側欄 Customizations → MCP Servers 點擊重新整理，或開新對話後生效。",
    savedTitle: "已儲存 MCP Server：{name}",
    importedTitle: "已成功匯入 {count} 台 MCP Server",
    probeOkStdio: "✅ MCP 握手成功（{ms}ms）· {server} · 偵測到 {count} 支工具",
    probeOkHttp: "✅ MCP 握手成功（HTTP {status}，{ms}ms）· {server} · 偵測到 {count} 支工具",
    probeAuthRequired: "🔐 端點可達但需要認證（HTTP {status}，{ms}ms）— 尚未完成 MCP 握手",
    probeReachableError: "⚠️ 端點可達但非有效 MCP 回應（{ms}ms）：{error}",
    probeFail: "❌ 無法連線（{ms}ms）：{error}",
    configIssueTitle: "⚠️ 偵測到損壞或不可讀的設定檔（已保護原檔不覆寫，請先修復後重整）：",
    emptyServers: "尚未偵測到任何 MCP Server。點擊「+ 新增 MCP」、「貼上 JSON」，或在對話輸入 /new-mcp 立刻建立。",
    toastSaved: "已儲存 MCP「{name}」",
    toastDeleted: "已刪除 MCP「{name}」",
    toastToggled: "已更新「{name}」狀態",
    toastMigrated: "已遷移「{name}」至 {scope}",
    toastImported: "已匯入 {count} 台 MCP Server",
    errName: "名稱格式不合法（須由英數開頭，僅限英數、.、_、-）",
    errProjectNoWs: "目前未偵測到專案工作區，請先切換專案或改選全域常駐",
    errCommand: "Stdio 模式必須填寫執行指令（command）",
    errUrl: "HTTP 模式必須填寫合法的 http:// 或 https:// 端點 URL",
  },
  en: {
    appName: "MCP Dock",
    langToggle: "繁中",
    newMcp: "+ New MCP",
    pasteJson: "📋 Paste JSON",
    refresh: "Refresh",
    workspaceLabel: "Workspace",
    workspaceGlobalOnly: "Global Only (no workspace detected)",
    workspacePlaceholder: "Enter absolute workspace path...",
    workspaceSwitch: "Switch",
    filterAll: "All",
    filterProject: "Project",
    filterGlobal: "Global",
    filterPlugin: "Plugins",
    searchServers: "Search MCP servers by name, command, URL, or cached tool...",
    scopeProjectPlugin: "Project Plugin (Recommended · App/CLI/IDE)",
    scopeProjectConfig: "Project Config (.agents/mcp_config.json)",
    scopeGlobal: "Global (~/.gemini/config/mcp_config.json)",
    badgeProjectPlugin: "Project Plugin",
    badgeProjectConfig: "Project Config",
    badgeGlobal: "Global",
    badgeGlobalPlugin: "Global Plugin (RO)",
    badgeDisabled: "Disabled",
    transportStdio: "Stdio (Local)",
    transportHttp: "Streamable HTTP (Remote)",
    tabForm: "Builder Form",
    tabJson: "Paste JSON",
    inlineTitle: "Create / Import MCP Server in Chat",
    modalCreateTitle: "Create MCP Server",
    modalEditTitle: "Edit MCP Server",
    modalJsonTitle: "Import MCP Servers from JSON",
    fieldTemplate: "Quick Templates",
    fieldName: "Server Name (identifier)",
    fieldScope: "Scope",
    fieldTransport: "Transport",
    fieldCommand: "Command",
    fieldArgs: "Arguments (one per line)",
    fieldCwd: "Working Directory (optional)",
    fieldUrl: "Remote Endpoint URL (Streamable HTTP)",
    fieldUrlKeepHint: "Existing URL contains redacted query/credentials; leave blank to keep original.",
    fieldAuthProvider: "Built-in Auth Provider (optional)",
    authNone: "None (Custom Headers or automatic OAuth)",
    authGoogle: "Google Credentials (gcloud ADC)",
    fieldEnv: "Environment Variables (secrets stay local, never sent to model)",
    fieldHeaders: "HTTP Headers (secrets stay local, never sent to model)",
    fieldTimeout: "Timeout Seconds (default 300s connect / 180s call)",
    fieldEager: "Eager-loaded Core Tools (comma-separated, optional)",
    fieldDisabledTools: "Disabled Tools Denylist (comma-separated, optional)",
    btnAddRow: "+ Add Row",
    btnTest: "⚡ Test Connection",
    btnTesting: "Probing...",
    btnSave: "Save MCP Server",
    btnSaving: "Saving...",
    btnCancel: "Cancel",
    btnPreviewJson: "🔍 Validate & Preview",
    btnImportJson: "Import & Save",
    btnConvertSse: "Convert to mcp-remote Stdio Bridge",
    btnEnable: "Enable",
    btnDisable: "Disable",
    btnEdit: "Edit",
    btnToProject: "Move to Project",
    btnToGlobal: "Copy to Global",
    btnDelete: "Delete",
    btnConfirmDelete: "Confirm?",
    kvKeyPh: "KEY (e.g. API_KEY)",
    kvValPh: "Secret value (private)",
    kvKeepPh: "•••••• (leave blank to keep)",
    jsonPlaceholder: '{\n  "mcpServers": {\n    "sqlite-explorer": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-sqlite", "./app.db"]\n    }\n  }\n}',
    jsonHint: "Accepts standard {\"mcpServers\": {...}}, multi-server maps, or a single server object. Detects unsupported httpUrl and legacy /sse.",
    reloadNotice: "Saved! Refresh MCP Servers in Customizations or start a new conversation for tools to activate.",
    savedTitle: "Saved MCP Server: {name}",
    importedTitle: "Imported {count} MCP server(s)",
    probeOkStdio: "✅ MCP handshake succeeded ({ms}ms) · {server} · {count} tool(s) discovered",
    probeOkHttp: "✅ MCP handshake succeeded (HTTP {status}, {ms}ms) · {server} · {count} tool(s)",
    probeAuthRequired: "🔐 Endpoint reachable, authentication required (HTTP {status}, {ms}ms) — MCP handshake not verified",
    probeReachableError: "⚠️ Endpoint reachable, but MCP handshake failed ({ms}ms): {error}",
    probeFail: "❌ Unreachable ({ms}ms): {error}",
    configIssueTitle: "⚠️ Corrupted or unreadable config file(s) detected (original files preserved untouched; fix before saving):",
    emptyServers: "No MCP servers found. Click '+ New MCP', 'Paste JSON', or run /new-mcp in chat.",
    toastSaved: "Saved MCP '{name}'",
    toastDeleted: "Deleted MCP '{name}'",
    toastToggled: "Updated '{name}'",
    toastMigrated: "Migrated '{name}' to {scope}",
    toastImported: "Imported {count} MCP server(s)",
    errName: "Invalid server name (start with alphanumeric; allow a-z, 0-9, ., _, -)",
    errProjectNoWs: "No workspace detected; choose Global scope or select a project first",
    errCommand: "Stdio server requires a command executable",
    errUrl: "HTTP server requires a valid http:// or https:// URL",
  },
};

export function createTranslator(initialLocale = "") {
  let lang = String(initialLocale || navigator.language || "zh-TW").toLowerCase().startsWith("zh")
    ? "zh-TW"
    : "en";
  return {
    getLang: () => lang,
    setLang: (next) => {
      lang = next === "en" ? "en" : "zh-TW";
    },
    toggle: () => {
      lang = lang === "zh-TW" ? "en" : "zh-TW";
      return lang;
    },
    t: (key, vars = {}) => {
      const table = I18N[lang] || I18N["zh-TW"];
      let str = table[key] ?? I18N["zh-TW"][key] ?? key;
      for (const [k, v] of Object.entries(vars)) {
        str = str.replaceAll(`{${k}}`, String(v ?? ""));
      }
      return str;
    },
  };
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function createEmptyForm(hasWorkspace) {
  return {
    name: "",
    previousName: "",
    pluginName: "",
    scope: hasWorkspace ? "project-plugin" : "global",
    transport: "stdio",
    command: "",
    argsText: "",
    cwd: "",
    serverUrl: "",
    keepExistingUrl: false,
    urlHintMasked: "",
    authProviderType: "",
    envRows: [],
    headerRows: [],
    timeoutSeconds: "",
    eagerToolsText: "",
    disabledToolsText: "",
    disabled: false,
  };
}

export function formFromExistingServer(s) {
  return {
    name: s.name,
    previousName: s.name,
    pluginName: s.pluginName || "",
    scope: s.scope === "global-plugin" ? "global" : s.scope,
    transport: s.transport === "http" ? "http" : "stdio",
    command: s.command || "",
    argsText: (s.args || []).join("\n"),
    cwd: s.cwd || "",
    serverUrl: s.urlHasQueryOrAuth ? "" : s.displayUrl || "",
    keepExistingUrl: Boolean(s.urlHasQueryOrAuth),
    urlHintMasked: s.urlHasQueryOrAuth ? s.displayUrl : "",
    authProviderType: s.authProviderType || "",
    envRows: (s.envEntries || []).map((e) => ({ key: e.key, value: "", keepExisting: true })),
    headerRows: (s.headerEntries || []).map((h) => ({ key: h.key, value: "", keepExisting: true })),
    timeoutSeconds: s.timeoutSeconds != null ? String(s.timeoutSeconds) : "",
    eagerToolsText: (s.eagerTools || []).join(", "),
    disabledToolsText: (s.disabledTools || []).join(", "),
    disabled: Boolean(s.disabled),
  };
}

export function parseArgsText(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

export function validateMcpForm(form, hasWorkspace, t) {
  const name = String(form.name || "").trim();
  if (!SERVER_NAME_RE.test(name)) return t("errName");
  if ((form.scope === "project-plugin" || form.scope === "project-config") && !hasWorkspace) {
    return t("errProjectNoWs");
  }
  if (form.transport === "stdio") {
    if (!String(form.command || "").trim()) return t("errCommand");
  } else {
    const u = String(form.serverUrl || "").trim();
    if (!u && !form.keepExistingUrl) return t("errUrl");
    if (u && !/^https?:\/\/.+/i.test(u)) return t("errUrl");
  }
  return "";
}

export function buildSavePayloadFromForm(form, workspace) {
  const splitCsv = (s) =>
    String(s || "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  const timeoutVal = String(form.timeoutSeconds ?? "").trim();
  return {
    name: String(form.name || "").trim(),
    previousName: form.previousName || undefined,
    pluginName: form.pluginName || undefined,
    scope: form.scope,
    workspace,
    transport: form.transport,
    command: String(form.command || "").trim(),
    args: parseArgsText(form.argsText),
    cwd: String(form.cwd || "").trim() || undefined,
    serverUrl: String(form.serverUrl || "").trim(),
    keepExistingUrl: Boolean(form.keepExistingUrl && !String(form.serverUrl || "").trim()),
    authProviderType: form.authProviderType || undefined,
    envUpdates: (form.envRows || [])
      .filter((r) => String(r.key || "").trim())
      .map((r) => ({ key: r.key.trim(), value: r.value || "", keepExisting: Boolean(r.keepExisting) })),
    headerUpdates: (form.headerRows || [])
      .filter((r) => String(r.key || "").trim())
      .map((r) => ({ key: r.key.trim(), value: r.value || "", keepExisting: Boolean(r.keepExisting) })),
    timeoutSeconds: timeoutVal && /^-?\d+$/.test(timeoutVal) ? Number(timeoutVal) : null,
    eagerTools: splitCsv(form.eagerToolsText),
    disabledTools: splitCsv(form.disabledToolsText),
    disabled: Boolean(form.disabled),
  };
}

export function renderConfigIssuesHtml(issues, t) {
  if (!Array.isArray(issues) || issues.length === 0) return "";
  const rows = issues
    .map(
      (i) =>
        `<div style="margin-top:4px;font-family:var(--md-mono);font-size:11.5px;">[${escapeHtml(i.scope)}] ${escapeHtml(i.configPath)} — ${escapeHtml(i.error)}</div>`
    )
    .join("");
  return `<div class="banner banner-danger" role="alert"><strong>${escapeHtml(t("configIssueTitle"))}</strong>${rows}</div>`;
}

export function renderProbeResultHtml(probe, t) {
  if (!probe) return "";
  const status =
    probe.status ||
    (probe.authRequired ? "auth_required" : probe.ok ? "connected" : probe.reachable ? "reachable_error" : "unreachable");

  const toolsHtml = probe.tools?.length
    ? `<div class="tool-chips">${probe.tools
        .slice(0, 18)
        .map((x) => `<span class="tool-chip-ro">${escapeHtml(x)}</span>`)
        .join("")}${probe.tools.length > 18 ? `<span class="tool-chip-ro">+${probe.tools.length - 18} more</span>` : ""}</div>`
    : "";
  const noteHtml = probe.note ? `<div>${escapeHtml(probe.note)}</div>` : "";
  const warnHtml = (probe.warnings || [])
    .map((w) => `<div style="margin-top:2px;">⚠ ${escapeHtml(w)}</div>`)
    .join("");

  if (status === "connected" && probe.ok) {
    const serverLabel = probe.serverInfo?.name
      ? `${probe.serverInfo.name}${probe.serverInfo.version ? ` v${probe.serverInfo.version}` : ""}`
      : probe.transport === "http"
        ? "Streamable HTTP MCP"
        : "Stdio MCP";
    const headline =
      probe.transport === "stdio"
        ? t("probeOkStdio", {
            ms: probe.elapsedMs ?? 0,
            server: serverLabel,
            count: probe.toolCount ?? 0,
          })
        : t("probeOkHttp", {
            status: probe.httpStatus ?? 200,
            ms: probe.elapsedMs ?? 0,
            server: serverLabel,
            count: probe.toolCount ?? 0,
          });

    return `<div class="banner banner-success">
      <strong>${escapeHtml(headline)}</strong>
      ${noteHtml}
      ${toolsHtml}
      ${warnHtml}
    </div>`;
  }

  if (status === "auth_required") {
    const headline = t("probeAuthRequired", {
      status: probe.httpStatus ?? 401,
      ms: probe.elapsedMs ?? 0,
    });
    return `<div class="banner banner-warning">
      <strong>${escapeHtml(headline)}</strong>
      ${noteHtml}
      ${warnHtml}
    </div>`;
  }

  const failKey = status === "reachable_error" ? "probeReachableError" : "probeFail";
  return `<div class="banner banner-danger">
    <strong>${escapeHtml(t(failKey, { ms: probe.elapsedMs ?? 0, error: probe.error || "Unknown error" }))}</strong>
    ${noteHtml}
    ${warnHtml}
  </div>`;
}

export function renderMcpFormHtml({ t, form, templates, hasWorkspace, lockScope = false, compact = false }) {
  const tplHtml = (templates || [])
    .map(
      (tpl) =>
        `<button type="button" class="pill-btn" data-mcp-template="${escapeHtml(tpl.id)}">${escapeHtml(tpl.label)}</button>`
    )
    .join("");

  const renderKvRows = (rows, kind) => {
    const listHtml = (rows || [])
      .map(
        (r, idx) => `
          <div class="kv-row" data-kv-kind="${kind}" data-kv-idx="${idx}">
            <input type="text" data-kv-key="1" value="${escapeHtml(r.key || "")}" placeholder="${escapeHtml(t("kvKeyPh"))}" autocomplete="off" />
            <input type="password" data-kv-val="1" value="${escapeHtml(r.value || "")}" placeholder="${escapeHtml(r.keepExisting ? t("kvKeepPh") : t("kvValPh"))}" autocomplete="new-password" />
            <button type="button" class="btn btn-xs btn-danger" data-kv-remove="${kind}:${idx}">✕</button>
          </div>`
      )
      .join("");
    return `
      <div class="kv-list">${listHtml}</div>
      <div><button type="button" class="btn btn-xs" data-kv-add="${kind}">${escapeHtml(t("btnAddRow"))}</button></div>
    `;
  };

  const sseWarn =
    form.transport === "http" && /\/sse(\?|$|\/)/i.test(String(form.serverUrl || ""))
      ? `<div class="banner banner-warning">
           <div>⚠ Antigravity does not support legacy HTTP+SSE (/sse). Convert to official Streamable HTTP (/mcp) or use mcp-remote Stdio bridge.</div>
           <div><button type="button" class="btn btn-xs" data-action="convert-form-sse">${escapeHtml(t("btnConvertSse"))}</button></div>
         </div>`
      : "";

  return `
    <div class="form-field full">
      <div class="form-label"><span>${escapeHtml(t("fieldTemplate"))}</span></div>
      <div class="filter-pills">${tplHtml}</div>
    </div>

    <div class="form-grid">
      <div class="form-field">
        <label class="form-label" for="md-name">${escapeHtml(t("fieldName"))}</label>
        <input id="md-name" name="name" type="text" value="${escapeHtml(form.name || "")}" placeholder="e.g. sqlite-explorer" autocomplete="off" />
      </div>

      <div class="form-field">
        <label class="form-label" for="md-scope">${escapeHtml(t("fieldScope"))}</label>
        <select id="md-scope" name="scope" ${lockScope ? "disabled" : ""}>
          <option value="project-plugin" ${form.scope === "project-plugin" ? "selected" : ""} ${!hasWorkspace ? "disabled" : ""}>${escapeHtml(t("scopeProjectPlugin"))}</option>
          <option value="project-config" ${form.scope === "project-config" ? "selected" : ""} ${!hasWorkspace ? "disabled" : ""}>${escapeHtml(t("scopeProjectConfig"))}</option>
          <option value="global" ${form.scope === "global" || !hasWorkspace ? "selected" : ""}>${escapeHtml(t("scopeGlobal"))}</option>
        </select>
      </div>
    </div>

    <div class="form-field full">
      <div class="form-label"><span>${escapeHtml(t("fieldTransport"))}</span></div>
      <div class="filter-pills">
        <button type="button" class="pill-btn ${form.transport === "stdio" ? "active" : ""}" data-transport="stdio">${escapeHtml(t("transportStdio"))}</button>
        <button type="button" class="pill-btn ${form.transport === "http" ? "active" : ""}" data-transport="http">${escapeHtml(t("transportHttp"))}</button>
      </div>
    </div>

    ${
      form.transport === "stdio"
        ? `
      <div class="form-grid">
        <div class="form-field">
          <label class="form-label" for="md-cmd">${escapeHtml(t("fieldCommand"))}</label>
          <input id="md-cmd" name="command" type="text" value="${escapeHtml(form.command || "")}" placeholder="npx / node / python3" />
        </div>
        <div class="form-field">
          <label class="form-label" for="md-cwd">${escapeHtml(t("fieldCwd"))}</label>
          <input id="md-cwd" name="cwd" type="text" value="${escapeHtml(form.cwd || "")}" placeholder="/optional/working/dir" />
        </div>
      </div>
      <div class="form-field full">
        <label class="form-label" for="md-args">${escapeHtml(t("fieldArgs"))}</label>
        <textarea id="md-args" name="argsText" rows="${compact ? 3 : 4}" placeholder="-y&#10;@modelcontextprotocol/server-sqlite&#10;./app.db">${escapeHtml(form.argsText || "")}</textarea>
      </div>
      <div class="form-field full">
        <div class="form-label"><span>${escapeHtml(t("fieldEnv"))}</span></div>
        ${renderKvRows(form.envRows, "env")}
      </div>
    `
        : `
      <div class="form-field full">
        <label class="form-label" for="md-url">${escapeHtml(t("fieldUrl"))}</label>
        <input id="md-url" name="serverUrl" type="text" value="${escapeHtml(form.serverUrl || "")}" placeholder="${escapeHtml(form.keepExistingUrl ? form.urlHintMasked : "https://api.example.com/mcp")}" />
        ${form.keepExistingUrl ? `<span class="form-hint">${escapeHtml(t("fieldUrlKeepHint"))}</span>` : ""}
      </div>
      ${sseWarn}
      <div class="form-field full">
        <label class="form-label" for="md-auth">${escapeHtml(t("fieldAuthProvider"))}</label>
        <select id="md-auth" name="authProviderType">
          <option value="" ${!form.authProviderType ? "selected" : ""}>${escapeHtml(t("authNone"))}</option>
          <option value="google_credentials" ${form.authProviderType === "google_credentials" ? "selected" : ""}>${escapeHtml(t("authGoogle"))}</option>
        </select>
      </div>
      <div class="form-field full">
        <div class="form-label"><span>${escapeHtml(t("fieldHeaders"))}</span></div>
        ${renderKvRows(form.headerRows, "header")}
      </div>
    `
    }

    ${
      compact
        ? ""
        : `
      <div class="form-grid">
        <div class="form-field">
          <label class="form-label" for="md-timeout">${escapeHtml(t("fieldTimeout"))}</label>
          <input id="md-timeout" name="timeoutSeconds" type="number" value="${escapeHtml(form.timeoutSeconds || "")}" placeholder="180" />
        </div>
        <div class="form-field">
          <label class="form-label" for="md-eager">${escapeHtml(t("fieldEager"))}</label>
          <input id="md-eager" name="eagerToolsText" type="text" value="${escapeHtml(form.eagerToolsText || "")}" placeholder="read_query, list_tables" />
        </div>
        <div class="form-field full">
          <label class="form-label" for="md-distools">${escapeHtml(t("fieldDisabledTools"))}</label>
          <input id="md-distools" name="disabledToolsText" type="text" value="${escapeHtml(form.disabledToolsText || "")}" placeholder="drop_table" />
        </div>
      </div>
    `
    }
  `;
}

export function syncFormDom(container, form) {
  if (!container || !form) return;
  const val = (sel) => container.querySelector(sel)?.value;
  if (val('[name="name"]') !== undefined) form.name = val('[name="name"]');
  if (val('[name="scope"]') !== undefined) form.scope = val('[name="scope"]');
  if (val('[name="command"]') !== undefined) form.command = val('[name="command"]');
  if (val('[name="cwd"]') !== undefined) form.cwd = val('[name="cwd"]');
  if (val('[name="argsText"]') !== undefined) form.argsText = val('[name="argsText"]');
  if (val('[name="serverUrl"]') !== undefined) form.serverUrl = val('[name="serverUrl"]');
  if (val('[name="authProviderType"]') !== undefined) form.authProviderType = val('[name="authProviderType"]');
  if (val('[name="timeoutSeconds"]') !== undefined) form.timeoutSeconds = val('[name="timeoutSeconds"]');
  if (val('[name="eagerToolsText"]') !== undefined) form.eagerToolsText = val('[name="eagerToolsText"]');
  if (val('[name="disabledToolsText"]') !== undefined) form.disabledToolsText = val('[name="disabledToolsText"]');

  container.querySelectorAll(".kv-row").forEach((rowEl) => {
    const kind = rowEl.dataset.kvKind;
    const idx = Number(rowEl.dataset.kvIdx);
    const list = kind === "header" ? form.headerRows : form.envRows;
    if (!list || !list[idx]) return;
    list[idx].key = rowEl.querySelector("[data-kv-key]")?.value ?? list[idx].key;
    list[idx].value = rowEl.querySelector("[data-kv-val]")?.value ?? list[idx].value;
  });
}
