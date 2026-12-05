/**
 * MCP Dock Side Panel & Sidebar Full-Page UI
 * - Layered MCP viewer (project-plugin, project-config, global, global-plugin)
 * - Live Stdio/HTTP connection testing per card
 * - Inline toggle disabled, edit (with secret preservation & eager/disabledTools),
 *   paste JSON importer modal, scope migration, and double-confirm safe delete.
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
  formFromExistingServer,
  renderConfigIssuesHtml,
  renderMcpFormHtml,
  renderProbeResultHtml,
  syncFormDom,
  validateMcpForm,
} from "./shared.js";

const app = new App({ name: "MCP Dock", version: "1.0.0" }, {});
const i18n = createTranslator();
const root = document.getElementById("root");

const state = {
  loaded: false,
  busy: false,
  workspace: "",
  recentWorkspaces: [],
  servers: [],
  configIssues: [],
  counts: { total: 0, project: 0, global: 0, plugin: 0, disabled: 0 },
  templates: [],
  scopeFilter: "all",
  search: "",
  confirmDeleteId: "",
  probesById: {}, // id -> { loading, result }
  modal: null, // { mode: 'create'|'edit'|'json', form, jsonText, jsonScope, jsonPreview, probeResult, probing, saving, error }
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
  }, 3400);
}

function applyBootstrap(sc) {
  if (!sc || sc.ok === false) return;
  state.loaded = true;
  state.workspace = sc.workspace || "";
  state.recentWorkspaces = sc.recentWorkspaces || [];
  state.servers = sc.serversData?.servers || [];
  state.configIssues = sc.serversData?.configIssues || [];
  state.counts = sc.serversData?.counts || { total: 0, project: 0, global: 0, plugin: 0, disabled: 0 };
  if (sc.meta?.templates) state.templates = sc.meta.templates;
}

async function callServer(name, args = {}, { allowLogicalFail = false } = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  const sc = res?.structuredContent;
  if (res?.isError || (!allowLogicalFail && sc?.ok === false)) {
    throw new Error(sc?.error || res?.content?.[0]?.text || `Tool ${name} failed`);
  }
  return sc;
}

async function refreshState(targetWorkspace = state.workspace) {
  state.busy = true;
  render();
  try {
    const sc = await callServer("md_get_state", { workspace: targetWorkspace || "" });
    applyBootstrap(sc);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    state.busy = false;
    render();
  }
}

function openCreateModal() {
  state.modal = {
    mode: "create",
    form: createEmptyForm(Boolean(state.workspace)),
    probeResult: null,
    probing: false,
    saving: false,
    error: "",
  };
  render();
}

function openEditModal(server) {
  state.modal = {
    mode: "edit",
    form: formFromExistingServer(server),
    probeResult: null,
    probing: false,
    saving: false,
    error: "",
  };
  render();
}

function openJsonModal() {
  state.modal = {
    mode: "json",
    jsonText: "",
    jsonScope: state.workspace ? "project-plugin" : "global",
    jsonPreview: null,
    saving: false,
    error: "",
  };
  render();
}

async function probeCard(server) {
  state.probesById[server.id] = { loading: true, result: null };
  render();
  try {
    const res = await callServer(
      "md_test_connection",
      {
        existing: true,
        name: server.name,
        scope: server.scope,
        workspace: state.workspace,
        pluginName: server.pluginName,
      },
      { allowLogicalFail: true }
    );
    state.probesById[server.id] = { loading: false, result: res };
  } catch (e) {
    state.probesById[server.id] = {
      loading: false,
      result: { ok: false, error: e.message, elapsedMs: 0 },
    };
  }
  render();
}

async function probeModal() {
  const modalEl = root.querySelector(".modal-panel");
  syncFormDom(modalEl, state.modal.form);
  const err = validateMcpForm(state.modal.form, Boolean(state.workspace), i18n.t);
  if (err) {
    state.modal.error = err;
    render();
    return;
  }
  state.modal.probing = true;
  state.modal.error = "";
  state.modal.probeResult = null;
  render();
  try {
    const payload = buildSavePayloadFromForm(state.modal.form, state.workspace);
    const res = await callServer("md_test_connection", payload, { allowLogicalFail: true });
    state.modal.probeResult = res;
  } catch (e) {
    state.modal.probeResult = { ok: false, error: e.message, elapsedMs: 0 };
  } finally {
    state.modal.probing = false;
    render();
  }
}

async function saveModal() {
  const modalEl = root.querySelector(".modal-panel");
  syncFormDom(modalEl, state.modal.form);
  const err = validateMcpForm(state.modal.form, Boolean(state.workspace), i18n.t);
  if (err) {
    state.modal.error = err;
    render();
    return;
  }
  state.modal.saving = true;
  state.modal.error = "";
  render();
  try {
    const payload = buildSavePayloadFromForm(state.modal.form, state.workspace);
    const res = await callServer("md_save_server", payload);
    if (res.state) applyBootstrap(res.state);
    state.modal = null;
    showToast(i18n.t("toastSaved", { name: res.name }));
  } catch (e) {
    state.modal.saving = false;
    state.modal.error = e.message;
    render();
  }
}

function getFilteredServers() {
  const q = state.search.trim().toLowerCase();
  return state.servers.filter((s) => {
    if (state.scopeFilter === "project" && s.scope !== "project-plugin" && s.scope !== "project-config") {
      return false;
    }
    if (state.scopeFilter === "global" && s.scope !== "global") return false;
    if (state.scopeFilter === "plugin" && s.scope !== "global-plugin") return false;
    if (!q) return true;
    const hay = `${s.name} ${s.command} ${s.displayUrl} ${(s.displayArgs || []).join(" ")} ${(s.cachedTools || []).join(" ")} ${s.pluginName || ""}`.toLowerCase();
    return hay.includes(q);
  });
}

function scopeBadgeHtml(s, t) {
  if (s.scope === "project-plugin") {
    return `<span class="badge badge-project">${escapeHtml(t("badgeProjectPlugin"))}</span>`;
  }
  if (s.scope === "project-config") {
    return `<span class="badge badge-project">${escapeHtml(t("badgeProjectConfig"))}</span>`;
  }
  if (s.scope === "global") {
    return `<span class="badge badge-global">${escapeHtml(t("badgeGlobal"))}</span>`;
  }
  return `<span class="badge badge-plugin">${escapeHtml(t("badgeGlobalPlugin"))}${s.pluginName ? ` · ${escapeHtml(s.pluginName)}` : ""}</span>`;
}

function renderServersList(t) {
  const list = getFilteredServers();
  if (!list.length) {
    return `<div class="empty-state">${escapeHtml(t("emptyServers"))}</div>`;
  }

  return list
    .map((s) => {
      const transportBadge =
        s.transport === "http"
          ? `<span class="badge badge-http">HTTP</span>`
          : `<span class="badge badge-stdio">Stdio</span>`;

      const cmdSummary =
        s.transport === "http"
          ? s.displayUrl || "(no url)"
          : `${s.command} ${(s.displayArgs || []).join(" ")}`.trim();

      const secretsMeta = [
        s.envEntries?.length ? `env: ${s.envEntries.map((e) => e.key).join(", ")}` : "",
        s.headerEntries?.length ? `headers: ${s.headerEntries.map((h) => h.key).join(", ")}` : "",
        s.authProviderType ? `auth: ${s.authProviderType}` : "",
        s.eagerTools?.length ? `eager: ${s.eagerTools.length}` : "",
      ]
        .filter(Boolean)
        .join(" · ");

      const probe = state.probesById[s.id];
      const probeHtml = probe?.result ? renderProbeResultHtml(probe.result, t) : "";

      const migrateBtn =
        s.scope === "global" && state.workspace
          ? `<button type="button" class="btn btn-xs" data-action="migrate" data-id="${escapeHtml(s.id)}" data-target="project-plugin" data-move="1">${escapeHtml(t("btnToProject"))}</button>`
          : (s.scope === "project-plugin" || s.scope === "project-config")
            ? `<button type="button" class="btn btn-xs" data-action="migrate" data-id="${escapeHtml(s.id)}" data-target="global" data-move="0">${escapeHtml(t("btnToGlobal"))}</button>`
            : "";

      return `
        <article class="card ${s.disabled ? "is-disabled" : ""}" data-server-id="${escapeHtml(s.id)}">
          <div class="card-head">
            <div class="card-title-row">
              <span class="card-title">${escapeHtml(s.name)}</span>
              ${scopeBadgeHtml(s, t)}
              ${transportBadge}
              ${s.disabled ? `<span class="badge badge-warning">${escapeHtml(t("badgeDisabled"))}</span>` : ""}
            </div>
            <span class="badge badge-mono">${s.cachedToolCount} tools${s.estTokens ? ` · ~${s.estTokens} tok` : ""}</span>
          </div>
          <div class="code-line">${escapeHtml(cmdSummary)}</div>
          ${secretsMeta ? `<div class="card-meta">${escapeHtml(secretsMeta)}</div>` : ""}
          ${(s.warnings || []).map((w) => `<div class="banner banner-warning">⚠ ${escapeHtml(w)}</div>`).join("")}
          ${probeHtml}
          <div class="card-actions">
            <button type="button" class="btn btn-primary btn-xs" data-action="probe" data-id="${escapeHtml(s.id)}" ${probe?.loading ? "disabled" : ""}>
              ${escapeHtml(probe?.loading ? t("btnTesting") : t("btnTest"))}
            </button>
            ${
              s.readonly
                ? ""
                : `
              <button type="button" class="btn btn-xs" data-action="toggle-disabled" data-id="${escapeHtml(s.id)}">
                ${escapeHtml(s.disabled ? t("btnEnable") : t("btnDisable"))}
              </button>
              <button type="button" class="btn btn-xs" data-action="edit" data-id="${escapeHtml(s.id)}">${escapeHtml(t("btnEdit"))}</button>
              ${migrateBtn}
              <button type="button" class="btn btn-xs btn-danger" data-action="delete" data-id="${escapeHtml(s.id)}">
                ${escapeHtml(state.confirmDeleteId === s.id ? t("btnConfirmDelete") : t("btnDelete"))}
              </button>
            `
            }
          </div>
        </article>
      `;
    })
    .join("");
}

function renderModal(t) {
  if (!state.modal) return "";
  const m = state.modal;

  if (m.mode === "json") {
    const hasWs = Boolean(state.workspace);
    const previewHtml = m.jsonPreview
      ? `<div class="banner">
          <strong>Parsed ${m.jsonPreview.count} server(s):</strong>
          ${(m.jsonPreview.previews || [])
            .map(
              (p) => `<div><code>${escapeHtml(p.name)}</code> (${escapeHtml(p.transport)}) — <code>${escapeHtml(p.summary)}</code></div>`
            )
            .join("")}
        </div>`
      : "";

    return `
      <div class="modal-backdrop" data-close-modal="1">
        <div class="modal-panel" role="dialog" aria-modal="true">
          <div class="modal-head">
            <span>${escapeHtml(t("modalJsonTitle"))}</span>
            <button type="button" class="btn btn-xs" data-close-modal="1">✕</button>
          </div>
          <div class="modal-body">
            <div class="form-field">
              <label class="form-label">${escapeHtml(t("fieldScope"))}</label>
              <select name="jsonScope">
                <option value="project-plugin" ${m.jsonScope === "project-plugin" ? "selected" : ""} ${!hasWs ? "disabled" : ""}>${escapeHtml(t("scopeProjectPlugin"))}</option>
                <option value="project-config" ${m.jsonScope === "project-config" ? "selected" : ""} ${!hasWs ? "disabled" : ""}>${escapeHtml(t("scopeProjectConfig"))}</option>
                <option value="global" ${m.jsonScope === "global" || !hasWs ? "selected" : ""}>${escapeHtml(t("scopeGlobal"))}</option>
              </select>
            </div>
            <textarea name="rawJson" rows="10" placeholder="${escapeHtml(t("jsonPlaceholder"))}">${escapeHtml(m.jsonText || "")}</textarea>
            <span class="form-hint">${escapeHtml(t("jsonHint"))}</span>
            ${previewHtml}
            ${m.error ? `<div class="form-error">${escapeHtml(m.error)}</div>` : ""}
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" data-action="modal-preview-json">${escapeHtml(t("btnPreviewJson"))}</button>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn" data-close-modal="1">${escapeHtml(t("btnCancel"))}</button>
              <button type="button" class="btn btn-primary" data-action="modal-import-json" ${m.saving ? "disabled" : ""}>
                ${escapeHtml(m.saving ? t("btnSaving") : t("btnImportJson"))}
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div class="modal-backdrop" data-close-modal="1">
      <div class="modal-panel" role="dialog" aria-modal="true">
        <div class="modal-head">
          <span>${escapeHtml(t(m.mode === "edit" ? "modalEditTitle" : "modalCreateTitle"))}</span>
          <button type="button" class="btn btn-xs" data-close-modal="1">✕</button>
        </div>
        <div class="modal-body">
          ${renderMcpFormHtml({
            t,
            form: m.form,
            templates: state.templates,
            hasWorkspace: Boolean(state.workspace),
            lockScope: m.mode === "edit",
            compact: false,
          })}
          ${renderProbeResultHtml(m.probeResult, t)}
          ${m.error ? `<div class="form-error">${escapeHtml(m.error)}</div>` : ""}
        </div>
        <div class="modal-foot">
          <button type="button" class="btn" data-action="modal-test" ${m.probing ? "disabled" : ""}>
            ${escapeHtml(m.probing ? t("btnTesting") : t("btnTest"))}
          </button>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn" data-close-modal="1">${escapeHtml(t("btnCancel"))}</button>
            <button type="button" class="btn btn-primary" data-action="modal-save" ${m.saving ? "disabled" : ""}>
              ${escapeHtml(m.saving ? t("btnSaving") : t("btnSave"))}
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function render() {
  const t = i18n.t;
  const wsOptions = [
    `<option value="">${escapeHtml(t("workspaceGlobalOnly"))}</option>`,
    ...state.recentWorkspaces.map(
      (w) =>
        `<option value="${escapeHtml(w.path)}" ${w.path === state.workspace ? "selected" : ""}>${escapeHtml(w.name)} — ${escapeHtml(w.path)}</option>`
    ),
  ].join("");

  root.innerHTML = `
    <header class="topbar">
      <div class="brand">
        <span class="brand-dot"></span>
        <span>${escapeHtml(t("appName"))}</span>
      </div>
      <div class="topbar-actions">
        <button type="button" class="btn btn-xs" data-action="toggle-lang">${escapeHtml(t("langToggle"))}</button>
        <button type="button" class="btn btn-xs" data-action="refresh" ${state.busy ? "disabled" : ""}>${escapeHtml(t("refresh"))}</button>
        <button type="button" class="btn btn-xs" data-action="open-json">${escapeHtml(t("pasteJson"))}</button>
        <button type="button" class="btn btn-primary btn-xs" data-action="open-create">${escapeHtml(t("newMcp"))}</button>
      </div>
    </header>

    <section class="ws-bar">
      <select class="ws-select" data-ws-select="1" aria-label="${escapeHtml(t("workspaceLabel"))}">${wsOptions}</select>
      <input type="text" data-ws-input="1" placeholder="${escapeHtml(t("workspacePlaceholder"))}" style="width:155px;" />
      <button type="button" class="btn btn-xs" data-action="switch-ws">${escapeHtml(t("workspaceSwitch"))}</button>
    </section>

    <div class="toolbar">
      <div class="filter-pills">
        <button type="button" class="pill-btn ${state.scopeFilter === "all" ? "active" : ""}" data-scope-filter="all">${escapeHtml(t("filterAll"))} (${state.counts.total})</button>
        <button type="button" class="pill-btn ${state.scopeFilter === "project" ? "active" : ""}" data-scope-filter="project">${escapeHtml(t("filterProject"))} (${state.counts.project})</button>
        <button type="button" class="pill-btn ${state.scopeFilter === "global" ? "active" : ""}" data-scope-filter="global">${escapeHtml(t("filterGlobal"))} (${state.counts.global})</button>
        <button type="button" class="pill-btn ${state.scopeFilter === "plugin" ? "active" : ""}" data-scope-filter="plugin">${escapeHtml(t("filterPlugin"))} (${state.counts.plugin})</button>
      </div>
      <input type="search" class="search-input" data-search="1" value="${escapeHtml(state.search)}" placeholder="${escapeHtml(t("searchServers"))}" />
    </div>

    <main class="content">
      ${renderConfigIssuesHtml(state.configIssues, t)}
      ${renderServersList(t)}
    </main>

    ${renderModal(t)}
    ${state.toast ? `<div class="toast ${state.toast.isError ? "error" : ""}">${escapeHtml(state.toast.msg)}</div>` : ""}
  `;
}

root.addEventListener("click", async (e) => {
  const closeModal = e.target.closest("[data-close-modal]");
  if (closeModal && (e.target === closeModal || closeModal.tagName === "BUTTON")) {
    state.modal = null;
    render();
    return;
  }

  const scopeBtn = e.target.closest("[data-scope-filter]");
  if (scopeBtn) {
    state.scopeFilter = scopeBtn.dataset.scopeFilter;
    render();
    return;
  }

  const tplBtn = e.target.closest("[data-mcp-template]");
  if (tplBtn && state.modal?.form) {
    syncFormDom(root.querySelector(".modal-panel"), state.modal.form);
    const tpl = state.templates.find((x) => x.id === tplBtn.dataset.mcpTemplate);
    if (tpl) {
      state.modal.form = {
        ...state.modal.form,
        name: tpl.name,
        transport: tpl.transport,
        command: tpl.command || "",
        argsText: (tpl.args || []).join("\n"),
        serverUrl: tpl.serverUrl || "",
        authProviderType: tpl.authProviderType || "",
        envRows: (tpl.envKeys || []).map((k) => ({ key: k, value: "", keepExisting: false })),
        headerRows: (tpl.headerKeys || []).map((k) => ({ key: k, value: "", keepExisting: false })),
      };
      render();
    }
    return;
  }

  const trBtn = e.target.closest("[data-transport]");
  if (trBtn && state.modal?.form) {
    syncFormDom(root.querySelector(".modal-panel"), state.modal.form);
    state.modal.form.transport = trBtn.dataset.transport;
    state.modal.probeResult = null;
    render();
    return;
  }

  const addKv = e.target.closest("[data-kv-add]");
  if (addKv && state.modal?.form) {
    syncFormDom(root.querySelector(".modal-panel"), state.modal.form);
    const list = addKv.dataset.kvAdd === "header" ? state.modal.form.headerRows : state.modal.form.envRows;
    list.push({ key: "", value: "", keepExisting: false });
    render();
    return;
  }

  const remKv = e.target.closest("[data-kv-remove]");
  if (remKv && state.modal?.form) {
    syncFormDom(root.querySelector(".modal-panel"), state.modal.form);
    const [kind, idxStr] = remKv.dataset.kvRemove.split(":");
    const list = kind === "header" ? state.modal.form.headerRows : state.modal.form.envRows;
    list.splice(Number(idxStr), 1);
    render();
    return;
  }

  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const act = btn.dataset.action;
  const id = btn.dataset.id || "";

  if (act === "toggle-lang") {
    i18n.toggle();
    render();
  } else if (act === "refresh") {
    await refreshState(state.workspace);
  } else if (act === "open-create") {
    openCreateModal();
  } else if (act === "open-json") {
    openJsonModal();
  } else if (act === "switch-ws") {
    const manual = root.querySelector("[data-ws-input]")?.value?.trim();
    const chosen = manual || root.querySelector("[data-ws-select]")?.value || "";
    await refreshState(chosen);
  } else if (act === "convert-form-sse" && state.modal?.form) {
    syncFormDom(root.querySelector(".modal-panel"), state.modal.form);
    const sseUrl = state.modal.form.serverUrl.trim();
    state.modal.form.transport = "stdio";
    state.modal.form.command = "npx";
    state.modal.form.argsText = ["-y", "mcp-remote", sseUrl].join("\n");
    state.modal.form.serverUrl = "";
    render();
  } else if (act === "modal-test") {
    await probeModal();
  } else if (act === "modal-save") {
    await saveModal();
  } else if (act === "modal-preview-json" && state.modal) {
    state.modal.jsonText = root.querySelector('[name="rawJson"]')?.value ?? "";
    state.modal.error = "";
    try {
      state.modal.jsonPreview = await callServer("md_preview_json", { rawJson: state.modal.jsonText });
    } catch (err) {
      state.modal.error = err.message;
      state.modal.jsonPreview = null;
    }
    render();
  } else if (act === "modal-import-json" && state.modal) {
    state.modal.jsonText = root.querySelector('[name="rawJson"]')?.value ?? "";
    state.modal.jsonScope = root.querySelector('[name="jsonScope"]')?.value ?? state.modal.jsonScope;
    state.modal.saving = true;
    state.modal.error = "";
    render();
    try {
      const res = await callServer("md_import_json", {
        rawJson: state.modal.jsonText,
        scope: state.modal.jsonScope,
        workspace: state.workspace,
      });
      if (res.state) applyBootstrap(res.state);
      state.modal = null;
      showToast(i18n.t("toastImported", { count: res.importedCount }));
    } catch (err) {
      state.modal.saving = false;
      state.modal.error = err.message;
      render();
    }
  } else if (act === "probe") {
    const s = state.servers.find((x) => x.id === id);
    if (s) await probeCard(s);
  } else if (act === "toggle-disabled") {
    const s = state.servers.find((x) => x.id === id);
    if (!s) return;
    try {
      const res = await callServer("md_toggle_disabled", {
        name: s.name,
        scope: s.scope,
        workspace: state.workspace,
        pluginName: s.pluginName,
        disabled: !s.disabled,
      });
      if (res.state) applyBootstrap(res.state);
      showToast(i18n.t("toastToggled", { name: s.name }));
    } catch (err) {
      showToast(err.message, true);
    }
  } else if (act === "edit") {
    const s = state.servers.find((x) => x.id === id);
    if (s) openEditModal(s);
  } else if (act === "migrate") {
    const s = state.servers.find((x) => x.id === id);
    const toScope = btn.dataset.target;
    const removeSource = btn.dataset.move === "1";
    if (!s) return;
    try {
      const res = await callServer("md_migrate_scope", {
        name: s.name,
        fromScope: s.scope,
        toScope,
        workspace: state.workspace,
        pluginName: s.pluginName,
        removeSource,
      });
      if (res.state) applyBootstrap(res.state);
      showToast(i18n.t("toastMigrated", { name: s.name, scope: toScope }));
    } catch (err) {
      showToast(err.message, true);
    }
  } else if (act === "delete") {
    const s = state.servers.find((x) => x.id === id);
    if (!s) return;
    if (state.confirmDeleteId !== id) {
      state.confirmDeleteId = id;
      render();
      return;
    }
    state.confirmDeleteId = "";
    try {
      const res = await callServer("md_delete_server", {
        name: s.name,
        scope: s.scope,
        workspace: state.workspace,
        pluginName: s.pluginName,
      });
      if (res.state) applyBootstrap(res.state);
      showToast(i18n.t("toastDeleted", { name: s.name }));
    } catch (err) {
      showToast(err.message, true);
    }
  }
});

root.addEventListener("change", async (e) => {
  if (e.target.matches("[data-ws-select]")) {
    await refreshState(e.target.value);
  }
});

root.addEventListener("input", (e) => {
  if (e.target.matches("[data-search]")) {
    state.search = e.target.value;
    const el = root.querySelector(".content");
    if (el) el.innerHTML = renderServersList(i18n.t);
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
  await refreshState("");
} else {
  render();
}
