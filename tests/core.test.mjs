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
  maskSecretUrl,
  maskSensitiveArgs,
  parseMcpJsonInput,
  sanitizeServerEntry,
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
    const plugDir = path.join(sb.workspace, ".agents", "plugins", "md-mcp-secret-api");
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
    }, /Refusing to delete/);
  } finally {
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test("Real live connection probes succeed for both Stdio (dist/server.mjs) and Streamable HTTP", async () => {
  const serverBundle = path.join(PLUGIN_ROOT, "dist", "server.mjs");
  assert.equal(fs.existsSync(serverBundle), true, "dist/server.mjs must be built first");

  const sb = makeSandbox();
  // Start real local HTTP server to test 200 JSON and 401 authRequired
  const httpSrv = http.createServer((req, res) => {
    if (req.url === "/auth-only") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { serverInfo: { name: "local-http-mcp", version: "2.0.0" } },
      })
    );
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
    assert.equal(stdioProbe.serverInfo?.name, "mcp-dock");
    assert.ok(stdioProbe.toolCount >= 8);
    assert.ok(stdioProbe.tools.includes("open_mcp_creator"));

    // 2. Real Streamable HTTP 200 probe
    const httpOk = await sb.manager.testConnection({
      transport: "http",
      serverUrl: `http://127.0.0.1:${port}/mcp`,
    });
    assert.equal(httpOk.ok, true);
    assert.equal(httpOk.httpStatus, 200);
    assert.equal(httpOk.serverInfo?.name, "local-http-mcp");

    // 3. Real Streamable HTTP 401 auth-required probe
    const httpAuth = await sb.manager.testConnection({
      transport: "http",
      serverUrl: `http://127.0.0.1:${port}/auth-only`,
    });
    assert.equal(httpAuth.ok, true);
    assert.equal(httpAuth.authRequired, true);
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
