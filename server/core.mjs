/**
 * MCP Dock Core Engine (zero runtime dependencies, cross-platform macOS/Linux/Windows)
 *
 * Security & Reliability Principles:
 *  - Strict secret masking on every read path (env values, HTTP headers, OAuth clientSecret,
 *    URL userinfo/query params, and sensitive CLI flag values are never returned to UI or LLM).
 *  - Lossless secret preservation on edit: unchanged masked keys keep their original on-disk
 *    secret values untouched.
 *  - Atomic file writes (temp file + rename) preserving existing `$schema` and sibling entries
 *    to coexist safely with Antigravity native UI and Skill Dock.
 *  - Real live connection probing (Stdio JSON-RPC initialize + tools/list; Streamable HTTP POST)
 *    with hard timeouts and guaranteed child-process cleanup.
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

export const SERVER_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
export const SLUG_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const PROJECT_PLUGIN_PREFIX = "md-mcp-";
export const VALID_SCOPES = ["project-plugin", "project-config", "global"];

const SENSITIVE_ARG_FLAG_RE =
  /^--?(api[-_]?key|token|access[-_]?token|auth|secret|password|passwd|key|pat|bearer|client[-_]?secret)$/i;
const SENSITIVE_INLINE_ARG_RE =
  /^(--?(?:api[-_]?key|token|access[-_]?token|auth|secret|password|passwd|pat|client[-_]?secret)=)(.+)$/i;

export const MCP_TEMPLATES = [
  {
    id: "sqlite-stdio",
    label: "SQLite / Local Stdio",
    name: "sqlite-explorer",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-sqlite", "--db-path", "./app.db"],
    envKeys: [],
    timeoutSeconds: 180,
    description: "Run a local Stdio MCP server via npx.",
  },
  {
    id: "node-script-stdio",
    label: "Custom Node Script (Stdio)",
    name: "my-local-mcp",
    transport: "stdio",
    command: "node",
    args: ["./scripts/mcp-server.mjs"],
    envKeys: ["API_KEY"],
    timeoutSeconds: 180,
    description: "Launch a local Node.js MCP server script.",
  },
  {
    id: "remote-http-bearer",
    label: "Streamable HTTP + Bearer",
    name: "my-remote-mcp",
    transport: "http",
    serverUrl: "https://api.example.com/mcp",
    headerKeys: ["Authorization"],
    timeoutSeconds: 180,
    description: "Connect to a remote Streamable HTTP MCP endpoint with custom Authorization header.",
  },
  {
    id: "google-adc-http",
    label: "Google Credentials (ADC)",
    name: "google-dev-knowledge",
    transport: "http",
    serverUrl: "https://developerknowledge.googleapis.com/mcp",
    authProviderType: "google_credentials",
    headerKeys: [],
    timeoutSeconds: 180,
    description: "Remote Google MCP authenticated via Application Default Credentials (gcloud ADC).",
  },
  {
    id: "legacy-sse-bridge",
    label: "Legacy SSE Bridge (mcp-remote)",
    name: "legacy-sse-bridge",
    transport: "stdio",
    command: "npx",
    args: ["-y", "mcp-remote", "https://example.com/sse"],
    envKeys: [],
    timeoutSeconds: 180,
    description: "Bridge legacy HTTP+SSE MCP servers into Antigravity via mcp-remote Stdio.",
  },
];

// ──────────────────────────────────────────────────────────────
// Safe IO & Validation Helpers
// ──────────────────────────────────────────────────────────────

export function safeReadText(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

export function safeReadJson(filePath, fallback = null) {
  const txt = safeReadText(filePath);
  if (txt == null) return fallback;
  try {
    return JSON.parse(txt);
  } catch {
    return fallback;
  }
}

export function atomicWriteText(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`
  );
  fs.writeFileSync(tmpPath, content, "utf8");
  fs.renameSync(tmpPath, filePath);
}

export function atomicWriteJson(filePath, data) {
  atomicWriteText(filePath, JSON.stringify(data, null, 2) + "\n");
}

export function validateServerName(raw) {
  const name = String(raw || "").trim();
  if (!name) return { ok: false, error: "MCP server name is required." };
  if (name.length > 64) return { ok: false, error: "Server name must be 64 characters or fewer." };
  if (name.includes("..") || name.includes("/") || name.includes("\\")) {
    return { ok: false, error: "Server name cannot contain path separators or '..'." };
  }
  if (!SERVER_NAME_RE.test(name)) {
    return {
      ok: false,
      error: "Server name must start with a-z/0-9 and contain only letters, digits, '.', '_', or '-'.",
    };
  }
  return { ok: true, name };
}

export function toPluginSlug(raw) {
  const slug = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 48);
  return slug && SLUG_NAME_RE.test(slug) ? slug : "custom-server";
}

export function maskSecretUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    const hadCredentials = Boolean(u.username || u.password);
    const hadQuery = Boolean(u.search);
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    let out = u.toString();
    if (hadCredentials || hadQuery) {
      out += " (query/credentials redacted)";
    }
    return out;
  } catch {
    return s.split("?")[0];
  }
}

export function maskSensitiveArgs(args) {
  if (!Array.isArray(args)) return [];
  const out = [];
  let maskNext = false;
  for (const item of args) {
    const str = String(item ?? "");
    if (maskNext) {
      out.push("••••••");
      maskNext = false;
      continue;
    }
    if (SENSITIVE_ARG_FLAG_RE.test(str)) {
      out.push(str);
      maskNext = true;
      continue;
    }
    const inlineMatch = str.match(SENSITIVE_INLINE_ARG_RE);
    if (inlineMatch) {
      out.push(`${inlineMatch[1]}••••••`);
      continue;
    }
    if (/^Bearer\s+\S+/i.test(str)) {
      out.push("Bearer ••••••");
      continue;
    }
    if (/^https?:\/\//i.test(str) && (str.includes("?") || str.includes("@"))) {
      out.push(maskSecretUrl(str));
      continue;
    }
    // Redact bare high-entropy token/API-key positional args (e.g. sk-..., ghp_..., AQ.Ab8RN6...)
    if (
      !str.startsWith("-") &&
      !str.includes("/") &&
      !str.includes("\\") &&
      !str.startsWith("@") &&
      (/^(?:sk|pk|ghp|gho|glpat|sbp|AIza|xox[baprs]|AQ\.)[A-Za-z0-9._-]{14,}$/.test(str) ||
        (str.length >= 28 &&
          /^[A-Za-z0-9._~+/-]+=*$/.test(str) &&
          /[A-Z]/.test(str) &&
          /[a-z]/.test(str) &&
          /[0-9]/.test(str)))
    ) {
      out.push("••••••");
      continue;
    }
    out.push(str);
  }
  return out;
}

export function redactTextSecrets(text) {
  return String(text || "")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1••••••")
    .replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)[^\s"']{6,}/gi, "$1••••••");
}

export function detectTransportAndWarnings(entry) {
  const warnings = [];
  if (!entry || typeof entry !== "object") {
    return { transport: "unknown", warnings: ["Invalid MCP server object."] };
  }
  if (entry.httpUrl && !entry.serverUrl && !entry.url) {
    warnings.push(
      "Legacy 'httpUrl' is not supported by Antigravity. Convert to 'serverUrl' (Streamable HTTP)."
    );
  }
  const url = String(entry.serverUrl || entry.url || entry.httpUrl || "").trim();
  const cmd = String(entry.command || "").trim();

  if (cmd) {
    return { transport: "stdio", warnings };
  }
  if (url) {
    if (/\/sse(\?|$|\/)/i.test(url)) {
      warnings.push(
        "Legacy HTTP+SSE (/sse) is not supported natively by Antigravity. Use a Streamable HTTP endpoint (often /mcp) or bridge via Stdio 'npx -y mcp-remote <url>'."
      );
    }
    return { transport: "http", warnings };
  }
  warnings.push("Server must specify either 'command' (Stdio) or 'serverUrl' (Streamable HTTP).");
  return { transport: "unknown", warnings };
}

/**
 * Sanitize a raw MCP server entry for safe UI / model display (zero secret values).
 */
export function sanitizeServerEntry(name, entry, extra = {}) {
  const { transport, warnings } = detectTransportAndWarnings(entry);
  const rawUrl = String(entry?.serverUrl || entry?.url || "").trim();
  const rawArgs = Array.isArray(entry?.args) ? entry.args.map(String) : [];
  const maskedArgs = maskSensitiveArgs(rawArgs);
  const argsHasMaskedSecrets = maskedArgs.some((v, idx) => v !== rawArgs[idx]);
  const envObj = entry?.env && typeof entry.env === "object" ? entry.env : {};
  const headersObj = entry?.headers && typeof entry.headers === "object" ? entry.headers : {};

  const eagerTools = [];
  if (entry?.tools && typeof entry.tools === "object") {
    for (const [toolName, cfg] of Object.entries(entry.tools)) {
      if (cfg && cfg.eager === true) eagerTools.push(toolName);
    }
  }

  return {
    id: `${extra.scope || "global"}:${extra.pluginName || ""}:${name}`,
    name,
    transport,
    command: String(entry?.command || ""),
    args: maskedArgs,
    displayArgs: maskedArgs,
    argsHasMaskedSecrets,
    cwd: String(entry?.cwd || ""),
    displayUrl: maskSecretUrl(rawUrl),
    urlHasQueryOrAuth: Boolean(rawUrl && (rawUrl.includes("?") || rawUrl.includes("@"))),
    authProviderType: String(entry?.authProviderType || ""),
    oauthConfigured: Boolean(entry?.oauth?.clientId),
    oauthClientIdHint: entry?.oauth?.clientId
      ? `${String(entry.oauth.clientId).slice(0, 6)}•••`
      : "",
    oauthHasSecret: Boolean(entry?.oauth?.clientSecret),
    envEntries: Object.keys(envObj).map((key) => ({
      key,
      hasValue: Boolean(envObj[key]),
      masked: "••••••",
    })),
    headerEntries: Object.keys(headersObj).map((key) => ({
      key,
      hasValue: Boolean(headersObj[key]),
      masked: "••••••",
    })),
    disabled: Boolean(entry?.disabled),
    timeoutSeconds:
      typeof entry?.timeoutSeconds === "number" ? entry.timeoutSeconds : null,
    enabledTools: Array.isArray(entry?.enabledTools) ? entry.enabledTools.map(String) : [],
    disabledTools: Array.isArray(entry?.disabledTools) ? entry.disabledTools.map(String) : [],
    eagerTools,
    warnings,
    scope: extra.scope || "global",
    readonly: Boolean(extra.readonly),
    pluginName: extra.pluginName || "",
    configPath: extra.configPath || "",
    cachedTools: extra.cachedTools || [],
    cachedToolCount: (extra.cachedTools || []).length,
    estTokens: extra.estTokens || 0,
  };
}

/**
 * Parse flexible pasted JSON formats into normalized `{ servers: [{ name, config, warnings }] }`.
 */
export function parseMcpJsonInput(rawText, fallbackName = "") {
  const txt = String(rawText || "").trim();
  if (!txt) throw new Error("JSON input is empty.");

  let parsed;
  try {
    parsed = JSON.parse(txt);
  } catch (err) {
    throw new Error(`Invalid JSON syntax: ${err.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("JSON must be an object (e.g. {\"mcpServers\": { ... }}).");
  }

  const map = {};
  if (parsed.mcpServers && typeof parsed.mcpServers === "object" && !Array.isArray(parsed.mcpServers)) {
    Object.assign(map, parsed.mcpServers);
  } else if (parsed.command || parsed.serverUrl || parsed.url || parsed.httpUrl) {
    const inferred = fallbackName.trim() || "imported-mcp";
    map[inferred] = parsed;
  } else {
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        map[k] = v;
      }
    }
  }

  const entries = Object.entries(map);
  if (!entries.length) {
    throw new Error("No MCP server definitions found inside the pasted JSON.");
  }

  const servers = entries.map(([rawName, rawCfg]) => {
    const check = validateServerName(rawName);
    const name = check.ok ? check.name : toPluginSlug(rawName);
    const normalized = { ...rawCfg };
    const { transport, warnings } = detectTransportAndWarnings(normalized);
    // Auto-normalize legacy `httpUrl` to `serverUrl` during import while preserving warning
    if (normalized.httpUrl && !normalized.serverUrl && !normalized.url) {
      normalized.serverUrl = normalized.httpUrl;
      delete normalized.httpUrl;
    }
    return {
      name,
      originalName: rawName,
      transport,
      config: normalized,
      warnings,
      sseBridgeSuggestion:
        transport === "http" && /\/sse(\?|$|\/)/i.test(String(normalized.serverUrl || normalized.url || ""))
          ? {
              command: "npx",
              args: ["-y", "mcp-remote", String(normalized.serverUrl || normalized.url)],
            }
          : null,
    };
  });

  return { ok: true, count: servers.length, servers };
}

export function estimateTokens(text) {
  const s = String(text || "");
  if (!s) return 0;
  return Math.max(1, Math.ceil(s.length / 4));
}

// ──────────────────────────────────────────────────────────────
// Main Manager Class
// ──────────────────────────────────────────────────────────────

export class McpDockManager {
  constructor(options = {}) {
    this.homeDir = options.homeDir || os.homedir();
    this.configDir = options.configDir || path.join(this.homeDir, ".gemini", "config");
    this.dataDir =
      options.dataDir ||
      process.env.PLUGIN_DATA ||
      path.join(this.homeDir, ".gemini", "antigravity", "plugin_data", "mcp-dock");
    this.cacheDirs = options.cacheDirs || [
      path.join(this.homeDir, ".gemini", "antigravity", "mcp"),
      path.join(this.homeDir, ".gemini", "antigravity-cli", "mcp"),
    ];
    this.sessionPath = path.join(this.dataDir, "active-session.json");
    this.projectsRoot = options.projectsRoot || path.join(this.configDir, "projects");
  }

  getGlobalConfigPath() {
    return path.join(this.configDir, "mcp_config.json");
  }

  getProjectConfigPath(workspace) {
    return path.join(workspace, ".agents", "mcp_config.json");
  }

  getProjectPluginDir(workspace, serverName) {
    const slug = toPluginSlug(serverName);
    return path.join(workspace, ".agents", "plugins", `${PROJECT_PLUGIN_PREFIX}${slug}`);
  }

  getActiveSession() {
    return safeReadJson(this.sessionPath, null);
  }

  resolveWorkspace(explicitWorkspace = "", mcpRoots = []) {
    const candidates = [];
    if (explicitWorkspace && typeof explicitWorkspace === "string") {
      candidates.push(explicitWorkspace.trim());
    }
    for (const root of mcpRoots || []) {
      const uri = typeof root === "string" ? root : root?.uri || "";
      if (uri.startsWith("file://")) {
        try {
          let fsPath = decodeURIComponent(new URL(uri).pathname);
          if (process.platform === "win32" && /^\/[A-Za-z]:/.test(fsPath)) fsPath = fsPath.slice(1);
          candidates.push(fsPath);
        } catch {}
      } else if (uri) {
        candidates.push(uri);
      }
    }
    const active = this.getActiveSession();
    if (active?.workspace) candidates.push(active.workspace);

    for (const c of candidates) {
      if (!c) continue;
      const resolved = path.resolve(c);
      try {
        if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) return resolved;
      } catch {}
    }
    return "";
  }

  discoverRecentWorkspaces(currentWorkspace = "") {
    const found = new Map();
    const add = (dir, source) => {
      if (!dir) return;
      const resolved = path.resolve(dir);
      try {
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return;
      } catch {
        return;
      }
      if (!found.has(resolved)) {
        found.set(resolved, {
          path: resolved,
          name: path.basename(resolved) || resolved,
          source,
        });
      }
    };

    if (currentWorkspace) add(currentWorkspace, "active");
    const active = this.getActiveSession();
    if (active?.workspace) add(active.workspace, "hook");

    try {
      if (fs.existsSync(this.projectsRoot)) {
        for (const item of fs.readdirSync(this.projectsRoot)) {
          if (!item.endsWith(".json")) continue;
          const data = safeReadJson(path.join(this.projectsRoot, item));
          const resources = data?.projectResources?.resources;
          if (Array.isArray(resources)) {
            for (const r of resources) {
              const uri = r?.folderUri || "";
              if (uri.startsWith("file://")) {
                try {
                  let fsPath = decodeURIComponent(new URL(uri).pathname);
                  if (process.platform === "win32" && /^\/[A-Za-z]:/.test(fsPath)) {
                    fsPath = fsPath.slice(1);
                  }
                  add(fsPath, "antigravity");
                } catch {}
              }
            }
          }
          const ws = data?.path || data?.workspacePath || data?.rootPath;
          if (ws) add(ws, "antigravity");
        }
      }
    } catch {}

    return [...found.values()].slice(0, 20);
  }

  // ──────────────────────────────────────────────────────────────
  // Cached Tool Schema Inspection
  // ──────────────────────────────────────────────────────────────

  inspectCachedTools(serverName, pluginName = "") {
    const lookupKeys = pluginName
      ? [`${pluginName}_${serverName}`, serverName]
      : [serverName];

    for (const cacheRoot of this.cacheDirs) {
      if (!cacheRoot || !fs.existsSync(cacheRoot)) continue;
      for (const key of lookupKeys) {
        const dir = path.join(cacheRoot, key);
        if (!fs.existsSync(dir)) continue;
        let files = [];
        try {
          files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
        } catch {
          continue;
        }
        const tools = [];
        let totalBytes = 0;
        for (const f of files) {
          const full = path.join(dir, f);
          const raw = safeReadText(full);
          if (!raw) continue;
          totalBytes += raw.length;
          try {
            const obj = JSON.parse(raw);
            tools.push(obj.name || f.slice(0, -5));
          } catch {
            tools.push(f.slice(0, -5));
          }
        }
        return {
          cachedTools: tools.sort(),
          estTokens: Math.ceil(totalBytes / 4),
        };
      }
    }
    return { cachedTools: [], estTokens: 0 };
  }

  // ──────────────────────────────────────────────────────────────
  // Layered Discovery (Project Plugin / Project Config / Global / Global Plugin)
  // ──────────────────────────────────────────────────────────────

  listServers(workspace = "") {
    const resolvedWs = workspace ? path.resolve(workspace) : "";
    const servers = [];

    // 1. Project plugin MCPs (<workspace>/.agents/plugins/*/mcp_config.json)
    if (resolvedWs) {
      const pPluginsDir = path.join(resolvedWs, ".agents", "plugins");
      if (fs.existsSync(pPluginsDir)) {
        for (const ent of fs.readdirSync(pPluginsDir, { withFileTypes: true })) {
          if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
          const cfgPath = path.join(pPluginsDir, ent.name, "mcp_config.json");
          const cfg = safeReadJson(cfgPath);
          if (!cfg?.mcpServers || typeof cfg.mcpServers !== "object") continue;
          const managedByMcpDock = ent.name.startsWith(PROJECT_PLUGIN_PREFIX);
          for (const [name, entry] of Object.entries(cfg.mcpServers)) {
            const cache = this.inspectCachedTools(name, ent.name);
            servers.push(
              sanitizeServerEntry(name, entry, {
                scope: "project-plugin",
                pluginName: ent.name,
                readonly: !managedByMcpDock,
                configPath: cfgPath,
                ...cache,
              })
            );
          }
        }
      }

      // 2. Project config MCPs (<workspace>/.agents/mcp_config.json)
      const projCfgPath = this.getProjectConfigPath(resolvedWs);
      const projCfg = safeReadJson(projCfgPath);
      if (projCfg?.mcpServers && typeof projCfg.mcpServers === "object") {
        for (const [name, entry] of Object.entries(projCfg.mcpServers)) {
          const cache = this.inspectCachedTools(name);
          servers.push(
            sanitizeServerEntry(name, entry, {
              scope: "project-config",
              readonly: false,
              configPath: projCfgPath,
              ...cache,
            })
          );
        }
      }
    }

    // 3. Global standalone MCPs (~/.gemini/config/mcp_config.json)
    const globalCfgPath = this.getGlobalConfigPath();
    const globalCfg = safeReadJson(globalCfgPath);
    if (globalCfg?.mcpServers && typeof globalCfg.mcpServers === "object") {
      for (const [name, entry] of Object.entries(globalCfg.mcpServers)) {
        const cache = this.inspectCachedTools(name);
        servers.push(
          sanitizeServerEntry(name, entry, {
            scope: "global",
            readonly: false,
            configPath: globalCfgPath,
            ...cache,
          })
        );
      }
    }

    // 4. Global plugin MCPs (~/.gemini/config/plugins/*/mcp_config.json) — read-only
    const gPluginsDir = path.join(this.configDir, "plugins");
    if (fs.existsSync(gPluginsDir)) {
      for (const ent of fs.readdirSync(gPluginsDir, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
        const cfgPath = path.join(gPluginsDir, ent.name, "mcp_config.json");
        const cfg = safeReadJson(cfgPath);
        if (!cfg?.mcpServers || typeof cfg.mcpServers !== "object") continue;
        for (const [name, entry] of Object.entries(cfg.mcpServers)) {
          const cache = this.inspectCachedTools(name, ent.name);
          servers.push(
            sanitizeServerEntry(name, entry, {
              scope: "global-plugin",
              pluginName: ent.name,
              readonly: true,
              configPath: cfgPath,
              ...cache,
            })
          );
        }
      }
    }

    const order = { "project-plugin": 0, "project-config": 1, global: 2, "global-plugin": 3 };
    servers.sort((a, b) => {
      if (order[a.scope] !== order[b.scope]) return order[a.scope] - order[b.scope];
      return a.name.localeCompare(b.name);
    });

    return {
      workspace: resolvedWs,
      servers,
      counts: {
        total: servers.length,
        project: servers.filter((s) => s.scope === "project-plugin" || s.scope === "project-config").length,
        global: servers.filter((s) => s.scope === "global").length,
        plugin: servers.filter((s) => s.scope === "global-plugin").length,
        disabled: servers.filter((s) => s.disabled).length,
      },
    };
  }

  /**
   * Read the raw (unmasked) on-disk entry for secret preservation during edit or live connection testing.
   * Never expose the return value directly to UI or model!
   */
  readRawEntryInternal({ name, scope, workspace = "", pluginName = "" }) {
    const resolvedWs = workspace ? path.resolve(workspace) : "";
    if (scope === "global") {
      const cfg = safeReadJson(this.getGlobalConfigPath(), {});
      return cfg?.mcpServers?.[name] || null;
    }
    if (scope === "project-config" && resolvedWs) {
      const cfg = safeReadJson(this.getProjectConfigPath(resolvedWs), {});
      return cfg?.mcpServers?.[name] || null;
    }
    if (scope === "project-plugin" && resolvedWs) {
      const dir = pluginName
        ? path.join(resolvedWs, ".agents", "plugins", pluginName)
        : this.getProjectPluginDir(resolvedWs, name);
      const cfg = safeReadJson(path.join(dir, "mcp_config.json"), {});
      return cfg?.mcpServers?.[name] || null;
    }
    if (scope === "global-plugin" && pluginName) {
      const cfg = safeReadJson(
        path.join(this.configDir, "plugins", pluginName, "mcp_config.json"),
        {}
      );
      return cfg?.mcpServers?.[name] || null;
    }
    return null;
  }

  /**
   * Build the final on-disk MCP server entry, preserving existing secrets for untouched keys.
   */
  buildEntryObject(payload, existingRaw = null) {
    const transport = payload.transport === "http" ? "http" : "stdio";
    const entry = {};

    if (transport === "stdio") {
      const cmd = String(payload.command || "").trim();
      if (!cmd) throw new Error("Stdio MCP server requires a 'command' executable.");
      entry.command = cmd;

      const existingArgs = Array.isArray(existingRaw?.args) ? existingRaw.args.map(String) : [];
      const args = Array.isArray(payload.args)
        ? payload.args
            .map((a, idx) => {
              const s = String(a);
              if (s.includes("••••••") && existingArgs[idx] !== undefined) {
                return existingArgs[idx];
              }
              return s;
            })
            .filter((a) => a.length > 0)
        : [];
      if (args.length > 0) entry.args = args;

      const cwd = String(payload.cwd || "").trim();
      if (cwd) entry.cwd = cwd;

      const env = this.mergeSecretMap(payload.envUpdates, payload.env, existingRaw?.env);
      if (Object.keys(env).length > 0) entry.env = env;
    } else {
      const rawInputUrl = String(payload.serverUrl || payload.url || "").trim();
      let finalUrl = rawInputUrl;
      if (!finalUrl && payload.keepExistingUrl && existingRaw) {
        finalUrl = String(existingRaw.serverUrl || existingRaw.url || "").trim();
      }
      if (!finalUrl) {
        throw new Error("Streamable HTTP MCP server requires a valid 'serverUrl'.");
      }
      try {
        const u = new URL(finalUrl);
        if (u.protocol !== "http:" && u.protocol !== "https:") {
          throw new Error("Remote MCP serverUrl must use http:// or https://.");
        }
      } catch (err) {
        throw new Error(`Invalid serverUrl: ${err.message}`);
      }
      entry.serverUrl = finalUrl;

      const headers = this.mergeSecretMap(
        payload.headerUpdates,
        payload.headers,
        existingRaw?.headers
      );
      if (Object.keys(headers).length > 0) entry.headers = headers;

      const authType = String(payload.authProviderType || "").trim();
      if (authType) entry.authProviderType = authType;

      if (payload.oauth && typeof payload.oauth === "object") {
        const cid = String(payload.oauth.clientId || "").trim() || existingRaw?.oauth?.clientId || "";
        const csec =
          String(payload.oauth.clientSecret || "").trim() ||
          (payload.oauth.keepExistingSecret ? existingRaw?.oauth?.clientSecret || "" : "");
        if (cid) {
          entry.oauth = { clientId: cid };
          if (csec) entry.oauth.clientSecret = csec;
        }
      } else if (existingRaw?.oauth && payload.preserveExistingOauth) {
        entry.oauth = existingRaw.oauth;
      }
    }

    if (payload.disabled === true) entry.disabled = true;

    if (
      payload.timeoutSeconds !== undefined &&
      payload.timeoutSeconds !== null &&
      payload.timeoutSeconds !== ""
    ) {
      const num = Number(payload.timeoutSeconds);
      if (Number.isInteger(num) && num !== 0) {
        entry.timeoutSeconds = num;
      }
    }

    const enabledTools = Array.isArray(payload.enabledTools)
      ? [...new Set(payload.enabledTools.map((x) => String(x || "").trim()).filter(Boolean))]
      : [];
    if (enabledTools.length > 0) entry.enabledTools = enabledTools;

    const disabledTools = Array.isArray(payload.disabledTools)
      ? [...new Set(payload.disabledTools.map((x) => String(x || "").trim()).filter(Boolean))]
      : [];
    if (disabledTools.length > 0) entry.disabledTools = disabledTools;

    const eagerTools = Array.isArray(payload.eagerTools)
      ? [...new Set(payload.eagerTools.map((x) => String(x || "").trim()).filter(Boolean))]
      : [];
    if (eagerTools.length > 0) {
      entry.tools = {};
      for (const t of eagerTools) entry.tools[t] = { eager: true };
    } else if (existingRaw?.tools && payload.preserveExistingToolsMap) {
      entry.tools = existingRaw.tools;
    }

    return entry;
  }

  mergeSecretMap(updates, directMap, existingMap) {
    const out = {};
    if (Array.isArray(updates)) {
      for (const row of updates) {
        const k = String(row?.key || "").trim();
        if (!k) continue;
        const val = String(row?.value ?? "");
        if (val) {
          out[k] = val;
        } else if (row?.keepExisting && existingMap && existingMap[k] !== undefined) {
          out[k] = existingMap[k];
        }
      }
      return out;
    }
    if (directMap && typeof directMap === "object") {
      for (const [k, v] of Object.entries(directMap)) {
        const key = String(k || "").trim();
        if (key && v !== undefined && v !== null && String(v) !== "") {
          out[key] = String(v);
        }
      }
    }
    return out;
  }

  // ──────────────────────────────────────────────────────────────
  // CRUD & Batch Import
  // ──────────────────────────────────────────────────────────────

  saveServer(payload) {
    const scope = VALID_SCOPES.includes(payload.scope) ? payload.scope : "project-plugin";
    const workspace = payload.workspace ? path.resolve(payload.workspace) : "";
    if ((scope === "project-plugin" || scope === "project-config") && (!workspace || !fs.existsSync(workspace))) {
      throw new Error("A valid workspace directory is required for project-scoped MCP servers.");
    }

    const nameCheck = validateServerName(payload.name);
    if (!nameCheck.ok) throw new Error(nameCheck.error);
    const name = nameCheck.name;

    const prevName = String(payload.previousName || "").trim();
    const existingRaw = this.readRawEntryInternal({
      name: prevName || name,
      scope,
      workspace,
      pluginName: payload.pluginName || "",
    });

    const entry = this.buildEntryObject(payload, existingRaw);
    const { warnings } = detectTransportAndWarnings(entry);
    let configPath = "";

    if (scope === "global") {
      configPath = this.getGlobalConfigPath();
      const doc = safeReadJson(configPath, {});
      const next = { ...(doc && typeof doc === "object" ? doc : {}) };
      if (!next.mcpServers || typeof next.mcpServers !== "object") next.mcpServers = {};
      if (prevName && prevName !== name) delete next.mcpServers[prevName];
      next.mcpServers[name] = entry;
      atomicWriteJson(configPath, next);
    } else if (scope === "project-config") {
      configPath = this.getProjectConfigPath(workspace);
      const doc = safeReadJson(configPath, {});
      const next = { ...(doc && typeof doc === "object" ? doc : {}) };
      if (!next.mcpServers || typeof next.mcpServers !== "object") next.mcpServers = {};
      if (prevName && prevName !== name) delete next.mcpServers[prevName];
      next.mcpServers[name] = entry;
      atomicWriteJson(configPath, next);
    } else {
      // project-plugin: self-contained valid Antigravity plugin under .agents/plugins/md-mcp-<slug>/
      const slug = toPluginSlug(name);
      const pluginId = `${PROJECT_PLUGIN_PREFIX}${slug}`;
      const pluginDir = path.join(workspace, ".agents", "plugins", pluginId);
      if (prevName && prevName !== name) {
        const oldDir = this.getProjectPluginDir(workspace, prevName);
        if (oldDir !== pluginDir && fs.existsSync(oldDir)) {
          fs.rmSync(oldDir, { recursive: true, force: true });
        }
      }
      const manifest = {
        $schema: "https://antigravity.google/schemas/v1/plugin.json",
        name: pluginId,
        displayName: `Project MCP: ${name}`,
        version: "1.0.0",
        description: `Project-scoped MCP server "${name}" managed by MCP Dock.`,
      };
      atomicWriteJson(path.join(pluginDir, "plugin.json"), manifest);
      configPath = path.join(pluginDir, "mcp_config.json");
      atomicWriteJson(configPath, { mcpServers: { [name]: entry } });
    }

    return {
      ok: true,
      name,
      scope,
      configPath,
      warnings,
      entry: sanitizeServerEntry(name, entry, { scope, configPath }),
    };
  }

  importFromJson({ rawJson, scope, workspace = "", fallbackName = "" }) {
    const parsed = parseMcpJsonInput(rawJson, fallbackName);
    const saved = [];
    for (const item of parsed.servers) {
      const cfg = item.config;
      const res = this.saveServer({
        name: item.name,
        scope,
        workspace,
        transport: item.transport === "http" ? "http" : "stdio",
        command: cfg.command,
        args: cfg.args,
        cwd: cfg.cwd,
        env: cfg.env,
        serverUrl: cfg.serverUrl || cfg.url,
        headers: cfg.headers,
        authProviderType: cfg.authProviderType,
        oauth: cfg.oauth,
        disabled: cfg.disabled,
        timeoutSeconds: cfg.timeoutSeconds,
        enabledTools: cfg.enabledTools,
        disabledTools: cfg.disabledTools,
        eagerTools:
          cfg.tools && typeof cfg.tools === "object"
            ? Object.entries(cfg.tools)
                .filter(([, v]) => v?.eager === true)
                .map(([k]) => k)
            : [],
      });
      saved.push(res);
    }
    return { ok: true, importedCount: saved.length, saved };
  }

  toggleDisabled({ name, scope, workspace = "", pluginName = "", disabled }) {
    const resolvedWs = workspace ? path.resolve(workspace) : "";
    const raw = this.readRawEntryInternal({ name, scope, workspace: resolvedWs, pluginName });
    if (!raw) throw new Error(`MCP server "${name}" (${scope}) not found.`);
    if (scope === "global-plugin") {
      throw new Error("Global plugin MCP servers are read-only here; manage them in Customizations.");
    }
    if (scope === "project-plugin" && pluginName && !pluginName.startsWith(PROJECT_PLUGIN_PREFIX)) {
      throw new Error(`Project plugin "${pluginName}" is not managed by MCP Dock.`);
    }

    const updated = { ...raw };
    if (disabled) updated.disabled = true;
    else delete updated.disabled;

    if (scope === "global") {
      const p = this.getGlobalConfigPath();
      const doc = safeReadJson(p, {});
      doc.mcpServers = doc.mcpServers || {};
      doc.mcpServers[name] = updated;
      atomicWriteJson(p, doc);
    } else if (scope === "project-config") {
      const p = this.getProjectConfigPath(resolvedWs);
      const doc = safeReadJson(p, {});
      doc.mcpServers = doc.mcpServers || {};
      doc.mcpServers[name] = updated;
      atomicWriteJson(p, doc);
    } else if (scope === "project-plugin") {
      const dir = pluginName
        ? path.join(resolvedWs, ".agents", "plugins", pluginName)
        : this.getProjectPluginDir(resolvedWs, name);
      const p = path.join(dir, "mcp_config.json");
      const doc = safeReadJson(p, { mcpServers: {} });
      doc.mcpServers[name] = updated;
      atomicWriteJson(p, doc);
    }

    return { ok: true, name, scope, disabled: Boolean(disabled) };
  }

  deleteServer({ name, scope, workspace = "", pluginName = "" }) {
    const resolvedWs = workspace ? path.resolve(workspace) : "";
    if (scope === "global-plugin") {
      throw new Error("Global plugin MCP servers cannot be deleted from MCP Dock.");
    }
    if (scope === "global") {
      const p = this.getGlobalConfigPath();
      const doc = safeReadJson(p);
      if (!doc?.mcpServers?.[name]) throw new Error(`Global MCP server "${name}" not found.`);
      delete doc.mcpServers[name];
      atomicWriteJson(p, doc);
      return { ok: true, name, scope };
    }
    if (scope === "project-config") {
      const p = this.getProjectConfigPath(resolvedWs);
      const doc = safeReadJson(p);
      if (!doc?.mcpServers?.[name]) throw new Error(`Project config MCP server "${name}" not found.`);
      delete doc.mcpServers[name];
      atomicWriteJson(p, doc);
      return { ok: true, name, scope };
    }
    if (scope === "project-plugin") {
      const dirName = pluginName || `${PROJECT_PLUGIN_PREFIX}${toPluginSlug(name)}`;
      if (!dirName.startsWith(PROJECT_PLUGIN_PREFIX)) {
        throw new Error(`Refusing to delete non-MCP-Dock plugin "${dirName}".`);
      }
      const dir = path.join(resolvedWs, ".agents", "plugins", dirName);
      if (!fs.existsSync(dir)) throw new Error(`Project plugin "${dirName}" not found.`);
      fs.rmSync(dir, { recursive: true, force: true });
      return { ok: true, name, scope };
    }
    throw new Error(`Unsupported scope: ${scope}`);
  }

  migrateScope({ name, fromScope, toScope, workspace = "", pluginName = "", removeSource = false }) {
    const resolvedWs = workspace ? path.resolve(workspace) : "";
    const raw = this.readRawEntryInternal({
      name,
      scope: fromScope,
      workspace: resolvedWs,
      pluginName,
    });
    if (!raw) throw new Error(`Source MCP server "${name}" (${fromScope}) not found.`);
    if (!VALID_SCOPES.includes(toScope)) throw new Error(`Invalid target scope: ${toScope}`);

    const { transport } = detectTransportAndWarnings(raw);
    const saved = this.saveServer({
      name,
      scope: toScope,
      workspace: resolvedWs,
      transport: transport === "http" ? "http" : "stdio",
      command: raw.command,
      args: raw.args,
      cwd: raw.cwd,
      env: raw.env,
      serverUrl: raw.serverUrl || raw.url,
      headers: raw.headers,
      authProviderType: raw.authProviderType,
      oauth: raw.oauth,
      disabled: raw.disabled,
      timeoutSeconds: raw.timeoutSeconds,
      enabledTools: raw.enabledTools,
      disabledTools: raw.disabledTools,
      eagerTools:
        raw.tools && typeof raw.tools === "object"
          ? Object.entries(raw.tools)
              .filter(([, v]) => v?.eager === true)
              .map(([k]) => k)
          : [],
    });

    if (removeSource && fromScope !== toScope && fromScope !== "global-plugin") {
      this.deleteServer({ name, scope: fromScope, workspace: resolvedWs, pluginName });
    }
    return saved;
  }

  // ──────────────────────────────────────────────────────────────
  // Real Live Connection Probing (Stdio JSON-RPC & Streamable HTTP)
  // ──────────────────────────────────────────────────────────────

  async testConnection(payload) {
    const startMs = Date.now();
    let entry;
    if (payload.existing && payload.name && payload.scope) {
      entry = this.readRawEntryInternal({
        name: payload.name,
        scope: payload.scope,
        workspace: payload.workspace || "",
        pluginName: payload.pluginName || "",
      });
      if (!entry) throw new Error(`MCP server "${payload.name}" not found.`);
    } else {
      const existingRaw =
        payload.previousName && payload.scope
          ? this.readRawEntryInternal({
              name: payload.previousName,
              scope: payload.scope,
              workspace: payload.workspace || "",
              pluginName: payload.pluginName || "",
            })
          : null;
      entry = this.buildEntryObject(payload, existingRaw);
    }

    const { transport, warnings } = detectTransportAndWarnings(entry);
    if (transport === "stdio") {
      return this.probeStdioServer(entry, startMs, warnings);
    }
    if (transport === "http") {
      return this.probeHttpServer(entry, startMs, warnings);
    }
    return {
      ok: false,
      reachable: false,
      elapsedMs: Date.now() - startMs,
      error: warnings[0] || "Unknown transport configuration.",
      warnings,
    };
  }

  probeStdioServer(entry, startMs, warnings = []) {
    return new Promise((resolve) => {
      const timeoutMs = 5500;
      let settled = false;
      let stdoutBuf = "";
      let stderrBuf = "";
      let serverInfo = null;
      let tools = [];

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          child?.kill("SIGKILL");
        } catch {}
        resolve({
          ...result,
          elapsedMs: Date.now() - startMs,
          warnings,
        });
      };

      let child;
      try {
        child = spawn(entry.command, Array.isArray(entry.args) ? entry.args : [], {
          cwd: entry.cwd && fs.existsSync(entry.cwd) ? entry.cwd : undefined,
          env: { ...process.env, ...(entry.env || {}) },
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (err) {
        return finish({
          ok: false,
          reachable: false,
          error: `Failed to spawn "${entry.command}": ${err.message}`,
        });
      }

      const timer = setTimeout(() => {
        finish({
          ok: false,
          reachable: Boolean(serverInfo),
          serverInfo,
          toolCount: tools.length,
          tools,
          error: serverInfo
            ? "Connected, but tools/list timed out after 5.5s."
            : `Connection timed out after 5.5s.${stderrBuf ? ` Stderr: ${redactTextSecrets(stderrBuf.slice(0, 260))}` : ""}`,
        });
      }, timeoutMs);

      child.on("error", (err) => {
        finish({
          ok: false,
          reachable: false,
          error: `Spawn error for "${entry.command}": ${err.message}`,
        });
      });

      child.on("exit", (code) => {
        if (!settled) {
          finish({
            ok: false,
            reachable: false,
            error: `Process exited early with code ${code}.${stderrBuf ? ` Stderr: ${redactTextSecrets(stderrBuf.slice(0, 300))}` : ""}`,
          });
        }
      });

      child.stderr.on("data", (d) => {
        if (stderrBuf.length < 2000) stderrBuf += d.toString("utf8");
      });

      child.stdout.on("data", (chunk) => {
        stdoutBuf += chunk.toString("utf8");
        const lines = stdoutBuf.split("\n");
        stdoutBuf = lines.pop() || "";
        for (const line of lines) {
          if (!line.trim()) continue;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg.id === 1 && msg.result) {
            serverInfo = msg.result.serverInfo || { name: "mcp-server", version: "" };
            try {
              child.stdin.write(
                JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n"
              );
              child.stdin.write(
                JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n"
              );
            } catch {}
          } else if (msg.id === 1 && msg.error) {
            finish({
              ok: false,
              reachable: true,
              error: `Initialize error: ${msg.error.message || JSON.stringify(msg.error)}`,
            });
          } else if (msg.id === 2) {
            if (Array.isArray(msg.result?.tools)) {
              tools = msg.result.tools.map((t) => t.name).filter(Boolean);
            }
            finish({
              ok: true,
              reachable: true,
              transport: "stdio",
              serverInfo,
              toolCount: tools.length,
              tools: tools.slice(0, 60),
            });
          }
        }
      });

      try {
        child.stdin.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-03-26",
              capabilities: {},
              clientInfo: { name: "mcp-dock-probe", version: "1.0.0" },
            },
          }) + "\n"
        );
      } catch (err) {
        finish({ ok: false, reachable: false, error: `Failed writing initialize: ${err.message}` });
      }
    });
  }

  async probeHttpServer(entry, startMs, warnings = []) {
    const url = String(entry.serverUrl || entry.url || "").trim();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(entry.headers || {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "mcp-dock-probe", version: "1.0.0" },
          },
        }),
        signal: ctrl.signal,
      });

      const elapsedMs = Date.now() - startMs;
      if (res.status === 401 || res.status === 403) {
        return {
          ok: true,
          reachable: true,
          authRequired: true,
          httpStatus: res.status,
          transport: "http",
          elapsedMs,
          warnings,
          note: `Endpoint reachable (HTTP ${res.status}): authentication required (OAuth sign-in in Customizations or add Authorization header).`,
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          reachable: true,
          httpStatus: res.status,
          transport: "http",
          elapsedMs,
          warnings,
          error: `HTTP ${res.status} ${res.statusText}`,
        };
      }

      const ctype = res.headers.get("content-type") || "";
      const bodyText = await res.text();
      let serverInfo = null;
      if (ctype.includes("application/json")) {
        try {
          const parsed = JSON.parse(bodyText);
          serverInfo = parsed?.result?.serverInfo || null;
        } catch {}
      } else if (ctype.includes("text/event-stream")) {
        const dataLine = bodyText.split("\n").find((l) => l.startsWith("data:"));
        if (dataLine) {
          try {
            const parsed = JSON.parse(dataLine.slice(5).trim());
            serverInfo = parsed?.result?.serverInfo || null;
          } catch {}
        }
      }

      return {
        ok: true,
        reachable: true,
        httpStatus: res.status,
        transport: "http",
        serverInfo,
        elapsedMs,
        warnings,
      };
    } catch (err) {
      return {
        ok: false,
        reachable: false,
        transport: "http",
        elapsedMs: Date.now() - startMs,
        warnings,
        error: err.name === "AbortError" ? "HTTP probe timed out after 6s." : err.message,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
