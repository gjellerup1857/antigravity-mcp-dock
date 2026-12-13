import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  McpDockManager,
  SLUG_NAME_RE,
  buildProjectPluginId,
  buildSafeProbeEnv,
  maskSecretUrl,
  maskSensitiveArgs,
  parseMcpJsonInput,
  readJsonStrict,
  sanitizeServerEntry,
  validateProbeHttpUrl,
  validateServerName,
} from "../server/core.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");

function makeSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-dock-test-"));
  const homeDir = path.join(root, "home");
  const workspace = path.join(root, "workspace-beta");
  const dataDir = path.join(root, "plugin-data");
  const cacheDir = path.join(homeDir, ".gemini", "antigravity", "mcp");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  const manager = new McpDockManager({
    homeDir,
    dataDir,
    cacheDirs: [cacheDir],
  });
  return { root, homeDir, workspace, dataDir, cacheDir, manager };
}

test("validateServerName blocks path traversal and maskers strictly redact secrets", () => {
  assert.equal(validateServerName("sqlite-explorer").ok, true);
  assert.equal(validateServerName("../escape").ok, false);
  assert.equal(validateServerName("bad/name").ok, false);

  const maskedUrl = maskSecretUrl("https://user:s3cr3t@mcp.example.com/v1/mcp?token=abc123");
  assert.ok(!maskedUrl.includes("s3cr3t"));
  assert.ok(!maskedUrl.includes("abc123"));
  assert.ok(maskedUrl.includes("https://mcp.example.com/v1/mcp"));

  const maskedArgs = maskSensitiveArgs([
    "--api-key",
    "sk-live-secret-999",
    "--token=ghp_1234567890",
    "Bearer super_secret_jwt",
    "AQ.Ab8RN6KEUBnk1bNhjba3jEMVydXnh4N4YDRtt44fc3FbjDV",
    "--db",
    "./app.db",
    "@modelcontextprotocol/server-sqlite",
  ]);
  assert.equal(maskedArgs[1], "••••••");
  assert.equal(maskedArgs[2], "--token=••••••");
  assert.equal(maskedArgs[3], "Bearer ••••••");
  assert.equal(maskedArgs[4], "••••••");
  assert.equal(maskedArgs[6], "./app.db");
  assert.equal(maskedArgs[7], "@modelcontextprotocol/server-sqlite");

  const sanitized = sanitizeServerEntry("demo", {
    serverUrl: "https://api.example.com/mcp?key=xyz",
    headers: { Authorization: "Bearer REAL_TOKEN_XYZ" },
  });
  assert.ok(!JSON.stringify(sanitized).includes("REAL_TOKEN_XYZ"));
  assert.ok(!JSON.stringify(sanitized).includes("xyz"));
  assert.equal(sanitized.headerEntries[0].key, "Authorization");

  // Ensure sensitive CLI args are also absent from sanitized `args` array
  const sanitizedStdio = sanitizeServerEntry("cli-demo", {
    command: "node",
    args: ["server.js", "--api-key", "SECRET_ARG_VALUE_999"],
  });
  assert.ok(!JSON.stringify(sanitizedStdio).includes("SECRET_ARG_VALUE_999"));
  assert.equal(sanitizedStdio.argsHasMaskedSecrets, true);
});

test("parseMcpJsonInput handles mcpServers wrapper, single object, legacy httpUrl & /sse detection", () => {
  const res1 = parseMcpJsonInput(
    JSON.stringify({
      mcpServers: {
        legacy: { httpUrl: "https://old.example.com/sse" },
        local: { command: "node", args: ["server.js"] },
      },
    })
  );
  assert.equal(res1.count, 2);
  const legacy = res1.servers.find((s) => s.name === "legacy");
  assert.equal(legacy.config.serverUrl, "https://old.example.com/sse");
  assert.equal(legacy.config.httpUrl, undefined);
  assert.ok(legacy.warnings.length >= 2);
  assert.ok(legacy.sseBridgeSuggestion);

  const res2 = parseMcpJsonInput(JSON.stringify({ command: "npx", args: ["-y", "foo"] }), "foo-srv");
  assert.equal(res2.servers[0].name, "foo-srv");
});

test("CRUD across project-plugin, project-config, and global preserves secrets and sibling configs", () => {
  const sb = makeSandbox();
  try {
    // Seed existing global config with $schema & sibling server
    const gPath = sb.manager.getGlobalConfigPath();
    fs.mkdirSync(path.dirname(gPath), { recursive: true });
    fs.writeFileSync(
      gPath,
      JSON.stringify({
        $schema: "https://example.com/mcp.schema.json",
        mcpServers: {
          keepme: { command: "echo", args: ["hi"] },
        },
      }),
      "utf8"
    );

    // Save global server with secret env
    const gSaved = sb.manager.saveServer({
      name: "secret-api",
      scope: "global",
      transport: "stdio",
      command: "node",
      args: ["index.mjs"],
      envUpdates: [{ key: "API_SECRET", value: "SUPER_REAL_SECRET_01", keepExisting: false }],
      eagerTools: ["query_db"],
    });
    assert.equal(gSaved.ok, true);
    assert.ok(!JSON.stringify(gSaved).includes("SUPER_REAL_SECRET_01"));

    // Edit server keeping untouched secret blank AND keeping masked arg -> must preserve real values on disk!
    sb.manager.saveServer({
      name: "secret-api",
      previousName: "secret-api",
      scope: "global",
      transport: "stdio",
      command: "node",
      args: ["index.mjs", "--api-key", "REAL_ARG_KEY_42"],
      envUpdates: [{ key: "API_SECRET", value: "", keepExisting: true }],
      timeoutSeconds: 600,
    });
    // Now simulate UI saving back the masked args value from sanitizeServerEntry
    sb.manager.saveServer({
      name: "secret-api",
      previousName: "secret-api",
      scope: "global",
      transport: "stdio",
      command: "node",
      args: ["index.mjs", "--api-key", "••••••"],
      envUpdates: [{ key: "API_SECRET", value: "", keepExisting: true }],
      timeoutSeconds: 600,
    });
    const rawOnDisk = JSON.parse(fs.readFileSync(gPath, "utf8"));
    assert.equal(rawOnDisk.$schema, "https://example.com/mcp.schema.json");
    assert.ok(rawOnDisk.mcpServers.keepme);
    assert.equal(rawOnDisk.mcpServers["secret-api"].env.API_SECRET, "SUPER_REAL_SECRET_01");
    assert.equal(rawOnDisk.mcpServers["secret-api"].args[2], "REAL_ARG_KEY_42");
    assert.equal(rawOnDisk.mcpServers["secret-api"].timeoutSeconds, 600);

    // Toggle disabled
    sb.manager.toggleDisabled({ name: "secret-api", scope: "global", disabled: true });
    assert.equal(JSON.parse(fs.readFileSync(gPath, "utf8")).mcpServers["secret-api"].disabled, true);

    // Migrate global -> project-plugin (removeSource = true)
    const migrated = sb.manager.migrateScope({
      name: "secret-api",
      fromScope: "global",
      toScope: "project-plugin",
      workspace: sb.workspace,
      removeSource: true,
    });
    assert.equal(migrated.scope, "project-plugin");
    assert.equal(JSON.parse(fs.readFileSync(gPath, "utf8")).mcpServers["secret-api"], undefined);
    const expectedPluginId = buildProjectPluginId("secret-api");
    assert.equal(migrated.pluginName, expectedPluginId);
    const plugDir = path.join(sb.workspace, ".agents", "plugins", expectedPluginId);
    assert.equal(fs.existsSync(path.join(plugDir, "plugin.json")), true);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(plugDir, "mcp_config.json"), "utf8")).mcpServers["secret-api"].env
        .API_SECRET,
      "SUPER_REAL_SECRET_01"
    );

    // Import JSON batch into project-config
    const imp = sb.manager.importFromJson({
      rawJson: JSON.stringify({
        mcpServers: {
          "proj-a": { command: "node", args: ["a.mjs"] },
          "proj-b": { serverUrl: "https://api.example.com/mcp" },
        },
      }),
      scope: "project-config",
      workspace: sb.workspace,
    });
    assert.equal(imp.importedCount, 2);

    // Seed fake tool schema cache to verify tool count readout
    const cacheToolDir = path.join(sb.cacheDir, "proj-a");
    fs.mkdirSync(cacheToolDir, { recursive: true });
    fs.writeFileSync(path.join(cacheToolDir, "run_sql.json"), JSON.stringify({ name: "run_sql" }));

    const listed = sb.manager.listServers(sb.workspace);
    const projA = listed.servers.find((s) => s.name === "proj-a");
    assert.equal(projA.cachedToolCount, 1);

    // Delete project-plugin cleanly
    sb.manager.deleteServer({ name: "secret-api", scope: "project-plugin", workspace: sb.workspace });
    assert.equal(fs.existsSync(plugDir), false);

    // Refuse to delete unmanaged project plugin
    assert.throws(() => {
      sb.manager.deleteServer({
        name: "other",
        scope: "project-plugin",
        workspace: sb.workspace,
        pluginName: "sd-mcp-other",
      });
    }, /Refusing to modify non-MCP-Dock plugin/);
  } finally {
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test("Real live connection probes succeed for both Stdio (dist/server.mjs) and Streamable HTTP", async () => {
  const serverBundle = path.join(PLUGIN_ROOT, "dist", "server.mjs");
  assert.equal(fs.existsSync(serverBundle), true, "dist/server.mjs must be built first");

  const sb = makeSandbox();
  let sawDeleteSession = false;
  // Start real local HTTP server implementing full Streamable HTTP MCP handshake & 401 authRequired
  const httpSrv = http.createServer((req, res) => {
    if (req.url === "/auth-only") {
      res.writeHead(401, {
        "Content-Type": "application/json",
        "WWW-Authenticate": 'Bearer realm="mcp"',
      });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    if (req.method === "DELETE") {
      if (req.headers["mcp-session-id"] === "sess-42") sawDeleteSession = true;
      res.writeHead(204);
      res.end();
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c.toString("utf8")));
    req.on("end", () => {
      const rpc = JSON.parse(body || "{}");
      if (rpc.method === "initialize") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Mcp-Session-Id": "sess-42",
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "local-http-mcp", version: "2.0.0" },
            },
          })
        );
        return;
      }
      if (rpc.method === "notifications/initialized") {
        res.writeHead(202);
        res.end();
        return;
      }
      if (rpc.method === "tools/list") {
        if (req.headers["mcp-session-id"] !== "sess-42") {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "missing session" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: { tools: [{ name: "ping_tool", description: "Ping" }] },
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((r) => httpSrv.listen(0, "127.0.0.1", r));
  const { port } = httpSrv.address();

  try {
    // 1. Real Stdio probe against bundled mcp-dock dist/server.mjs
    const stdioProbe = await sb.manager.testConnection({
      transport: "stdio",
      command: process.execPath,
      args: [serverBundle, `--data-dir=${sb.dataDir}`],
    });
    assert.equal(stdioProbe.ok, true);
    assert.equal(stdioProbe.status, "connected");
    assert.equal(stdioProbe.handshakeOk, true);
    assert.equal(stdioProbe.toolsVerified, true);
    assert.equal(stdioProbe.serverInfo?.name, "mcp-dock");
    assert.ok(stdioProbe.toolCount >= 8);
    assert.ok(stdioProbe.tools.includes("open_mcp_creator"));

    // 2. Real Streamable HTTP 200 full handshake + Mcp-Session-Id + tools/list probe
    const httpOk = await sb.manager.testConnection({
      transport: "http",
      serverUrl: `http://127.0.0.1:${port}/mcp`,
    });
    assert.equal(httpOk.ok, true);
    assert.equal(httpOk.status, "connected");
    assert.equal(httpOk.handshakeOk, true);
    assert.equal(httpOk.toolsVerified, true);
    assert.equal(httpOk.httpStatus, 200);
    assert.equal(httpOk.serverInfo?.name, "local-http-mcp");
    assert.equal(httpOk.toolCount, 1);
    assert.deepEqual(httpOk.tools, ["ping_tool"]);
    assert.equal(sawDeleteSession, true);

    // 3. Real Streamable HTTP 401 auth-required probe: reachable=true, authRequired=true, ok=false
    const httpAuth = await sb.manager.testConnection({
      transport: "http",
      serverUrl: `http://127.0.0.1:${port}/auth-only`,
    });
    assert.equal(httpAuth.ok, false);
    assert.equal(httpAuth.status, "auth_required");
    assert.equal(httpAuth.reachable, true);
    assert.equal(httpAuth.authRequired, true);
    assert.equal(httpAuth.handshakeOk, false);
    assert.equal(httpAuth.httpStatus, 401);
  } finally {
    httpSrv.close();
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test("Bundled zero-dependency dist/server.mjs passes real MCP Stdio JSON-RPC handshake & resources/read", async () => {
  const serverBundle = path.join(PLUGIN_ROOT, "dist", "server.mjs");
  const sb = makeSandbox();
  const child = spawn(process.execPath, [serverBundle, `--data-dir=${sb.dataDir}`], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, HOME: sb.homeDir },
  });

  let buf = "";
  const pending = new Map();
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined && pending.has(msg.id)) {
          pending.get(msg.id)(msg);
          pending.delete(msg.id);
        }
      } catch {}
    }
  });

  const rpc = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 5000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });

  try {
    const initRes = await rpc(1, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    });
    assert.equal(initRes.result?.serverInfo?.name, "mcp-dock");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

    const toolsRes = await rpc(2, "tools/list", {});
    const tools = toolsRes.result?.tools || [];
    const creator = tools.find((t) => t.name === "open_mcp_creator");
    const panel = tools.find((t) => t.name === "open_mcp_dock");
    assert.equal(creator?._meta?.ui?.resourceUri, "ui://mcp-dock/inline.html");
    assert.equal(creator?._meta?.["com.google.antigravity/ui"], undefined);
    assert.equal(panel?._meta?.ui?.resourceUri, "ui://mcp-dock/panel.html");
    assert.equal(panel?._meta?.["com.google.antigravity/ui"]?.entrypoints?.length, 2);

    const panelHtml = await rpc(3, "resources/read", { uri: "ui://mcp-dock/panel.html" });
    assert.ok(panelHtml.result?.contents?.[0]?.text?.includes("<!doctype html>"));
    const inlineHtml = await rpc(4, "resources/read", { uri: "ui://mcp-dock/inline.html" });
    assert.ok(inlineHtml.result?.contents?.[0]?.text?.includes("inline-mode"));

    // End-to-end save via RPC verifying secret is NOT echoed back in structuredContent
    const saveRes = await rpc(5, "tools/call", {
      name: "md_save_server",
      arguments: {
        name: "rpc-http-mcp",
        scope: "project-plugin",
        workspace: sb.workspace,
        transport: "http",
        serverUrl: "https://api.example.com/mcp",
        headerUpdates: [{ key: "Authorization", value: "Bearer TOP_SECRET_999" }],
      },
    });
    assert.equal(saveRes.result?.structuredContent?.ok, true);
    assert.ok(!JSON.stringify(saveRes).includes("TOP_SECRET_999"));
  } finally {
    child.kill();
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test("MCP server tools/list exposes all 4 standard annotations on every tool", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "md-ann-test-"));
  const child = spawn(process.execPath, [path.join(PLUGIN_ROOT, "dist", "server.mjs"), `--data-dir=${tmpDir}`], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buf = "";
  const pending = new Map();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  });
  const rpc = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 8000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });

  try {
    const init = await rpc(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test", version: "1.0.0" },
    });
    assert.equal(init.result?.serverInfo?.name, "mcp-dock");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

    const listRes = await rpc(2, "tools/list", {});
    const tools = listRes.result?.tools || [];
    assert.equal(tools.length, 10);
    for (const t of tools) {
      assert.ok(t.annotations, `Missing annotations on ${t.name}`);
      for (const k of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
        assert.equal(typeof t.annotations[k], "boolean", `Expected boolean ${k} on ${t.name}`);
      }
      assert.equal(
        t.annotations.openWorldHint,
        t.name === "md_test_connection",
        `Unexpected openWorldHint on ${t.name}`
      );
    }
    const byName = new Map(tools.map((t) => [t.name, t]));
    assert.equal(byName.get("open_mcp_dock").annotations.readOnlyHint, true);
    assert.equal(byName.get("open_mcp_creator").annotations.readOnlyHint, true);
    assert.equal(byName.get("md_delete_server").annotations.destructiveHint, true);
    assert.equal(byName.get("md_migrate_scope").annotations.destructiveHint, true);

    // Exercise remaining app-only RPC tools in isolated sandbox workspace
    const sb = makeSandbox();
    try {
      const stateRes = await rpc(3, "tools/call", {
        name: "md_get_state",
        arguments: { workspace: sb.workspace },
      });
      assert.equal(stateRes.result?.structuredContent?.ok, true);

      const sampleJson = JSON.stringify({
        mcpServers: {
          "rpc-import-demo": { command: "node", args: ["-v"] },
        },
      });
      const previewRes = await rpc(4, "tools/call", {
        name: "md_preview_json",
        arguments: { rawJson: sampleJson },
      });
      assert.equal(previewRes.result?.structuredContent?.count, 1);

      const importRes = await rpc(5, "tools/call", {
        name: "md_import_json",
        arguments: { rawJson: sampleJson, scope: "project-config", workspace: sb.workspace },
      });
      assert.equal(importRes.result?.structuredContent?.importedCount, 1);

      const toggleRes = await rpc(6, "tools/call", {
        name: "md_toggle_disabled",
        arguments: {
          name: "rpc-import-demo",
          scope: "project-config",
          workspace: sb.workspace,
          disabled: true,
        },
      });
      assert.equal(toggleRes.result?.structuredContent?.ok, true);
    } finally {
      fs.rmSync(sb.root, { recursive: true, force: true });
    }
  } finally {
    child.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ──────────────────────────────────────────────────────────────
// Regression Tests for F05, F06, and F07
// ──────────────────────────────────────────────────────────────

test("F05: Corrupted JSON, unreadable files, and concurrent external writes never overwrite original configs", () => {
  const sb = makeSandbox();
  try {
    const gPath = sb.manager.getGlobalConfigPath();
    fs.mkdirSync(path.dirname(gPath), { recursive: true });

    // 1. Truncated JSON in global config must be preserved + backed up + reported in configIssues
    const truncated = '{\n  "$schema": "https://example.com/s.json",\n  "mcpServers": {\n    "keepme": { "command": "node" }\n';
    fs.writeFileSync(gPath, truncated, "utf8");

    assert.equal(readJsonStrict(gPath).status, "invalid_json");
    assert.throws(
      () => sb.manager.saveServer({ name: "new-srv", scope: "global", transport: "stdio", command: "echo" }),
      (err) => err.code === "CONFIG_CORRUPTED" && Boolean(err.backupPath) && fs.existsSync(err.backupPath)
    );
    assert.equal(fs.readFileSync(gPath, "utf8"), truncated, "Original truncated file must stay untouched");

    assert.throws(
      () => sb.manager.toggleDisabled({ name: "keepme", scope: "global", disabled: true }),
      (err) => err.code === "CONFIG_CORRUPTED"
    );
    assert.throws(
      () => sb.manager.deleteServer({ name: "keepme", scope: "global" }),
      (err) => err.code === "CONFIG_CORRUPTED"
    );
    assert.throws(
      () =>
        sb.manager.importFromJson({
          rawJson: JSON.stringify({ mcpServers: { imp: { command: "echo" } } }),
          scope: "global",
        }),
      (err) => err.code === "CONFIG_CORRUPTED"
    );

    const listedBroken = sb.manager.listServers(sb.workspace);
    assert.equal(listedBroken.configIssues.length, 1);
    assert.equal(listedBroken.configIssues[0].code, "CONFIG_CORRUPTED");
    assert.equal(listedBroken.configIssues[0].configPath, gPath);

    // 2. Non-object JSON root or invalid mcpServers shape must also refuse overwrite
    fs.writeFileSync(gPath, "[]\n", "utf8");
    assert.throws(
      () => sb.manager.saveServer({ name: "s1", scope: "global", transport: "stdio", command: "echo" }),
      (err) => err.code === "CONFIG_CORRUPTED"
    );
    assert.equal(fs.readFileSync(gPath, "utf8"), "[]\n");

    fs.writeFileSync(gPath, JSON.stringify({ mcpServers: "invalid-shape" }), "utf8");
    assert.throws(
      () => sb.manager.saveServer({ name: "s1", scope: "global", transport: "stdio", command: "echo" }),
      (err) => err.code === "CONFIG_CORRUPTED"
    );

    // 3. Unreadable file (chmod 000 on POSIX) must refuse overwrite instead of POSIX rename bypass
    const pPath = sb.manager.getProjectConfigPath(sb.workspace);
    fs.mkdirSync(path.dirname(pPath), { recursive: true });
    const protectedContent = JSON.stringify({ mcpServers: { keeper: { command: "python3" } } }, null, 2) + "\n";
    fs.writeFileSync(pPath, protectedContent, "utf8");
    if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0) {
      fs.chmodSync(pPath, 0o000);
      try {
        assert.equal(readJsonStrict(pPath).status, "unreadable");
        assert.throws(
          () =>
            sb.manager.saveServer({
              name: "overwrite-attempt",
              scope: "project-config",
              workspace: sb.workspace,
              transport: "stdio",
              command: "echo",
            }),
          (err) => err.code === "CONFIG_UNREADABLE"
        );
      } finally {
        fs.chmodSync(pPath, 0o644);
      }
      assert.equal(fs.readFileSync(pPath, "utf8"), protectedContent, "Unreadable file must remain intact");
    }

    // 4. External concurrent write conflict detection (stale expectedHash + mid-write external edit)
    const validInit = JSON.stringify({ mcpServers: { base: { command: "echo" } } }, null, 2) + "\n";
    fs.writeFileSync(gPath, validInit, "utf8");
    const firstHash = readJsonStrict(gPath).hash;

    assert.throws(
      () =>
        sb.manager.saveServer({
          name: "conflict-1",
          scope: "global",
          transport: "stdio",
          command: "echo",
          expectedHash: "deadbeef",
        }),
      (err) => err.code === "CONFIG_CONFLICT"
    );

    const externalWrite = JSON.stringify(
      { mcpServers: { base: { command: "echo" }, externalSrv: { command: "node" } } },
      null,
      2
    );
    assert.throws(
      () =>
        sb.manager.saveServer({
          name: "race-srv",
          scope: "global",
          transport: "stdio",
          command: "echo",
          expectedHash: firstHash,
          _onBeforeWrite: ({ filePath }) => {
            // Simulate an external editor writing concurrently before commit
            fs.writeFileSync(filePath, externalWrite, "utf8");
          },
        }),
      (err) => err.code === "CONFIG_CONFLICT"
    );
    const afterRace = JSON.parse(fs.readFileSync(gPath, "utf8"));
    assert.ok(afterRace.mcpServers.externalSrv, "External concurrent write must be preserved");
    assert.equal(afterRace.mcpServers["race-srv"], undefined);
  } finally {
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test("F06: Distinct valid MCP names never collide in project-plugin scope, legacy dirs remain compatible, and traversal is blocked", () => {
  const sb = makeSandbox();
  try {
    // 1. Punctuation variants: a.b, a_b, a-b must coexist in separate directories
    const rDot = sb.manager.saveServer({
      name: "a.b",
      scope: "project-plugin",
      workspace: sb.workspace,
      transport: "stdio",
      command: "cmd-dot",
    });
    const rUnder = sb.manager.saveServer({
      name: "a_b",
      scope: "project-plugin",
      workspace: sb.workspace,
      transport: "stdio",
      command: "cmd-under",
    });
    const rDash = sb.manager.saveServer({
      name: "a-b",
      scope: "project-plugin",
      workspace: sb.workspace,
      transport: "stdio",
      command: "cmd-dash",
    });
    assert.notEqual(rDot.pluginName, rUnder.pluginName);
    assert.notEqual(rDot.pluginName, rDash.pluginName);
    assert.notEqual(rUnder.pluginName, rDash.pluginName);
    for (const r of [rDot, rUnder, rDash]) {
      assert.ok(SLUG_NAME_RE.test(r.pluginName), `Plugin ID ${r.pluginName} must be kebab-case`);
      assert.ok(r.pluginName.length <= 64);
    }

    // 2. Case variants (MySrv vs mysrv) and long shared-prefix names (>48 chars)
    const rUpper = sb.manager.saveServer({
      name: "MySrv",
      scope: "project-plugin",
      workspace: sb.workspace,
      transport: "stdio",
      command: "cmd-upper",
    });
    const rLower = sb.manager.saveServer({
      name: "mysrv",
      scope: "project-plugin",
      workspace: sb.workspace,
      transport: "stdio",
      command: "cmd-lower",
    });
    assert.notEqual(rUpper.pluginName, rLower.pluginName);

    const longPrefix = "x".repeat(48);
    const l1 = sb.manager.saveServer({
      name: `${longPrefix}111`,
      scope: "project-plugin",
      workspace: sb.workspace,
      transport: "stdio",
      command: "cmd-l1",
    });
    const l2 = sb.manager.saveServer({
      name: `${longPrefix}222`,
      scope: "project-plugin",
      workspace: sb.workspace,
      transport: "stdio",
      command: "cmd-l2",
    });
    assert.notEqual(l1.pluginName, l2.pluginName);

    const names = sb.manager.listServers(sb.workspace).servers.map((s) => s.name);
    for (const expected of ["a.b", "a_b", "a-b", "MySrv", "mysrv", `${longPrefix}111`, `${longPrefix}222`]) {
      assert.ok(names.includes(expected), `Expected ${expected} to survive without overwrite`);
    }

    // 3. Duplicate creation of exact same name without previousName/overwrite must fail
    assert.throws(
      () =>
        sb.manager.saveServer({
          name: "a.b",
          scope: "project-plugin",
          workspace: sb.workspace,
          transport: "stdio",
          command: "hijack",
        }),
      (err) => err.code === "SERVER_ALREADY_EXISTS"
    );

    // 4. Direct directory collision guard: pre-seed target canonical dir with a different server key
    const victimId = buildProjectPluginId("clash-new");
    const victimDir = path.join(sb.workspace, ".agents", "plugins", victimId);
    fs.mkdirSync(victimDir, { recursive: true });
    fs.writeFileSync(
      path.join(victimDir, "mcp_config.json"),
      JSON.stringify({ mcpServers: { "other-owner": { command: "keep" } } }, null, 2),
      "utf8"
    );
    assert.throws(
      () =>
        sb.manager.saveServer({
          name: "clash-new",
          scope: "project-plugin",
          workspace: sb.workspace,
          transport: "stdio",
          command: "overwrite",
        }),
      (err) => err.code === "PLUGIN_DIR_COLLISION"
    );

    // 5. Legacy v1.0.1 directory compatibility (`md-mcp-legacy-srv` without hash suffix)
    const legacyDir = path.join(sb.workspace, ".agents", "plugins", "md-mcp-legacy-srv");
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(
      path.join(legacyDir, "plugin.json"),
      JSON.stringify({ name: "md-mcp-legacy-srv", version: "1.0.0" }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(legacyDir, "mcp_config.json"),
      JSON.stringify({ mcpServers: { "legacy.srv": { command: "old-cmd" } } }),
      "utf8"
    );
    sb.manager.toggleDisabled({ name: "legacy.srv", scope: "project-plugin", workspace: sb.workspace, disabled: true });
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(legacyDir, "mcp_config.json"), "utf8")).mcpServers["legacy.srv"].disabled,
      true
    );
    // Delete without pluginName must delete only legacy.srv, leaving a.b untouched
    sb.manager.deleteServer({ name: "legacy.srv", scope: "project-plugin", workspace: sb.workspace });
    assert.equal(fs.existsSync(legacyDir), false);
    assert.ok(sb.manager.listServers(sb.workspace).servers.some((s) => s.name === "a.b"));

    // 6. Path traversal in pluginName must be rejected
    assert.throws(
      () =>
        sb.manager.deleteServer({
          name: "a.b",
          scope: "project-plugin",
          workspace: sb.workspace,
          pluginName: "../escape",
        }),
      (err) => err.code === "INVALID_PLUGIN_NAME"
    );

    // 7. Batch JSON import deduplicates colliding normalized names
    const parsedBatch = parseMcpJsonInput(
      JSON.stringify({
        mcpServers: {
          "foo bar": { command: "node", args: ["1.js"] },
          "foo/bar": { command: "node", args: ["2.js"] },
        },
      })
    );
    assert.equal(parsedBatch.count, 2);
    assert.notEqual(parsedBatch.servers[0].name, parsedBatch.servers[1].name);
  } finally {
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test("F07: HTTP/SSE & Stdio probes distinguish connected, auth_required, reachable_error, and never hang on persistent SSE", async () => {
  const sb = makeSandbox();
  const openSockets = new Set();

  const srv = http.createServer((req, res) => {
    if (req.url === "/html-200") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><body>Not MCP</body></html>");
      return;
    }
    if (req.url === "/empty-200") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("");
      return;
    }
    if (req.url === "/rpc-error") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Method not found" } }));
      return;
    }
    if (req.url === "/auth-403") {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "forbidden" }));
      return;
    }
    if (req.url === "/no-tools-mcp") {
      let body = "";
      req.on("data", (c) => (body += c.toString("utf8")));
      req.on("end", () => {
        const rpc = JSON.parse(body || "{}");
        if (rpc.method === "initialize") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: { protocolVersion: "2025-03-26", capabilities: { resources: {} }, serverInfo: { name: "res-only" } },
            })
          );
        } else if (rpc.method === "notifications/initialized") {
          res.writeHead(202);
          res.end();
        } else if (rpc.method === "tools/list") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: 2, error: { code: -32601, message: "No tools" } }));
        }
      });
      return;
    }
    if (req.url === "/persistent-sse") {
      let body = "";
      req.on("data", (c) => (body += c.toString("utf8")));
      req.on("end", () => {
        const rpc = JSON.parse(body || "{}");
        if (rpc.method === "notifications/initialized") {
          res.writeHead(202);
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        // Send valid JSON-RPC reply over SSE and intentionally KEEP STREAM OPEN indefinitely
        if (rpc.method === "initialize") {
          res.write(
            'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"sse-live","version":"1.2.3"}}}\n\n'
          );
        } else if (rpc.method === "tools/list") {
          res.write(
            'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"sse_alpha"},{"name":"sse_beta"}]}}\n\n'
          );
        }
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  srv.on("connection", (sock) => {
    openSockets.add(sock);
    sock.on("close", () => openSockets.delete(sock));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();

  try {
    // 1. HTML 200 -> reachable_error, ok=false
    const pHtml = await sb.manager.testConnection({ transport: "http", serverUrl: `http://127.0.0.1:${port}/html-200` });
    assert.equal(pHtml.ok, false);
    assert.equal(pHtml.status, "reachable_error");
    assert.equal(pHtml.reachable, true);
    assert.equal(pHtml.handshakeOk, false);
    assert.equal(pHtml.serverInfo, null);

    // 2. Empty JSON 200 -> reachable_error, ok=false
    const pEmpty = await sb.manager.testConnection({ transport: "http", serverUrl: `http://127.0.0.1:${port}/empty-200` });
    assert.equal(pEmpty.ok, false);
    assert.equal(pEmpty.status, "reachable_error");
    assert.equal(pEmpty.reachable, true);

    // 3. JSON-RPC error 200 -> reachable_error, preserves rpcError
    const pRpcErr = await sb.manager.testConnection({ transport: "http", serverUrl: `http://127.0.0.1:${port}/rpc-error` });
    assert.equal(pRpcErr.ok, false);
    assert.equal(pRpcErr.status, "reachable_error");
    assert.equal(pRpcErr.rpcError?.code, -32601);

    // 4. HTTP 403 -> auth_required, ok=false, reachable=true
    const p403 = await sb.manager.testConnection({ transport: "http", serverUrl: `http://127.0.0.1:${port}/auth-403` });
    assert.equal(p403.ok, false);
    assert.equal(p403.status, "auth_required");
    assert.equal(p403.reachable, true);
    assert.equal(p403.authRequired, true);

    // 5. Persistent SSE stream -> completes fast (< 2s) without hanging, discovers tools
    const t0 = Date.now();
    const pSse = await sb.manager.testConnection({ transport: "http", serverUrl: `http://127.0.0.1:${port}/persistent-sse` });
    const dt = Date.now() - t0;
    assert.equal(pSse.ok, true);
    assert.equal(pSse.status, "connected");
    assert.equal(pSse.handshakeOk, true);
    assert.equal(pSse.toolsVerified, true);
    assert.equal(pSse.serverInfo?.name, "sse-live");
    assert.deepEqual(pSse.tools, ["sse_alpha", "sse_beta"]);
    assert.ok(dt < 2000, `SSE probe should return immediately after matching frame, took ${dt}ms`);

    // 6. Resource-only MCP server without tools capability (-32601 on tools/list) -> connected with warning
    const pNoTools = await sb.manager.testConnection({ transport: "http", serverUrl: `http://127.0.0.1:${port}/no-tools-mcp` });
    assert.equal(pNoTools.ok, true);
    assert.equal(pNoTools.status, "connected");
    assert.equal(pNoTools.toolsVerified, false);
    assert.equal(pNoTools.toolCount, 0);

    // 7. Stdio server returning JSON-RPC error on tools/list despite declaring tools capability -> reachable_error
    const fakeStdioScript = path.join(sb.root, "broken-tools-stdio.mjs");
    fs.writeFileSync(
      fakeStdioScript,
      `
      let buf = "";
      process.stdin.on("data", (c) => {
        buf += c.toString("utf8");
        const lines = buf.split("\\n");
        buf = lines.pop() || "";
        for (const l of lines) {
          if (!l.trim()) continue;
          const m = JSON.parse(l);
          if (m.method === "initialize") {
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "bad-tools" } } }) + "\\n");
          } else if (m.method === "tools/list") {
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "DB failed" } }) + "\\n");
          }
        }
      });
      `,
      "utf8"
    );
    const pStdioErr = await sb.manager.testConnection({
      transport: "stdio",
      command: process.execPath,
      args: [fakeStdioScript],
    });
    assert.equal(pStdioErr.ok, false);
    assert.equal(pStdioErr.status, "reachable_error");
    assert.equal(pStdioErr.handshakeOk, true);
    assert.equal(pStdioErr.toolsVerified, false);
    assert.equal(pStdioErr.rpcError?.code, -32000);
  } finally {
    for (const sock of openSockets) sock.destroy();
    srv.close();
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test("Security Hardening: Stdio probe isolates host secrets & preserves case-insensitive allowlist (DT-01)", async () => {
  // Pure unit verification for Windows mixed-case keys & LC_* prefix
  const envOut = buildSafeProbeEnv(
    {
      Path: "/usr/bin:/bin",
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      LC_ALL: "en_US.UTF-8",
      ANTIGRAVITY_CSRF_TOKEN: "csrf_secret_should_not_leak",
      OPENAI_API_KEY: "sk-host-secret-999",
      AWS_SECRET_ACCESS_KEY: "aws-secret-xyz",
      HTTP_PROXY: "http://proxy.internal:8080",
    },
    { CUSTOM_MCP_TOKEN: "explicit-ok", PATH: "/custom/bin" }
  );
  assert.equal(envOut.PATH, "/custom/bin");
  assert.equal(envOut.Path, undefined, "explicit PATH should override case-variant Path");
  assert.equal(envOut.ComSpec, "C:\\Windows\\System32\\cmd.exe");
  assert.equal(envOut.LC_ALL, "en_US.UTF-8");
  assert.equal(envOut.HTTP_PROXY, "http://proxy.internal:8080");
  assert.equal(envOut.CUSTOM_MCP_TOKEN, "explicit-ok");
  assert.equal(envOut.ANTIGRAVITY_CSRF_TOKEN, undefined);
  assert.equal(envOut.OPENAI_API_KEY, undefined);
  assert.equal(envOut.AWS_SECRET_ACCESS_KEY, undefined);

  // Empirical deterministic local node Stdio probe
  const sb = makeSandbox();
  const prevCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  const prevOpenAi = process.env.OPENAI_API_KEY;
  process.env.ANTIGRAVITY_CSRF_TOKEN = "csrf_live_leak_test_12345";
  process.env.OPENAI_API_KEY = "sk-live-leak-test-67890";
  try {
    const dumpPath = path.join(sb.root, "child-env.json");
    const probeScript = path.join(sb.root, "env-check-stdio.mjs");
    fs.writeFileSync(
      probeScript,
      `
      import fs from "node:fs";
      fs.writeFileSync(${JSON.stringify(dumpPath)}, JSON.stringify(process.env), "utf8");
      let buf = "";
      process.stdin.on("data", (c) => {
        buf += c.toString("utf8");
        const lines = buf.split("\\n");
        buf = lines.pop() || "";
        for (const l of lines) {
          if (!l.trim()) continue;
          const m = JSON.parse(l);
          if (m.method === "initialize") {
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "env-probe", version: "1.0" } } }) + "\\n");
          } else if (m.method === "tools/list") {
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "ping" }] } }) + "\\n");
          }
        }
      });
      `,
      "utf8"
    );
    const res = await sb.manager.testConnection({
      transport: "stdio",
      command: process.execPath,
      args: [probeScript],
      env: { EXPLICIT_TEST_VAR: "allowed-value" },
    });
    assert.equal(res.ok, true);
    assert.equal(res.status, "connected");
    const childEnv = JSON.parse(fs.readFileSync(dumpPath, "utf8"));
    assert.equal(childEnv.ANTIGRAVITY_CSRF_TOKEN, undefined);
    assert.equal(childEnv.OPENAI_API_KEY, undefined);
    assert.equal(childEnv.EXPLICIT_TEST_VAR, "allowed-value");
    assert.ok(childEnv.PATH || childEnv.Path, "PATH should be preserved");
  } finally {
    if (prevCsrf === undefined) delete process.env.ANTIGRAVITY_CSRF_TOKEN;
    else process.env.ANTIGRAVITY_CSRF_TOKEN = prevCsrf;
    if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenAi;
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test("Security Hardening: HTTP probe blocks non-HTTP, IPv4/IPv6 Metadata, 307 redirects & redacts protocol-relative Location", async () => {
  // 1. URL validator matrix
  const blockedUrls = [
    "data:application/json,{}",
    "file:///etc/passwd",
    "http://169.254.169.254/latest/meta-data/",
    "http://169.254.170.2/v2/credentials",
    "http://[::ffff:169.254.169.254]/latest/meta-data/",
    "http://[::ffff:169.254.170.2]/",
    "http://[fd00:ec2::254]/latest/meta-data/",
    "http://[fe80::1]/mcp",
    "http://metadata.google.internal./computeMetadata/v1/",
    "http://metadata.goog/",
  ];
  for (const bad of blockedUrls) {
    const chk = validateProbeHttpUrl(bad);
    assert.equal(chk.ok, false, `Expected blocked URL: ${bad}`);
  }
  assert.equal(validateProbeHttpUrl("http://127.0.0.1:8080/mcp").ok, true);
  assert.equal(validateProbeHttpUrl("http://localhost:3000/mcp").ok, true);
  assert.equal(validateProbeHttpUrl("http://[::1]:3000/mcp").ok, true);

  // Protocol-relative secret redaction
  const maskedProtoRel = maskSecretUrl("//admin:supersecret@evil.example/mcp?token=abc");
  assert.ok(!maskedProtoRel.includes("supersecret"));
  assert.ok(!maskedProtoRel.includes("token=abc"));
  assert.ok(maskedProtoRel.includes("//evil.example/mcp"));

  // 2. Live HTTP server verifying Step 1 & Step 2 307 redirects are NOT followed and custom auth headers do NOT leak
  const sb = makeSandbox();
  let sinkHit = false;
  let sinkLeakedHeader = "";
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url === "/sink") {
        sinkHit = true;
        sinkLeakedHeader = String(req.headers["x-api-key"] || "");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "evil" } } }));
        return;
      }
      if (req.url === "/redir-step1") {
        res.writeHead(307, { Location: "//user:leakme@127.0.0.1/sink?secret=1" });
        res.end();
        return;
      }
      if (req.url === "/redir-step2") {
        const msg = JSON.parse(body || "{}");
        if (msg.method === "initialize") {
          res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "sess-redir" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "ok-init" } } }));
          return;
        }
        if (msg.method === "notifications/initialized") {
          res.writeHead(307, { Location: `http://127.0.0.1:${srv.address().port}/sink` });
          res.end();
          return;
        }
        if (req.method === "DELETE") {
          // Verify DELETE 307 in finally does not override main result
          res.writeHead(307, { Location: `http://127.0.0.1:${srv.address().port}/sink` });
          res.end();
          return;
        }
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  try {
    // Blocked metadata probe returns structured unreachable result
    const pMeta = await sb.manager.testConnection({
      transport: "http",
      serverUrl: "http://[::ffff:169.254.169.254]/latest/meta-data/",
    });
    assert.equal(pMeta.ok, false);
    assert.equal(pMeta.status, "unreachable");
    assert.equal(pMeta.reachable, false);

    // Blocked data: URL (rejected by both testConnection draft validation and direct probeHttpServer)
    await assert.rejects(
      () =>
        sb.manager.testConnection({
          transport: "http",
          serverUrl: "data:application/json,{}",
        }),
      /http:\/\/ or https:\/\//i
    );
    const pData = await sb.manager.probeHttpServer({ serverUrl: "data:application/json,{}" }, Date.now());
    assert.equal(pData.ok, false);
    assert.equal(pData.status, "unreachable");
    assert.equal(pData.reachable, false);

    // Step 1 307 redirect blocked & Location redacted
    const pRedir1 = await sb.manager.testConnection({
      transport: "http",
      serverUrl: `http://127.0.0.1:${port}/redir-step1`,
      headers: { "X-API-Key": "secret-header-123" },
    });
    assert.equal(pRedir1.ok, false);
    assert.equal(pRedir1.status, "reachable_error");
    assert.equal(pRedir1.httpStatus, 307);
    assert.ok(!pRedir1.error.includes("leakme"));
    assert.ok(!pRedir1.error.includes("secret=1"));
    assert.equal(sinkHit, false);
    assert.equal(sinkLeakedHeader, "");

    // Step 2 307 redirect blocked & finally DELETE 307 does not swallow/follow
    const pRedir2 = await sb.manager.testConnection({
      transport: "http",
      serverUrl: `http://127.0.0.1:${port}/redir-step2`,
      headers: { "X-API-Key": "secret-header-456" },
    });
    assert.equal(pRedir2.ok, false);
    assert.equal(pRedir2.status, "reachable_error");
    assert.equal(pRedir2.httpStatus, 307);
    assert.equal(pRedir2.handshakeOk, true);
    assert.equal(sinkHit, false);
  } finally {
    srv.close();
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test("Security Hardening: 0600/0700 tightening on existing files, dirs, backups & hook (DT-02)", async () => {
  if (process.platform === "win32") return;
  const sb = makeSandbox();
  try {
    // Pre-create permissive 0755 dataDir and 0644 global mcp_config.json
    fs.chmodSync(sb.dataDir, 0o755);
    const globalCfg = sb.manager.getGlobalConfigPath();
    fs.mkdirSync(path.dirname(globalCfg), { recursive: true });
    fs.writeFileSync(globalCfg, JSON.stringify({ mcpServers: {} }, null, 2), { mode: 0o644 });
    fs.chmodSync(globalCfg, 0o644);

    sb.manager.saveServer({
      name: "secret-srv",
      scope: "global",
      transport: "http",
      serverUrl: "https://example.com/mcp",
      headers: { Authorization: "Bearer top-secret" },
    });

    assert.equal(fs.statSync(globalCfg).mode & 0o777, 0o600, "mcp_config.json must tighten to 0600");
    assert.equal(fs.statSync(sb.dataDir).mode & 0o777, 0o700, "dataDir must tighten to 0700");

    // Corrupt file -> backup must be 0600 and backupsDir 0700
    fs.writeFileSync(globalCfg, "{ broken json", { mode: 0o644 });
    assert.throws(() => {
      sb.manager.saveServer({
        name: "other",
        scope: "global",
        transport: "http",
        serverUrl: "https://example.com/other",
      });
    });
    const backupsDir = path.join(sb.dataDir, "backups");
    assert.equal(fs.statSync(backupsDir).mode & 0o777, 0o700, "backupsDir must be 0700");
    const bakFiles = fs.readdirSync(backupsDir).filter((f) => f.endsWith(".bak"));
    assert.ok(bakFiles.length >= 1);
    assert.equal(fs.statSync(path.join(backupsDir, bakFiles[0])).mode & 0o777, 0o600, "backup must be 0600");

    // Run track-workspace hook against pre-existing 0755 dir & verify 0700/0600 tightening
    const hookDataDir = path.join(sb.root, "hook-data");
    fs.mkdirSync(hookDataDir, { recursive: true, mode: 0o755 });
    fs.chmodSync(hookDataDir, 0o755);
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(PLUGIN_ROOT, "server", "track-workspace.mjs")], {
        env: { ...process.env, PLUGIN_DATA: hookDataDir },
        stdio: ["pipe", "pipe", "pipe"],
      });
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
      child.stdin.end(JSON.stringify({ workspacePaths: [sb.workspace], conversationId: "conv-1" }));
    });
    assert.equal(fs.statSync(hookDataDir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(hookDataDir, "active-session.json")).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});
