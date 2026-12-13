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
// Safe IO, Locking & Validation Helpers
// ──────────────────────────────────────────────────────────────

const SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  if (ms > 0) Atomics.wait(SLEEP_ARRAY, 0, 0, ms);
}

export function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function createCodedError(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

export function sha256Hex(text) {
  return crypto.createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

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

/**
 * Strictly distinguish not_found, unreadable, invalid_json, and valid JSON object.
 * Never conflates missing files with permission errors or corrupted JSON.
 */
export function readJsonStrict(filePath, { requireMcpConfigShape = false } = {}) {
  let rawText;
  try {
    rawText = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return {
        status: "not_found",
        data: null,
        rawText: null,
        hash: null,
        error: null,
        errorCode: "ENOENT",
      };
    }
    return {
      status: "unreadable",
      data: null,
      rawText: null,
      hash: null,
      error: err instanceof Error ? err.message : String(err),
      errorCode: err?.code || "READ_ERROR",
    };
  }

  const hash = sha256Hex(rawText);
  let data;
  try {
    data = JSON.parse(rawText);
  } catch (err) {
    return {
      status: "invalid_json",
      data: null,
      rawText,
      hash,
      error: `Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`,
      errorCode: "INVALID_JSON",
    };
  }

  if (!isPlainObject(data)) {
    return {
      status: "invalid_json",
      data: null,
      rawText,
      hash,
      error: "JSON root must be an object.",
      errorCode: "INVALID_JSON_ROOT",
    };
  }

  if (requireMcpConfigShape && data.mcpServers !== undefined && !isPlainObject(data.mcpServers)) {
    return {
      status: "invalid_json",
      data: null,
      rawText,
      hash,
      error: "'mcpServers' field must be a JSON object.",
      errorCode: "INVALID_MCP_SERVERS_SHAPE",
    };
  }

  return {
    status: "ok",
    data,
    rawText,
    hash,
    error: null,
    errorCode: null,
  };
}

function ensureDir(dir, dirMode = null) {
  fs.mkdirSync(dir, dirMode ? { recursive: true, mode: dirMode } : { recursive: true });
  if (dirMode && process.platform !== "win32") {
    try {
      fs.chmodSync(dir, dirMode);
    } catch {}
  }
}

export function atomicWriteText(filePath, content, { mode = null, dirMode = null } = {}) {
  const dir = path.dirname(filePath);
  ensureDir(dir, dirMode);
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`
  );
  try {
    fs.writeFileSync(tmpPath, content, mode ? { encoding: "utf8", mode } : "utf8");
    if (mode && process.platform !== "win32") {
      try {
        fs.chmodSync(tmpPath, mode);
      } catch {}
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

export function atomicWriteJson(filePath, data, opts = {}) {
  atomicWriteText(filePath, JSON.stringify(data, null, 2) + "\n", opts);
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

/**
 * Collision-resistant Antigravity-compliant lowercase kebab-case plugin ID:
 * `md-mcp-<slug<=36>-<sha256(exactName)[0..9]>` (max 54 chars).
 * Distinguishes case (`MySrv` vs `mysrv`), punctuation (`a.b` vs `a_b` vs `a-b`),
 * and long shared-prefix names (>48 chars) even on case-insensitive filesystems.
 */
export function buildProjectPluginId(serverName) {
  const exact = String(serverName || "");
  const slug36 = toPluginSlug(exact).slice(0, 36).replace(/-+$/g, "") || "srv";
  const hash10 = sha256Hex(exact).slice(0, 10);
  return `${PROJECT_PLUGIN_PREFIX}${slug36}-${hash10}`;
}

export function assertSafePluginName(pluginName, { requireManagedPrefix = false } = {}) {
  const p = String(pluginName || "").trim();
  if (!p) {
    throw createCodedError("INVALID_PLUGIN_NAME", "Plugin directory name cannot be empty.");
  }
  if (
    p !== path.basename(p) ||
    p.includes("..") ||
    p.includes("/") ||
    p.includes("\\") ||
    p.startsWith(".")
  ) {
    throw createCodedError(
      "INVALID_PLUGIN_NAME",
      `Unsafe plugin directory name "${p}".`
    );
  }
  if (requireManagedPrefix && !p.startsWith(PROJECT_PLUGIN_PREFIX)) {
    throw createCodedError(
      "UNMANAGED_PLUGIN",
      `Refusing to modify non-MCP-Dock plugin "${p}".`
    );
  }
  return p;
}

const STDIO_PROBE_ENV_ALLOWLIST = new Set([
  "PATH",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "SHELL",
  "LANG",
  "TZ",
  "TMPDIR",
  "TEMP",
  "TMP",
  "NODE_ENV",
  "NO_COLOR",
  "TERM",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "NVM_DIR",
  "VOLTA_HOME",
  "FNM_DIR",
  "ASDF_DIR",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PATHEXT",
]);

/**
 * Build a minimal, default-deny environment for probing untrusted Stdio MCP servers.
 * Uses case-insensitive matching (preserving original key casing for Windows compatibility)
 * and layers explicit user-supplied `entry.env` on top.
 */
export function buildSafeProbeEnv(baseEnv = process.env, explicitEnv = {}) {
  const out = {};
  const upperToKey = new Map();
  if (baseEnv && typeof baseEnv === "object") {
    for (const [k, v] of Object.entries(baseEnv)) {
      if (typeof v !== "string") continue;
      const upper = k.toUpperCase();
      if (STDIO_PROBE_ENV_ALLOWLIST.has(upper) || upper.startsWith("LC_")) {
        out[k] = v;
        upperToKey.set(upper, k);
      }
    }
  }
  if (explicitEnv && typeof explicitEnv === "object") {
    for (const [k, v] of Object.entries(explicitEnv)) {
      if (v === undefined || v === null) continue;
      const upper = k.toUpperCase();
      const prevKey = upperToKey.get(upper);
      if (prevKey && prevKey !== k) {
        delete out[prevKey];
      }
      out[k] = String(v);
      upperToKey.set(upper, k);
    }
  }
  return out;
}

const BLOCKED_METADATA_HOSTS = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
]);

/**
 * Validate HTTP probe target URL:
 * - Strictly requires http:// or https://
 * - Blocks IPv4/IPv6 cloud metadata & link-local endpoints (accounting for WHATWG URL normalization)
 * - Keeps localhost / 127.0.0.1 / ::1 allowed for local development MCP servers
 */
export function validateProbeHttpUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return { ok: false, error: "Remote MCP serverUrl is required." };
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: `Invalid remote MCP URL: "${maskSecretUrl(s)}".` };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, error: `HTTP probe only supports http:// or https:// URLs (got "${u.protocol}").` };
  }
  const host = u.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/g, "");
  if (!host) {
    return { ok: false, error: "Remote MCP URL must include a valid hostname." };
  }
  if (
    BLOCKED_METADATA_HOSTS.has(host) ||
    host.endsWith(".metadata.google.internal") ||
    /^169\.254\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^::ffff:a9fe:[0-9a-f]{1,4}$/.test(host) ||
    /^::ffff:169\.254\.\d{1,3}\.\d{1,3}$/.test(host) ||
    host === "fd00:ec2::254" ||
    /^fe[89ab][0-9a-f]:/.test(host)
  ) {
    return {
      ok: false,
      error: `Blocked probe to restricted metadata/link-local endpoint "${host}".`,
    };
  }
  return { ok: true, url: u.toString() };
}

export function maskSecretUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  const isProtoRelative = s.startsWith("//");
  try {
    const u = new URL(isProtoRelative ? `https:${s}` : s);
    const hadCredentials = Boolean(u.username || u.password);
    const hadQuery = Boolean(u.search);
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    let out = u.toString();
    if (isProtoRelative && out.startsWith("https:")) {
      out = out.slice("https:".length);
    }
    if (hadCredentials || hadQuery) {
      out += " (query/credentials redacted)";
    }
    return out;
  } catch {
    const stripped = s.replace(/(\/\/)[^/@\s]+@/g, "$1");
    const base = stripped.split(/[?#]/)[0];
    return stripped !== s || s.includes("?") ? `${base} (query/credentials redacted)` : base;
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

  const seenNames = new Set();
  const servers = entries.map(([rawName, rawCfg]) => {
    const check = validateServerName(rawName);
    let name = check.ok ? check.name : toPluginSlug(rawName);
    const normalized = { ...rawCfg };
    const { transport, warnings } = detectTransportAndWarnings(normalized);
    if (seenNames.has(name)) {
      const deduped = `${name.slice(0, 56).replace(/-+$/g, "") || "srv"}-${sha256Hex(rawName).slice(0, 6)}`;
      warnings.push(
        `Normalized name "${name}" collided with another entry in the same import; renamed to "${deduped}".`
      );
      name = deduped;
    }
    seenNames.add(name);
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
    return path.join(workspace, ".agents", "plugins", buildProjectPluginId(serverName));
  }

  getBackupsDir() {
    return path.join(this.dataDir, "backups");
  }

  getLocksDir() {
    return path.join(this.dataDir, "locks");
  }

  backupCorruptedFile(filePath, rawText, reason = "corrupted") {
    if (typeof rawText !== "string") return "";
    try {
      ensureDir(this.dataDir, 0o700);
      const backupsDir = this.getBackupsDir();
      ensureDir(backupsDir, 0o700);
      const base = path.basename(filePath).replace(/[^a-z0-9._-]/gi, "_");
      const hash8 = sha256Hex(rawText).slice(0, 8);
      const backupPath = path.join(backupsDir, `${base}.${reason}.${hash8}.bak`);
      if (!fs.existsSync(backupPath)) {
        atomicWriteText(backupPath, rawText, { mode: 0o600, dirMode: 0o700 });
      } else if (process.platform !== "win32") {
        try {
          fs.chmodSync(backupPath, 0o600);
        } catch {}
      }
      // Keep the most recent 20 backup files to prevent unbounded growth
      try {
        const files = fs
          .readdirSync(backupsDir)
          .filter((f) => f.endsWith(".bak"))
          .map((f) => {
            const p = path.join(backupsDir, f);
            return { p, mtime: fs.statSync(p).mtimeMs };
          })
          .sort((a, b) => b.mtime - a.mtime);
        for (const old of files.slice(20)) {
          try {
            fs.unlinkSync(old.p);
          } catch {}
        }
      } catch {}
      return backupPath;
    } catch {
      return "";
    }
  }

  withFileLock(filePath, fn, { timeoutMs = 500, staleMs = 10000 } = {}) {
    ensureDir(this.dataDir, 0o700);
    const locksDir = this.getLocksDir();
    ensureDir(locksDir, 0o700);
    const lockPath = path.join(locksDir, `${sha256Hex(path.resolve(filePath)).slice(0, 16)}.lock`);
    const deadline = Date.now() + timeoutMs;
    let acquired = false;

    while (!acquired) {
      try {
        const fd = fs.openSync(lockPath, "wx", 0o600);
        try {
          fs.writeFileSync(
            fd,
            JSON.stringify({ pid: process.pid, createdAt: Date.now(), target: path.resolve(filePath) }),
            "utf8"
          );
        } finally {
          fs.closeSync(fd);
        }
        acquired = true;
      } catch (err) {
        if (!err || err.code !== "EEXIST") throw err;
        // Reclaim stale lock if owner PID is gone or lock exceeded stale window
        let stale = false;
        try {
          const stat = fs.statSync(lockPath);
          const age = Date.now() - stat.mtimeMs;
          const info = safeReadJson(lockPath, null);
          if (age > staleMs) {
            if (info?.pid && info.pid !== process.pid) {
              try {
                process.kill(info.pid, 0);
                stale = age > staleMs * 2;
              } catch (killErr) {
                stale = killErr?.code === "ESRCH";
              }
            } else {
              stale = true;
            }
          }
        } catch {
          stale = true;
        }
        if (stale) {
          try {
            fs.unlinkSync(lockPath);
            continue;
          } catch {}
        }
        if (Date.now() >= deadline) {
          throw createCodedError(
            "CONFIG_LOCKED",
            `Configuration file "${filePath}" is busy (locked by another write). Retry shortly.`,
            { configPath: filePath }
          );
        }
        sleepSync(15);
      }
    }

    try {
      return fn();
    } finally {
      try {
        fs.unlinkSync(lockPath);
      } catch {}
    }
  }

  /**
   * Safe transactional JSON config mutation:
   *  - Refuses to overwrite unreadable or corrupted JSON (preserving the original file untouched
   *    and writing a non-destructive backup copy under dataDir/backups/).
   *  - Guards against concurrent external writes via file locking + pre-write hash re-verification.
   */
  mutateJsonConfig(
    filePath,
    mutator,
    { expectedHash = "", requireMcpConfigShape = true, allowCreate = true, onBeforeWrite = null } = {}
  ) {
    return this.withFileLock(filePath, () => {
      const before = readJsonStrict(filePath, { requireMcpConfigShape });
      if (before.status === "unreadable") {
        throw createCodedError(
          "CONFIG_UNREADABLE",
          `Cannot read "${filePath}" (${before.errorCode}: ${before.error}). Refusing to overwrite original file.`,
          { configPath: filePath, causeCode: before.errorCode }
        );
      }
      if (before.status === "invalid_json") {
        const backupPath = this.backupCorruptedFile(filePath, before.rawText, "corrupted");
        throw createCodedError(
          "CONFIG_CORRUPTED",
          `Configuration file "${filePath}" contains invalid JSON (${before.error}). Original file was preserved untouched${backupPath ? ` (backup saved at ${backupPath})` : ""}. Fix the JSON syntax before saving.`,
          { configPath: filePath, backupPath }
        );
      }
      if (before.status === "not_found" && !allowCreate) {
        throw createCodedError(
          "CONFIG_NOT_FOUND",
          `Configuration file "${filePath}" does not exist.`,
          { configPath: filePath }
        );
      }
      if (expectedHash && before.hash !== expectedHash) {
        throw createCodedError(
          "CONFIG_CONFLICT",
          `Configuration file "${filePath}" was modified externally since it was loaded. Refresh and retry.`,
          { configPath: filePath, expectedHash, actualHash: before.hash }
        );
      }

      const working = before.status === "ok" ? structuredClone(before.data) : {};
      const mutated = mutator(working, before);
      const skipWrite = Boolean(mutated && mutated.skipWrite);
      const nextDoc = mutated && Object.prototype.hasOwnProperty.call(mutated, "doc") ? mutated.doc : working;
      const value = mutated && Object.prototype.hasOwnProperty.call(mutated, "value") ? mutated.value : undefined;

      if (skipWrite) {
        return { value, configHash: before.hash };
      }

      if (typeof onBeforeWrite === "function") {
        onBeforeWrite({ filePath, before });
      }

      // Re-verify on-disk fingerprint right before committing to detect external concurrent edits
      const recheck = readJsonStrict(filePath, { requireMcpConfigShape: false });
      const changedExternally =
        (before.status === "not_found" && recheck.status !== "not_found") ||
        (before.status === "ok" && (recheck.status !== "ok" || recheck.hash !== before.hash));
      if (changedExternally) {
        let backupPath = "";
        if (recheck.status === "invalid_json" && typeof recheck.rawText === "string") {
          backupPath = this.backupCorruptedFile(filePath, recheck.rawText, "conflict");
        }
        throw createCodedError(
          "CONFIG_CONFLICT",
          `External modification detected on "${filePath}" during write. Aborted to prevent data loss; refresh and retry.`,
          { configPath: filePath, backupPath }
        );
      }

      const serialized = JSON.stringify(nextDoc, null, 2) + "\n";
      atomicWriteText(filePath, serialized, { mode: 0o600 });
      return { value, configHash: sha256Hex(serialized) };
    });
  }

  /**
   * Locate the managed project-plugin directory that owns `serverName` by exact key match.
   * Transparently supports both new hashed directories (`md-mcp-<slug>-<hash10>`)
   * and legacy v1.0.0/v1.0.1 directories (`md-mcp-<slug>`).
   */
  resolveProjectPluginDir(workspace, serverName, explicitPluginName = "", { strict = true } = {}) {
    if (!workspace) return null;
    const pluginsRoot = path.join(workspace, ".agents", "plugins");
    const inspectDir = (dirName) => {
      const pluginDir = path.join(pluginsRoot, dirName);
      const configPath = path.join(pluginDir, "mcp_config.json");
      const res = readJsonStrict(configPath, { requireMcpConfigShape: true });
      if (res.status === "not_found") return null;
      if (res.status === "unreadable" || res.status === "invalid_json") {
        if (strict) {
          const backupPath =
            res.status === "invalid_json"
              ? this.backupCorruptedFile(configPath, res.rawText, "corrupted")
              : "";
          throw createCodedError(
            res.status === "unreadable" ? "CONFIG_UNREADABLE" : "CONFIG_CORRUPTED",
            `Cannot read project plugin config "${configPath}" (${res.error}).`,
            { configPath, backupPath }
          );
        }
        return null;
      }
      const serversMap = res.data?.mcpServers || {};
      if (Object.prototype.hasOwnProperty.call(serversMap, serverName)) {
        return {
          pluginId: dirName,
          pluginDir,
          configPath,
          entry: serversMap[serverName],
          allKeys: Object.keys(serversMap),
          hash: res.hash,
        };
      }
      return null;
    };

    if (explicitPluginName) {
      const safeName = assertSafePluginName(explicitPluginName, { requireManagedPrefix: true });
      const hit = inspectDir(safeName);
      if (hit) return hit;
    }

    const canonicalId = buildProjectPluginId(serverName);
    const canonicalHit = inspectDir(canonicalId);
    if (canonicalHit) return canonicalHit;

    if (!fs.existsSync(pluginsRoot)) return null;
    let ents = [];
    try {
      ents = fs.readdirSync(pluginsRoot, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const ent of ents) {
      if (!ent.isDirectory() || !ent.name.startsWith(PROJECT_PLUGIN_PREFIX)) continue;
      if (ent.name === canonicalId || ent.name === explicitPluginName) continue;
      const hit = inspectDir(ent.name);
      if (hit) return hit;
    }
    return null;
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
    const configIssues = [];
    const configHashes = {};

    const readConfigForList = (cfgPath, scope, pluginName = "") => {
      const res = readJsonStrict(cfgPath, { requireMcpConfigShape: true });
      if (res.status === "not_found") return null;
      if (res.status === "unreadable" || res.status === "invalid_json") {
        configIssues.push({
          scope,
          pluginName,
          configPath: cfgPath,
          code: res.status === "unreadable" ? "CONFIG_UNREADABLE" : "CONFIG_CORRUPTED",
          error: res.error,
        });
        return null;
      }
      configHashes[cfgPath] = res.hash;
      return res.data;
    };

    // 1. Project plugin MCPs (<workspace>/.agents/plugins/*/mcp_config.json)
    if (resolvedWs) {
      const pPluginsDir = path.join(resolvedWs, ".agents", "plugins");
      if (fs.existsSync(pPluginsDir)) {
        for (const ent of fs.readdirSync(pPluginsDir, { withFileTypes: true })) {
          if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
          const cfgPath = path.join(pPluginsDir, ent.name, "mcp_config.json");
          const cfg = readConfigForList(cfgPath, "project-plugin", ent.name);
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
      const projCfg = readConfigForList(projCfgPath, "project-config");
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
    const globalCfg = readConfigForList(globalCfgPath, "global");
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
        const cfg = readConfigForList(cfgPath, "global-plugin", ent.name);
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
      configIssues,
      configHashes,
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
  readRawEntryInternal({ name, scope, workspace = "", pluginName = "", strict = false }) {
    const resolvedWs = workspace ? path.resolve(workspace) : "";
    const readFromFile = (cfgPath) => {
      const res = readJsonStrict(cfgPath, { requireMcpConfigShape: true });
      if (res.status === "not_found") return null;
      if (res.status === "unreadable" || res.status === "invalid_json") {
        if (strict) {
          const backupPath =
            res.status === "invalid_json"
              ? this.backupCorruptedFile(cfgPath, res.rawText, "corrupted")
              : "";
          throw createCodedError(
            res.status === "unreadable" ? "CONFIG_UNREADABLE" : "CONFIG_CORRUPTED",
            `Cannot read "${cfgPath}" (${res.error}). Refusing to proceed to prevent secret or config loss.`,
            { configPath: cfgPath, backupPath }
          );
        }
        return null;
      }
      const map = res.data?.mcpServers || {};
      return Object.prototype.hasOwnProperty.call(map, name) ? map[name] : null;
    };

    if (scope === "global") {
      return readFromFile(this.getGlobalConfigPath());
    }
    if (scope === "project-config" && resolvedWs) {
      return readFromFile(this.getProjectConfigPath(resolvedWs));
    }
    if (scope === "project-plugin" && resolvedWs) {
      if (pluginName && !pluginName.startsWith(PROJECT_PLUGIN_PREFIX)) {
        const safePlug = assertSafePluginName(pluginName, { requireManagedPrefix: false });
        return readFromFile(path.join(resolvedWs, ".agents", "plugins", safePlug, "mcp_config.json"));
      }
      const match = this.resolveProjectPluginDir(resolvedWs, name, pluginName, { strict });
      return match ? match.entry : null;
    }
    if (scope === "global-plugin" && pluginName) {
      const safePlug = assertSafePluginName(pluginName, { requireManagedPrefix: false });
      return readFromFile(path.join(this.configDir, "plugins", safePlug, "mcp_config.json"));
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
    const overwrite = Boolean(payload.overwrite);
    const existingRaw = this.readRawEntryInternal({
      name: prevName || name,
      scope,
      workspace,
      pluginName: payload.pluginName || "",
      strict: true,
    });

    const entry = this.buildEntryObject(payload, existingRaw);
    const { warnings } = detectTransportAndWarnings(entry);
    let configPath = "";
    let savedPluginName = "";
    let configHash = "";

    if (scope === "global" || scope === "project-config") {
      configPath = scope === "global" ? this.getGlobalConfigPath() : this.getProjectConfigPath(workspace);
      const mutated = this.mutateJsonConfig(
        configPath,
        (doc) => {
          if (!isPlainObject(doc.mcpServers)) doc.mcpServers = {};
          const alreadyExists = Object.prototype.hasOwnProperty.call(doc.mcpServers, name);
          const isSameNameEdit = Boolean(prevName && prevName === name);
          if (alreadyExists && !isSameNameEdit && !overwrite) {
            throw createCodedError(
              "SERVER_ALREADY_EXISTS",
              `MCP server "${name}" already exists in ${scope}. Edit it directly or pass overwrite=true.`,
              { name, scope, configPath }
            );
          }
          if (prevName && prevName !== name) delete doc.mcpServers[prevName];
          doc.mcpServers[name] = entry;
          return { doc };
        },
        {
          expectedHash: payload.expectedHash || "",
          onBeforeWrite: payload._onBeforeWrite || null,
        }
      );
      configHash = mutated.configHash;
    } else {
      // project-plugin: self-contained valid Antigravity plugin under .agents/plugins/md-mcp-<slug>-<hash10>/
      const existingByName = this.resolveProjectPluginDir(workspace, name, "", { strict: true });
      const prevMatch = prevName
        ? this.resolveProjectPluginDir(workspace, prevName, payload.pluginName || "", { strict: true })
        : null;
      const isSameNameEdit = Boolean(prevName && prevName === name);

      if (existingByName && !isSameNameEdit && !overwrite) {
        throw createCodedError(
          "SERVER_ALREADY_EXISTS",
          `Project plugin MCP server "${name}" already exists in "${existingByName.pluginId}". Edit it directly or pass overwrite=true.`,
          { name, scope, pluginName: existingByName.pluginId, configPath: existingByName.configPath }
        );
      }

      // Preserve existing directory only when doing a same-name edit (or explicit overwrite)
      // on a single-server directory; otherwise allocate a fresh collision-free hashed directory.
      let pluginId = buildProjectPluginId(name);
      if (isSameNameEdit && prevMatch && prevMatch.allKeys.length === 1 && prevMatch.allKeys[0] === name) {
        pluginId = prevMatch.pluginId;
      } else if (overwrite && existingByName && existingByName.allKeys.length === 1 && existingByName.allKeys[0] === name) {
        pluginId = existingByName.pluginId;
      }

      const pluginDir = path.join(workspace, ".agents", "plugins", pluginId);
      configPath = path.join(pluginDir, "mcp_config.json");
      savedPluginName = pluginId;

      const manifest = {
        $schema: "https://antigravity.google/schemas/v1/plugin.json",
        name: pluginId,
        displayName: `Project MCP: ${name}`,
        version: "1.0.0",
        description: `Project-scoped MCP server "${name}" managed by MCP Dock.`,
      };

      // Validate target directory before writing: refuse any directory holding a different server name
      const mutated = this.mutateJsonConfig(
        configPath,
        (doc) => {
          const existingKeys = isPlainObject(doc.mcpServers) ? Object.keys(doc.mcpServers) : [];
          const conflictingKeys = existingKeys.filter((k) => k !== name && k !== prevName);
          if (conflictingKeys.length > 0) {
            throw createCodedError(
              "PLUGIN_DIR_COLLISION",
              `Target plugin directory "${pluginId}" already belongs to another MCP server (${conflictingKeys.join(", ")}). Refusing to overwrite.`,
              { name, pluginId, conflictingKeys, configPath }
            );
          }
          return { doc: { mcpServers: { [name]: entry } } };
        },
        {
          expectedHash: payload.expectedHash || "",
          onBeforeWrite: payload._onBeforeWrite || null,
        }
      );
      configHash = mutated.configHash;
      atomicWriteJson(path.join(pluginDir, "plugin.json"), manifest);

      // Only clean up previous directory AFTER new plugin directory is safely persisted
      if (prevName && prevName !== name && prevMatch && prevMatch.pluginDir !== pluginDir) {
        if (prevMatch.allKeys.length === 1 && prevMatch.allKeys[0] === prevName) {
          fs.rmSync(prevMatch.pluginDir, { recursive: true, force: true });
        } else {
          this.mutateJsonConfig(prevMatch.configPath, (oldDoc) => {
            if (isPlainObject(oldDoc.mcpServers)) delete oldDoc.mcpServers[prevName];
            return { doc: oldDoc };
          });
        }
      }
    }

    return {
      ok: true,
      name,
      scope,
      pluginName: savedPluginName,
      configPath,
      configHash,
      warnings,
      entry: sanitizeServerEntry(name, entry, {
        scope,
        pluginName: savedPluginName,
        configPath,
      }),
    };
  }

  importFromJson({ rawJson, scope, workspace = "", fallbackName = "", overwrite = false }) {
    const targetScope = VALID_SCOPES.includes(scope) ? scope : "project-plugin";
    const resolvedWs = workspace ? path.resolve(workspace) : "";
    if ((targetScope === "project-plugin" || targetScope === "project-config") && (!resolvedWs || !fs.existsSync(resolvedWs))) {
      throw new Error("A valid workspace directory is required for project-scoped MCP servers.");
    }

    const parsed = parseMcpJsonInput(rawJson, fallbackName);
    const prepared = parsed.servers.map((item) => {
      const cfg = item.config;
      const entry = this.buildEntryObject(
        {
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
        },
        null
      );
      return { item, entry };
    });

    if (targetScope === "global" || targetScope === "project-config") {
      const configPath =
        targetScope === "global" ? this.getGlobalConfigPath() : this.getProjectConfigPath(resolvedWs);
      this.mutateJsonConfig(configPath, (doc) => {
        if (!isPlainObject(doc.mcpServers)) doc.mcpServers = {};
        if (!overwrite) {
          const dupes = prepared
            .map((p) => p.item.name)
            .filter((n) => Object.prototype.hasOwnProperty.call(doc.mcpServers, n));
          if (dupes.length > 0) {
            throw createCodedError(
              "SERVER_ALREADY_EXISTS",
              `Cannot import: MCP server(s) already exist in ${targetScope}: ${dupes.join(", ")}.`,
              { duplicates: dupes, scope: targetScope, configPath }
            );
          }
        }
        for (const { item, entry } of prepared) {
          doc.mcpServers[item.name] = entry;
        }
        return { doc };
      });
      const saved = prepared.map(({ item, entry }) => ({
        ok: true,
        name: item.name,
        scope: targetScope,
        configPath,
        warnings: item.warnings,
        entry: sanitizeServerEntry(item.name, entry, { scope: targetScope, configPath }),
      }));
      return { ok: true, importedCount: saved.length, saved };
    }

    // project-plugin batch: pre-flight all entries for conflicts before writing any directory
    if (!overwrite) {
      for (const { item } of prepared) {
        const hit = this.resolveProjectPluginDir(resolvedWs, item.name, "", { strict: true });
        if (hit) {
          throw createCodedError(
            "SERVER_ALREADY_EXISTS",
            `Cannot import: project-plugin MCP server "${item.name}" already exists in "${hit.pluginId}".`,
            { name: item.name, pluginName: hit.pluginId }
          );
        }
      }
    }

    const saved = [];
    for (const { item } of prepared) {
      const cfg = item.config;
      const res = this.saveServer({
        name: item.name,
        scope: targetScope,
        workspace: resolvedWs,
        overwrite,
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
    if (scope === "global-plugin") {
      throw new Error("Global plugin MCP servers are read-only here; manage them in Customizations.");
    }
    if (scope === "project-plugin" && pluginName) {
      assertSafePluginName(pluginName, { requireManagedPrefix: true });
    }

    const raw = this.readRawEntryInternal({
      name,
      scope,
      workspace: resolvedWs,
      pluginName,
      strict: true,
    });
    if (!raw) throw new Error(`MCP server "${name}" (${scope}) not found.`);

    const applyToggle = (doc) => {
      if (!isPlainObject(doc.mcpServers) || !Object.prototype.hasOwnProperty.call(doc.mcpServers, name)) {
        throw new Error(`MCP server "${name}" (${scope}) not found.`);
      }
      const updated = { ...doc.mcpServers[name] };
      if (disabled) updated.disabled = true;
      else delete updated.disabled;
      doc.mcpServers[name] = updated;
      return { doc };
    };

    if (scope === "global") {
      this.mutateJsonConfig(this.getGlobalConfigPath(), applyToggle, { allowCreate: false });
    } else if (scope === "project-config") {
      this.mutateJsonConfig(this.getProjectConfigPath(resolvedWs), applyToggle, { allowCreate: false });
    } else if (scope === "project-plugin") {
      const match = this.resolveProjectPluginDir(resolvedWs, name, pluginName, { strict: true });
      if (!match) throw new Error(`MCP server "${name}" (${scope}) not found.`);
      this.mutateJsonConfig(match.configPath, applyToggle, { allowCreate: false });
    } else {
      throw new Error(`Unsupported scope: ${scope}`);
    }

    return { ok: true, name, scope, disabled: Boolean(disabled) };
  }

  deleteServer({ name, scope, workspace = "", pluginName = "" }) {
    const resolvedWs = workspace ? path.resolve(workspace) : "";
    if (scope === "global-plugin") {
      throw new Error("Global plugin MCP servers cannot be deleted from MCP Dock.");
    }
    if (scope === "global" || scope === "project-config") {
      const p = scope === "global" ? this.getGlobalConfigPath() : this.getProjectConfigPath(resolvedWs);
      this.mutateJsonConfig(
        p,
        (doc) => {
          if (!isPlainObject(doc.mcpServers) || !Object.prototype.hasOwnProperty.call(doc.mcpServers, name)) {
            throw new Error(
              `${scope === "global" ? "Global" : "Project config"} MCP server "${name}" not found.`
            );
          }
          delete doc.mcpServers[name];
          return { doc };
        },
        { allowCreate: false }
      );
      return { ok: true, name, scope };
    }
    if (scope === "project-plugin") {
      if (pluginName) {
        assertSafePluginName(pluginName, { requireManagedPrefix: true });
      }
      const match = this.resolveProjectPluginDir(resolvedWs, name, pluginName, { strict: true });
      if (!match) {
        throw new Error(`Project plugin MCP server "${name}" not found.`);
      }
      if (match.allKeys.length === 1 && match.allKeys[0] === name) {
        fs.rmSync(match.pluginDir, { recursive: true, force: true });
      } else {
        this.mutateJsonConfig(
          match.configPath,
          (doc) => {
            if (!isPlainObject(doc.mcpServers) || !Object.prototype.hasOwnProperty.call(doc.mcpServers, name)) {
              throw new Error(`Project plugin MCP server "${name}" not found.`);
            }
            delete doc.mcpServers[name];
            return { doc };
          },
          { allowCreate: false }
        );
      }
      return { ok: true, name, scope, pluginName: match.pluginId };
    }
    throw new Error(`Unsupported scope: ${scope}`);
  }

  migrateScope({ name, fromScope, toScope, workspace = "", pluginName = "", removeSource = false, overwrite = false }) {
    const resolvedWs = workspace ? path.resolve(workspace) : "";
    const raw = this.readRawEntryInternal({
      name,
      scope: fromScope,
      workspace: resolvedWs,
      pluginName,
      strict: true,
    });
    if (!raw) throw new Error(`Source MCP server "${name}" (${fromScope}) not found.`);
    if (!VALID_SCOPES.includes(toScope)) throw new Error(`Invalid target scope: ${toScope}`);

    const { transport } = detectTransportAndWarnings(raw);
    const saved = this.saveServer({
      name,
      scope: toScope,
      workspace: resolvedWs,
      overwrite,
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
        strict: true,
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
              strict: true,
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
      status: "unreachable",
      reachable: false,
      authRequired: false,
      handshakeOk: false,
      toolsVerified: false,
      elapsedMs: Date.now() - startMs,
      error: warnings[0] || "Unknown transport configuration.",
      warnings,
    };
  }

  validateInitializeMessage(msg, expectedId = 1) {
    if (!isPlainObject(msg) || msg.jsonrpc !== "2.0" || msg.id !== expectedId) {
      return {
        ok: false,
        error: "Response is not a valid JSON-RPC 2.0 initialize reply.",
        rpcError: null,
      };
    }
    if (msg.error !== undefined) {
      const rpcError = isPlainObject(msg.error)
        ? { code: msg.error.code ?? -32000, message: String(msg.error.message || "JSON-RPC error") }
        : { code: -32000, message: String(msg.error) };
      return {
        ok: false,
        error: `MCP initialize error (${rpcError.code}): ${rpcError.message}`,
        rpcError,
      };
    }
    const result = msg.result;
    if (!isPlainObject(result)) {
      return {
        ok: false,
        error: "MCP initialize response is missing a valid 'result' object.",
        rpcError: null,
      };
    }
    const hasProtocolVersion = typeof result.protocolVersion === "string" && result.protocolVersion.trim().length > 0;
    const hasCapabilities = isPlainObject(result.capabilities);
    const hasServerInfo =
      isPlainObject(result.serverInfo) &&
      typeof result.serverInfo.name === "string" &&
      result.serverInfo.name.trim().length > 0;
    if (!hasProtocolVersion && !hasCapabilities && !hasServerInfo) {
      return {
        ok: false,
        error: "MCP initialize result lacks protocolVersion, capabilities, and serverInfo.",
        rpcError: null,
      };
    }
    return {
      ok: true,
      protocolVersion: hasProtocolVersion ? result.protocolVersion.trim() : null,
      capabilities: hasCapabilities ? result.capabilities : {},
      serverInfo: hasServerInfo
        ? {
            name: result.serverInfo.name.trim(),
            version: typeof result.serverInfo.version === "string" ? result.serverInfo.version : "",
          }
        : null,
    };
  }

  async readBoundedText(res, maxBytes = 512 * 1024) {
    if (!res.body || typeof res.body.getReader !== "function") {
      const text = await res.text();
      if (Buffer.byteLength(text, "utf8") > maxBytes) {
        throw new Error(`HTTP response exceeded ${maxBytes} byte probe limit.`);
      }
      return text;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let total = 0;
    let out = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {}
          throw new Error(`HTTP response exceeded ${maxBytes} byte probe limit.`);
        }
        out += decoder.decode(value, { stream: true });
      }
      out += decoder.decode();
      return out;
    } finally {
      try {
        reader.releaseLock();
      } catch {}
    }
  }

  async readFirstJsonRpcFromSse(res, expectedId, maxBytes = 512 * 1024) {
    if (!res.body || typeof res.body.getReader !== "function") {
      return { ok: false, error: "SSE response body is not readable." };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let totalBytes = 0;
    let buffer = "";

    const extractFromFrame = (frameText) => {
      const dataLines = [];
      for (const rawLine of frameText.split(/\r?\n/)) {
        if (!rawLine || rawLine.startsWith(":")) continue;
        if (rawLine.startsWith("data:")) {
          const val = rawLine.slice(5);
          dataLines.push(val.startsWith(" ") ? val.slice(1) : val);
        }
      }
      if (!dataLines.length) return null;
      const payloadStr = dataLines.join("\n").trim();
      if (!payloadStr) return null;
      try {
        const parsed = JSON.parse(payloadStr);
        const candidates = Array.isArray(parsed) ? parsed : [parsed];
        for (const msg of candidates) {
          if (isPlainObject(msg) && msg.jsonrpc === "2.0" && msg.id === expectedId) {
            return msg;
          }
        }
      } catch {}
      return null;
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          try {
            await reader.cancel();
          } catch {}
          return { ok: false, error: `SSE stream exceeded ${maxBytes} byte limit before returning JSON-RPC id=${expectedId}.` };
        }
        buffer += decoder.decode(value, { stream: true });

        let sepMatch;
        while ((sepMatch = /\r?\n\r?\n/.exec(buffer)) !== null) {
          const frame = buffer.slice(0, sepMatch.index);
          buffer = buffer.slice(sepMatch.index + sepMatch[0].length);
          const matched = extractFromFrame(frame);
          if (matched) {
            // Stop reading immediately; never block on persistent SSE streams!
            try {
              await reader.cancel();
            } catch {}
            return { ok: true, message: matched };
          }
        }
      }

      buffer += decoder.decode();
      if (buffer.trim()) {
        const matched = extractFromFrame(buffer);
        if (matched) return { ok: true, message: matched };
      }
      return { ok: false, error: `SSE stream ended without a valid JSON-RPC 2.0 response (id=${expectedId}).` };
    } finally {
      try {
        reader.releaseLock();
      } catch {}
    }
  }

  async readJsonRpcHttpResponse(res, expectedId) {
    const rawCtype = res.headers.get("content-type") || "";
    const ctype = rawCtype.toLowerCase();

    if (ctype.includes("text/event-stream")) {
      const sse = await this.readFirstJsonRpcFromSse(res, expectedId);
      return { ...sse, contentType: rawCtype };
    }

    if (ctype.includes("application/json") || ctype.includes("+json")) {
      const bodyText = await this.readBoundedText(res);
      if (!bodyText.trim()) {
        return { ok: false, contentType: rawCtype, error: "Endpoint returned an empty JSON body." };
      }
      let parsed;
      try {
        parsed = JSON.parse(bodyText);
      } catch (err) {
        return {
          ok: false,
          contentType: rawCtype,
          error: `Endpoint returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      const candidates = Array.isArray(parsed) ? parsed : [parsed];
      const matched = candidates.find(
        (m) => isPlainObject(m) && m.jsonrpc === "2.0" && m.id === expectedId
      );
      if (!matched) {
        return {
          ok: false,
          contentType: rawCtype,
          error: `JSON response is not a valid JSON-RPC 2.0 reply for id=${expectedId}.`,
        };
      }
      return { ok: true, message: matched, contentType: rawCtype };
    }

    // Cancel body of non-MCP responses (e.g. text/html) promptly to free socket resources
    try {
      await res.body?.cancel();
    } catch {}
    return {
      ok: false,
      contentType: rawCtype,
      error: `Non-MCP Content-Type "${rawCtype || "(none)"}"; expected application/json or text/event-stream.`,
    };
  }

  probeStdioServer(entry, startMs, warnings = []) {
    return new Promise((resolve) => {
      const timeoutMs = 5500;
      let settled = false;
      let stdoutBuf = "";
      let stderrBuf = "";
      let serverInfo = null;
      let protocolVersion = null;
      let initCapabilities = {};
      let handshakeOk = false;
      let tools = [];
      const extraWarnings = [...warnings];

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          child?.kill("SIGKILL");
        } catch {}
        resolve({
          authRequired: false,
          handshakeOk,
          toolsVerified: false,
          httpStatus: null,
          protocolVersion,
          ...result,
          elapsedMs: Date.now() - startMs,
          warnings: extraWarnings,
        });
      };

      let child;
      try {
        child = spawn(entry.command, Array.isArray(entry.args) ? entry.args : [], {
          cwd: entry.cwd && fs.existsSync(entry.cwd) ? entry.cwd : undefined,
          env: buildSafeProbeEnv(process.env, entry.env || {}),
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (err) {
        return finish({
          ok: false,
          status: "unreachable",
          reachable: false,
          error: `Failed to spawn "${entry.command}": ${err.message}`,
        });
      }

      const timer = setTimeout(() => {
        finish({
          ok: false,
          status: handshakeOk ? "reachable_error" : "unreachable",
          reachable: handshakeOk,
          handshakeOk,
          toolsVerified: false,
          serverInfo,
          toolCount: tools.length,
          tools,
          error: handshakeOk
            ? "MCP initialize succeeded, but tools/list timed out after 5.5s."
            : `Connection timed out after 5.5s.${stderrBuf ? ` Stderr: ${redactTextSecrets(stderrBuf.slice(0, 260))}` : ""}`,
        });
      }, timeoutMs);

      child.on("error", (err) => {
        finish({
          ok: false,
          status: "unreachable",
          reachable: false,
          error: `Spawn error for "${entry.command}": ${err.message}`,
        });
      });

      child.on("exit", (code) => {
        if (!settled) {
          finish({
            ok: false,
            status: handshakeOk ? "reachable_error" : "unreachable",
            reachable: handshakeOk,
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
          if (msg.id === 1) {
            const check = this.validateInitializeMessage(msg, 1);
            if (!check.ok) {
              finish({
                ok: false,
                status: "reachable_error",
                reachable: true,
                handshakeOk: false,
                rpcError: check.rpcError,
                error: check.error,
              });
              return;
            }
            handshakeOk = true;
            serverInfo = check.serverInfo || { name: "mcp-server", version: "" };
            protocolVersion = check.protocolVersion;
            initCapabilities = check.capabilities;
            try {
              child.stdin.write(
                JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n"
              );
              child.stdin.write(
                JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n"
              );
            } catch (err) {
              finish({
                ok: false,
                status: "reachable_error",
                reachable: true,
                handshakeOk: true,
                serverInfo,
                error: `Failed sending tools/list: ${err.message}`,
              });
              return;
            }
          } else if (msg.id === 2) {
            if (msg.error !== undefined) {
              const rpcError = isPlainObject(msg.error)
                ? { code: msg.error.code ?? -32000, message: String(msg.error.message || "JSON-RPC error") }
                : { code: -32000, message: String(msg.error) };
              if (rpcError.code === -32601 && !initCapabilities.tools) {
                extraWarnings.push("Server does not advertise tools capability (tools/list returned -32601).");
                finish({
                  ok: true,
                  status: "connected",
                  reachable: true,
                  handshakeOk: true,
                  toolsVerified: false,
                  transport: "stdio",
                  serverInfo,
                  toolCount: 0,
                  tools: [],
                });
                return;
              }
              finish({
                ok: false,
                status: "reachable_error",
                reachable: true,
                handshakeOk: true,
                toolsVerified: false,
                transport: "stdio",
                serverInfo,
                rpcError,
                error: `tools/list failed (${rpcError.code}): ${rpcError.message}`,
              });
              return;
            }
            if (!Array.isArray(msg.result?.tools)) {
              finish({
                ok: false,
                status: "reachable_error",
                reachable: true,
                handshakeOk: true,
                toolsVerified: false,
                transport: "stdio",
                serverInfo,
                error: "tools/list response is missing a valid 'tools' array.",
              });
              return;
            }
            tools = msg.result.tools.map((t) => t?.name).filter(Boolean);
            finish({
              ok: true,
              status: "connected",
              reachable: true,
              handshakeOk: true,
              toolsVerified: true,
              transport: "stdio",
              serverInfo,
              toolCount: tools.length,
              tools: tools.slice(0, 60),
            });
            return;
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
              clientInfo: { name: "mcp-dock-probe", version: "1.0.2" },
            },
          }) + "\n"
        );
      } catch (err) {
        finish({
          ok: false,
          status: "unreachable",
          reachable: false,
          error: `Failed writing initialize: ${err.message}`,
        });
      }
    });
  }

  async probeHttpServer(entry, startMs, warnings = []) {
    const rawUrl = String(entry.serverUrl || entry.url || "").trim();
    const extraWarnings = [...warnings];
    const urlCheck = validateProbeHttpUrl(rawUrl);
    if (!urlCheck.ok) {
      return {
        ok: false,
        status: "unreachable",
        reachable: false,
        authRequired: false,
        handshakeOk: false,
        toolsVerified: false,
        httpStatus: null,
        transport: "http",
        serverInfo: null,
        protocolVersion: null,
        elapsedMs: Date.now() - startMs,
        warnings: extraWarnings,
        error: urlCheck.error,
      };
    }
    const url = urlCheck.url;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    let sessionId = "";
    let negotiatedVersion = "2025-03-26";
    let handshakeOk = false;
    let serverInfo = null;
    let lastHttpStatus = null;

    const baseHeaders = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(entry.headers || {}),
    };

    const handleRedirectResponse = async (res, stepLabel, protoVer = null) => {
      const loc = res.headers.get("location") || "";
      try {
        await res.body?.cancel();
      } catch {}
      const safeLoc = loc ? maskSecretUrl(loc) : "";
      return {
        ok: false,
        status: "reachable_error",
        reachable: true,
        authRequired: false,
        handshakeOk,
        toolsVerified: false,
        httpStatus: res.status,
        transport: "http",
        serverInfo,
        protocolVersion: protoVer,
        elapsedMs: Date.now() - startMs,
        warnings: extraWarnings,
        error: `Blocked HTTP ${res.status} redirect during ${stepLabel}${safeLoc ? ` -> ${safeLoc}` : ""}. Update the endpoint URL directly instead of relying on automatic redirects.`,
      };
    };

    try {
      // Step 1: JSON-RPC initialize
      const initRes = await fetch(url, {
        method: "POST",
        redirect: "manual",
        headers: {
          ...baseHeaders,
          "MCP-Protocol-Version": negotiatedVersion,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: negotiatedVersion,
            capabilities: {},
            clientInfo: { name: "mcp-dock-probe", version: "1.0.2" },
          },
        }),
        signal: ctrl.signal,
      });

      lastHttpStatus = initRes.status;
      if (initRes.status >= 300 && initRes.status < 400) {
        return await handleRedirectResponse(initRes, "initialize", null);
      }
      if (initRes.status === 401 || initRes.status === 403) {
        const wwwAuth = initRes.headers.get("www-authenticate") || "";
        try {
          await initRes.body?.cancel();
        } catch {}
        return {
          ok: false,
          status: "auth_required",
          reachable: true,
          authRequired: true,
          handshakeOk: false,
          toolsVerified: false,
          httpStatus: initRes.status,
          transport: "http",
          serverInfo: null,
          protocolVersion: null,
          elapsedMs: Date.now() - startMs,
          warnings: extraWarnings,
          note: `Endpoint reachable (HTTP ${initRes.status}), but authentication is required before MCP handshake can succeed.${wwwAuth ? ` (${wwwAuth.slice(0, 120)})` : ""}`,
          error: `Authentication required (HTTP ${initRes.status}).`,
        };
      }

      if (!initRes.ok) {
        try {
          await initRes.body?.cancel();
        } catch {}
        return {
          ok: false,
          status: "reachable_error",
          reachable: true,
          authRequired: false,
          handshakeOk: false,
          toolsVerified: false,
          httpStatus: initRes.status,
          transport: "http",
          serverInfo: null,
          protocolVersion: null,
          elapsedMs: Date.now() - startMs,
          warnings: extraWarnings,
          error: `HTTP ${initRes.status} ${initRes.statusText}`,
        };
      }

      sessionId = initRes.headers.get("mcp-session-id") || "";
      const initRpc = await this.readJsonRpcHttpResponse(initRes, 1);
      if (!initRpc.ok) {
        return {
          ok: false,
          status: "reachable_error",
          reachable: true,
          authRequired: false,
          handshakeOk: false,
          toolsVerified: false,
          httpStatus: initRes.status,
          contentType: initRpc.contentType || "",
          transport: "http",
          serverInfo: null,
          protocolVersion: null,
          elapsedMs: Date.now() - startMs,
          warnings: extraWarnings,
          error: initRpc.error,
        };
      }

      const initCheck = this.validateInitializeMessage(initRpc.message, 1);
      if (!initCheck.ok) {
        return {
          ok: false,
          status: "reachable_error",
          reachable: true,
          authRequired: false,
          handshakeOk: false,
          toolsVerified: false,
          httpStatus: initRes.status,
          contentType: initRpc.contentType || "",
          transport: "http",
          serverInfo: null,
          protocolVersion: null,
          rpcError: initCheck.rpcError,
          elapsedMs: Date.now() - startMs,
          warnings: extraWarnings,
          error: initCheck.error,
        };
      }

      handshakeOk = true;
      serverInfo = initCheck.serverInfo;
      if (initCheck.protocolVersion) negotiatedVersion = initCheck.protocolVersion;

      const sessionHeaders = {
        ...baseHeaders,
        "MCP-Protocol-Version": negotiatedVersion,
        ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
      };

      // Step 2: notifications/initialized (best-effort; auth and redirect errors escalate)
      const notifyRes = await fetch(url, {
        method: "POST",
        redirect: "manual",
        headers: sessionHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        signal: ctrl.signal,
      });
      if (notifyRes.status >= 300 && notifyRes.status < 400) {
        lastHttpStatus = notifyRes.status;
        return await handleRedirectResponse(notifyRes, "notifications/initialized", initCheck.protocolVersion);
      }
      try {
        await notifyRes.body?.cancel();
      } catch {}
      if (notifyRes.status === 401 || notifyRes.status === 403) {
        return {
          ok: false,
          status: "auth_required",
          reachable: true,
          authRequired: true,
          handshakeOk: true,
          toolsVerified: false,
          httpStatus: notifyRes.status,
          transport: "http",
          serverInfo,
          protocolVersion: initCheck.protocolVersion,
          elapsedMs: Date.now() - startMs,
          warnings: extraWarnings,
          note: `MCP initialized, but notifications/initialized returned HTTP ${notifyRes.status} (authentication required).`,
          error: `Authentication required (HTTP ${notifyRes.status}).`,
        };
      }

      // Step 3: tools/list verification
      const toolsRes = await fetch(url, {
        method: "POST",
        redirect: "manual",
        headers: sessionHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
        signal: ctrl.signal,
      });

      lastHttpStatus = toolsRes.status;
      if (toolsRes.status >= 300 && toolsRes.status < 400) {
        return await handleRedirectResponse(toolsRes, "tools/list", initCheck.protocolVersion);
      }
      if (toolsRes.status === 401 || toolsRes.status === 403) {
        try {
          await toolsRes.body?.cancel();
        } catch {}
        return {
          ok: false,
          status: "auth_required",
          reachable: true,
          authRequired: true,
          handshakeOk: true,
          toolsVerified: false,
          httpStatus: toolsRes.status,
          transport: "http",
          serverInfo,
          protocolVersion: initCheck.protocolVersion,
          elapsedMs: Date.now() - startMs,
          warnings: extraWarnings,
          note: `MCP initialize succeeded, but tools/list requires authentication (HTTP ${toolsRes.status}).`,
          error: `Authentication required on tools/list (HTTP ${toolsRes.status}).`,
        };
      }

      if (!toolsRes.ok) {
        try {
          await toolsRes.body?.cancel();
        } catch {}
        return {
          ok: false,
          status: "reachable_error",
          reachable: true,
          authRequired: false,
          handshakeOk: true,
          toolsVerified: false,
          httpStatus: toolsRes.status,
          transport: "http",
          serverInfo,
          protocolVersion: initCheck.protocolVersion,
          elapsedMs: Date.now() - startMs,
          warnings: extraWarnings,
          error: `MCP initialize succeeded, but tools/list failed with HTTP ${toolsRes.status} ${toolsRes.statusText}.`,
        };
      }

      const toolsRpc = await this.readJsonRpcHttpResponse(toolsRes, 2);
      if (!toolsRpc.ok) {
        return {
          ok: false,
          status: "reachable_error",
          reachable: true,
          authRequired: false,
          handshakeOk: true,
          toolsVerified: false,
          httpStatus: toolsRes.status,
          contentType: toolsRpc.contentType || "",
          transport: "http",
          serverInfo,
          protocolVersion: initCheck.protocolVersion,
          elapsedMs: Date.now() - startMs,
          warnings: extraWarnings,
          error: `MCP initialize succeeded, but tools/list response was invalid: ${toolsRpc.error}`,
        };
      }

      const tMsg = toolsRpc.message;
      if (tMsg.error !== undefined) {
        const rpcError = isPlainObject(tMsg.error)
          ? { code: tMsg.error.code ?? -32000, message: String(tMsg.error.message || "JSON-RPC error") }
          : { code: -32000, message: String(tMsg.error) };
        if (rpcError.code === -32601 && !initCheck.capabilities?.tools) {
          extraWarnings.push("Server does not advertise tools capability (tools/list returned -32601).");
          return {
            ok: true,
            status: "connected",
            reachable: true,
            authRequired: false,
            handshakeOk: true,
            toolsVerified: false,
            httpStatus: initRes.status,
            contentType: toolsRpc.contentType || "",
            transport: "http",
            serverInfo,
            protocolVersion: initCheck.protocolVersion,
            toolCount: 0,
            tools: [],
            elapsedMs: Date.now() - startMs,
            warnings: extraWarnings,
          };
        }
        return {
          ok: false,
          status: "reachable_error",
          reachable: true,
          authRequired: false,
          handshakeOk: true,
          toolsVerified: false,
          httpStatus: toolsRes.status,
          contentType: toolsRpc.contentType || "",
          transport: "http",
          serverInfo,
          protocolVersion: initCheck.protocolVersion,
          rpcError,
          elapsedMs: Date.now() - startMs,
          warnings: extraWarnings,
          error: `MCP tools/list error (${rpcError.code}): ${rpcError.message}`,
        };
      }

      if (!Array.isArray(tMsg.result?.tools)) {
        return {
          ok: false,
          status: "reachable_error",
          reachable: true,
          authRequired: false,
          handshakeOk: true,
          toolsVerified: false,
          httpStatus: toolsRes.status,
          contentType: toolsRpc.contentType || "",
          transport: "http",
          serverInfo,
          protocolVersion: initCheck.protocolVersion,
          elapsedMs: Date.now() - startMs,
          warnings: extraWarnings,
          error: "MCP tools/list response is missing a valid 'tools' array.",
        };
      }

      const tools = tMsg.result.tools.map((t) => t?.name).filter(Boolean);
      return {
        ok: true,
        status: "connected",
        reachable: true,
        authRequired: false,
        handshakeOk: true,
        toolsVerified: true,
        httpStatus: initRes.status,
        contentType: toolsRpc.contentType || "",
        transport: "http",
        serverInfo,
        protocolVersion: initCheck.protocolVersion,
        toolCount: tools.length,
        tools: tools.slice(0, 60),
        elapsedMs: Date.now() - startMs,
        warnings: extraWarnings,
      };
    } catch (err) {
      const timedOut = err?.name === "AbortError";
      return {
        ok: false,
        status: handshakeOk ? "reachable_error" : "unreachable",
        reachable: handshakeOk,
        authRequired: false,
        handshakeOk,
        toolsVerified: false,
        httpStatus: lastHttpStatus,
        transport: "http",
        serverInfo,
        elapsedMs: Date.now() - startMs,
        warnings: extraWarnings,
        error: timedOut
          ? handshakeOk
            ? "MCP initialize succeeded, but tools/list timed out after 6s."
            : "HTTP probe timed out after 6s."
          : err instanceof Error
            ? err.message
            : String(err),
      };
    } finally {
      clearTimeout(timer);
      if (sessionId) {
        try {
          const closeCtrl = new AbortController();
          const closeTimer = setTimeout(() => closeCtrl.abort(), 300);
          try {
            const delRes = await fetch(url, {
              method: "DELETE",
              redirect: "manual",
              headers: {
                ...(entry.headers || {}),
                "Mcp-Session-Id": sessionId,
                "MCP-Protocol-Version": negotiatedVersion,
              },
              signal: closeCtrl.signal,
            });
            await delRes.body?.cancel().catch(() => {});
          } finally {
            clearTimeout(closeTimer);
          }
        } catch {}
      }
    }
  }
}
