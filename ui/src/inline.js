/**
 * MCP Dock Inline Chat Card UI (<= 800px inline stream card for /new-mcp)
 * - Tab 1: Visual MCP Server Builder (Stdio & Streamable HTTP, private secrets, live Test Connection)
 * - Tab 2: Smart JSON Importer (paste any mcpServers JSON, detect legacy SSE/httpUrl, batch import)
 */

import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import {
  buildSavePayloadFromForm,
  createEmptyForm,
  createTranslator,
  escapeHtml,
  renderConfigIssuesHtml,
  renderMcpFormHtml,
  renderProbeResultHtml,
  syncFormDom,
  validateMcpForm,
} from "./shared.js";

const app = new App({ name: "MCP Dock Inline", version: "1.0.0" }, {});
const i18n = createTranslator();
const root = document.getElementById("root");

const state = {
  loaded: false,
  tab: "form", // "form" | "json"
  workspace: "",
  templates: [],
  configIssues: [],
  form: createEmptyForm(false),
  jsonText: "",
  jsonScope: "global",
  jsonPreview: null,
  probeResult: null,
  probing: false,
  saving: false,
  error: "",
  savedBanner: null,
  toast: null,
};

let toastTimer = null;

function showToast(msg, isError = false) {
  state.toast = { msg, isError };
  render();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    state.toast = null;
    render();
  }, 3200);
}

function applyBootstrap(sc) {
  if (!sc || sc.ok === false) return;
  state.loaded = true;
  state.workspace = sc.workspace || "";
  state.configIssues = sc.serversData?.configIssues || [];
  if (sc.meta?.templates) state.templates = sc.meta.templates;
  if (sc.initialTab === "json" || sc.initialTab === "form") state.tab = sc.initialTab;
  const defaultScope = state.workspace ? "project-plugin" : "global";
  state.jsonScope = defaultScope;

  if (sc.prefill) {
    const p = sc.prefill;
    state.form = {
      ...createEmptyForm(Boolean(state.workspace)),
      name: p.name || "",
      scope: p.scope || defaultScope,
      transport: p.transport === "http" ? "http" : "stdio",
      command: p.command || "",
      argsText: Array.isArray(p.args) ? p.args.join("\n") : "",
      serverUrl: p.serverUrl || "",
      envRows: (p.envKeys || []).map((k) => ({ key: k, value: "", keepExisting: false })),
      headerRows: (p.headerKeys || []).map((k) => ({ key: k, value: "", keepExisting: false })),
    };
  } else {
    state.form.scope = defaultScope;
  }
}

async function callServer(name, args = {}, { allowLogicalFail = false } = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  const sc = res?.structuredContent;
  if (res?.isError || (!allowLogicalFail && sc?.ok === false)) {
    throw new Error(sc?.error || res?.content?.[0]?.text || `Tool ${name} failed`);
  }
  return sc;
}

async function handleProbe() {
  syncFormDom(root, state.form);
  const err = validateMcpForm(state.form, Boolean(state.workspace), i18n.t);
  if (err) {
    state.error = err;
    render();
    return;
  }
  state.probing = true;
  state.error = "";
  state.probeResult = null;
  render();
  try {
    const payload = buildSavePayloadFromForm(state.form, state.workspace);
    const res = await callServer("md_test_connection", payload, { allowLogicalFail: true });
    state.probeResult = res;
  } catch (e) {
    state.probeResult = { ok: false, error: e.message, elapsedMs: 0 };
  } finally {
    state.probing = false;
    render();
  }
}

async function handleSaveForm() {
  syncFormDom(root, state.form);
  const err = validateMcpForm(state.form, Boolean(state.workspace), i18n.t);
  if (err) {
    state.error = err;
    render();
    return;
  }
  state.saving = true;
  state.error = "";
  render();
  try {
    const payload = buildSavePayloadFromForm(state.form, state.workspace);
    const res = await callServer("md_save_server", payload);
    state.savedBanner = {
      title: i18n.t("savedTitle", { name: res.name }),
      path: res.configPath,
      warnings: res.warnings || [],
    };
    showToast(i18n.t("toastSaved", { name: res.name }));
  } catch (e) {
    state.error = e.message;
  } finally {
    state.saving = false;
    render();
  }
}

async function handlePreviewJson() {
  state.jsonText = root.querySelector('[name="rawJson"]')?.value ?? state.jsonText;
  state.error = "";
  state.jsonPreview = null;
  try {
    const res = await callServer("md_preview_json", { rawJson: state.jsonText });
    state.jsonPreview = res;
  } catch (e) {
    state.error = e.message;
  }
  render();
}

async function handleImportJson() {
  state.jsonText = root.querySelector('[name="rawJson"]')?.value ?? state.jsonText;
  state.jsonScope = root.querySelector('[name="jsonScope"]')?.value ?? state.jsonScope;
  if ((state.jsonScope === "project-plugin" || state.jsonScope === "project-config") && !state.workspace) {
    state.error = i18n.t("errProjectNoWs");
    render();
    return;
  }
  state.saving = true;
  state.error = "";
  render();
  try {
    const res = await callServer("md_import_json", {
      rawJson: state.jsonText,
      scope: state.jsonScope,
      workspace: state.workspace,
    });
    const paths = (res.saved || []).map((s) => s.configPath).join(", ");
    state.savedBanner = {
      title: i18n.t("importedTitle", { count: res.importedCount }),
      path: paths,
      warnings: [],
    };
    showToast(i18n.t("toastImported", { count: res.importedCount }));
  } catch (e) {
    state.error = e.message;
  } finally {
    state.saving = false;
    render();
  }
}

function renderJsonTab(t) {
  const hasWs = Boolean(state.workspace);
  const previewHtml = state.jsonPreview
    ? `<div class="banner">
        <strong>Parsed ${state.jsonPreview.count} MCP server(s):</strong>
        ${(state.jsonPreview.previews || [])
          .map(
            (p) => `
            <div style="margin-top:4px;padding-top:4px;border-top:1px solid var(--md-border);">
              <div><code>${escapeHtml(p.name)}</code> (${escapeHtml(p.transport)}) — <code>${escapeHtml(p.summary)}</code></div>
              ${(p.warnings || []).map((w) => `<div style="color:var(--md-warning);">⚠ ${escapeHtml(w)}</div>`).join("")}
            </div>`
          )
          .join("")}
      </div>`
    : "";

  return `
    <div class="form-field full">
      <label class="form-label" for="md-json-scope">${escapeHtml(t("fieldScope"))}</label>
      <select id="md-json-scope" name="jsonScope">
        <option value="project-plugin" ${state.jsonScope === "project-plugin" ? "selected" : ""} ${!hasWs ? "disabled" : ""}>${escapeHtml(t("scopeProjectPlugin"))}</option>
        <option value="project-config" ${state.jsonScope === "project-config" ? "selected" : ""} ${!hasWs ? "disabled" : ""}>${escapeHtml(t("scopeProjectConfig"))}</option>
        <option value="global" ${state.jsonScope === "global" || !hasWs ? "selected" : ""}>${escapeHtml(t("scopeGlobal"))}</option>
      </select>
    </div>
    <div class="form-field full">
      <textarea name="rawJson" rows="9" placeholder="${escapeHtml(t("jsonPlaceholder"))}">${escapeHtml(state.jsonText)}</textarea>
      <span class="form-hint">${escapeHtml(t("jsonHint"))}</span>
    </div>
    ${previewHtml}
    ${state.error ? `<div class="form-error">${escapeHtml(state.error)}</div>` : ""}
    <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
      <button type="button" class="btn" data-action="preview-json">${escapeHtml(t("btnPreviewJson"))}</button>
      <button type="button" class="btn btn-primary" data-action="import-json" ${state.saving ? "disabled" : ""}>
        ${escapeHtml(state.saving ? t("btnSaving") : t("btnImportJson"))}
      </button>
    </div>
  `;
}

function render() {
  const t = i18n.t;
  const savedHtml = state.savedBanner
    ? `<div class="banner banner-success">
         <strong>${escapeHtml(state.savedBanner.title)}</strong>
         <div style="font-family:var(--md-mono);font-size:11px;">${escapeHtml(state.savedBanner.path)}</div>
         <div>${escapeHtml(t("reloadNotice"))}</div>
         ${(state.savedBanner.warnings || []).map((w) => `<div style="color:var(--md-warning);">⚠ ${escapeHtml(w)}</div>`).join("")}
       </div>`
    : "";

  root.innerHTML = `
    <header class="topbar">
      <div class="brand">
        <span class="brand-dot"></span>
        <span>${escapeHtml(t("inlineTitle"))}</span>
      </div>
      <div class="topbar-actions">
        <button type="button" class="pill-btn ${state.tab === "form" ? "active" : ""}" data-switch-tab="form">${escapeHtml(t("tabForm"))}</button>
        <button type="button" class="pill-btn ${state.tab === "json" ? "active" : ""}" data-switch-tab="json">${escapeHtml(t("tabJson"))}</button>
        <button type="button" class="btn btn-xs" data-action="toggle-lang">${escapeHtml(t("langToggle"))}</button>
      </div>
    </header>

    <main class="content">
      ${renderConfigIssuesHtml(state.configIssues, t)}
      ${savedHtml}
      ${
        state.tab === "form"
          ? `
            ${renderMcpFormHtml({
              t,
              form: state.form,
              templates: state.templates,
              hasWorkspace: Boolean(state.workspace),
              compact: true,
            })}
            ${renderProbeResultHtml(state.probeResult, t)}
            ${state.error ? `<div class="form-error">${escapeHtml(state.error)}</div>` : ""}
            <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:4px;">
              <button type="button" class="btn" data-action="test-conn" ${state.probing ? "disabled" : ""}>
                ${escapeHtml(state.probing ? t("btnTesting") : t("btnTest"))}
              </button>
              <button type="button" class="btn btn-primary" data-action="save-form" ${state.saving ? "disabled" : ""}>
                ${escapeHtml(state.saving ? t("btnSaving") : t("btnSave"))}
              </button>
            </div>
          `
          : renderJsonTab(t)
      }
    </main>

    ${state.toast ? `<div class="toast ${state.toast.isError ? "error" : ""}">${escapeHtml(state.toast.msg)}</div>` : ""}
  `;
}

root.addEventListener("click", async (e) => {
  const tabBtn = e.target.closest("[data-switch-tab]");
  if (tabBtn) {
    if (state.tab === "form") syncFormDom(root, state.form);
    else state.jsonText = root.querySelector('[name="rawJson"]')?.value ?? state.jsonText;
    state.tab = tabBtn.dataset.switchTab;
    state.error = "";
    render();
    return;
  }

  const tplBtn = e.target.closest("[data-mcp-template]");
  if (tplBtn) {
    syncFormDom(root, state.form);
    const tpl = state.templates.find((x) => x.id === tplBtn.dataset.mcpTemplate);
    if (tpl) {
      state.form = {
        ...state.form,
        name: tpl.name,
        transport: tpl.transport,
        command: tpl.command || "",
        argsText: (tpl.args || []).join("\n"),
        serverUrl: tpl.serverUrl || "",
        authProviderType: tpl.authProviderType || "",
        envRows: (tpl.envKeys || []).map((k) => ({ key: k, value: "", keepExisting: false })),
        headerRows: (tpl.headerKeys || []).map((k) => ({ key: k, value: "", keepExisting: false })),
      };
      state.probeResult = null;
      render();
    }
    return;
  }

  const trBtn = e.target.closest("[data-transport]");
  if (trBtn) {
    syncFormDom(root, state.form);
    state.form.transport = trBtn.dataset.transport;
    state.probeResult = null;
    render();
    return;
  }

  const addKv = e.target.closest("[data-kv-add]");
  if (addKv) {
    syncFormDom(root, state.form);
    const list = addKv.dataset.kvAdd === "header" ? state.form.headerRows : state.form.envRows;
    list.push({ key: "", value: "", keepExisting: false });
    render();
    return;
  }

  const remKv = e.target.closest("[data-kv-remove]");
  if (remKv) {
    syncFormDom(root, state.form);
    const [kind, idxStr] = remKv.dataset.kvRemove.split(":");
    const list = kind === "header" ? state.form.headerRows : state.form.envRows;
    list.splice(Number(idxStr), 1);
    render();
    return;
  }

  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const act = btn.dataset.action;

  if (act === "toggle-lang") {
    i18n.toggle();
    render();
  } else if (act === "convert-form-sse") {
    syncFormDom(root, state.form);
    const sseUrl = state.form.serverUrl.trim();
    state.form.transport = "stdio";
    state.form.command = "npx";
    state.form.argsText = ["-y", "mcp-remote", sseUrl].join("\n");
    state.form.serverUrl = "";
    render();
  } else if (act === "test-conn") {
    await handleProbe();
  } else if (act === "save-form") {
    await handleSaveForm();
  } else if (act === "preview-json") {
    await handlePreviewJson();
  } else if (act === "import-json") {
    await handleImportJson();
  }
});

function syncHostContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.locale) i18n.setLang(ctx.locale.toLowerCase().startsWith("zh") ? "zh-TW" : "en");
}

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applyBootstrap(result.structuredContent);
    render();
  }
};

app.onhostcontextchanged = (ctx) => {
  syncHostContext(ctx);
  render();
};

render();
await app.connect();
syncHostContext(app.getHostContext());
if (!state.loaded) {
  try {
    const sc = await callServer("md_get_state", {});
    applyBootstrap(sc);
  } catch {}
  render();
} else {
  render();
}
