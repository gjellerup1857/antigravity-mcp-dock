#!/usr/bin/env node
/**
 * MCP Dock MCP App Server (stdio)
 *
 * Surfaces:
 *  1. ui://mcp-dock/panel.html  -> Side Panel (`aux_pane`) + Left Sidebar (`global`) via `open_mcp_dock`
 *  2. ui://mcp-dock/inline.html -> Inline Chat Card (no entrypoints!) via `open_mcp_creator`
 *
 * Token-efficient & secret-safe:
 *  - Only 2 model-visible tools (`open_mcp_dock`, `open_mcp_creator`)
 *  - All CRUD, JSON import, live probe, toggle, and migration tools are strictly `visibility: ["app"]`
 *    so API keys and headers typed into the UI never enter the model's context window!
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import {
  MCP_TEMPLATES,
  McpDockManager,
  maskSecretUrl,
  maskSensitiveArgs,
  parseMcpJsonInput,
} from "./core.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const PANEL_URI = "ui://mcp-dock/panel.html";
const INLINE_URI = "ui://mcp-dock/inline.html";

function parseCliArgs(argv) {
  let dataDir = process.env.PLUGIN_DATA || "";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--data-dir=")) dataDir = a.slice("--data-dir=".length);
    else if (a === "--data-dir" && argv[i + 1]) dataDir = argv[++i];
  }
  return { dataDir };
}

function loadBundledHtml(filename, envVar) {
  const candidates = [
    process.env[envVar],
    path.join(__dirname, filename),
    path.join(PLUGIN_ROOT, "dist", filename),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return fs.readFileSync(p, "utf8");
  }
  throw new Error(`MCP Dock UI bundle "${filename}" not found. Run 'npm run build'.`);
}

function okResult(text, structuredContent) {
  return {
    content: [{ type: "text", text }],
    structuredContent,
  };
}

function errResult(err) {
  const msg = err instanceof Error ? err.message : String(err);
  const code = err && typeof err === "object" && err.code ? String(err.code) : undefined;
  return {
    isError: true,
    content: [{ type: "text", text: `Error: ${msg}` }],
    structuredContent: { ok: false, error: msg, ...(code ? { code } : {}) },
  };
}

async function main() {
  const { dataDir } = parseCliArgs(process.argv.slice(2));
  const manager = new McpDockManager({ dataDir });

  const server = new McpServer(
    { name: "mcp-dock", version: "1.0.2" },
    { capabilities: { resources: {}, tools: {} } }
  );

  async function detectWorkspace(explicitWorkspace = "") {
    let mcpRoots = [];
    try {
      const caps = server.server.getClientCapabilities();
      if (caps?.roots) {
        const res = await server.server.listRoots();
        if (Array.isArray(res?.roots)) mcpRoots = res.roots;
      }
    } catch {}
    return manager.resolveWorkspace(explicitWorkspace, mcpRoots);
  }

  function buildBootstrapPayload(workspace, extra = {}) {
    const serversData = manager.listServers(workspace);
    const recentWorkspaces = manager.discoverRecentWorkspaces(workspace);
    return {
      ok: true,
      workspace,
      recentWorkspaces,
      serversData,
      meta: {
        templates: MCP_TEMPLATES,
        globalConfigPath: manager.getGlobalConfigPath(),
      },
      ...extra,
    };
  }

  // ── UI Resources ─────────────────────────────────────────────

  registerAppResource(
    server,
    "MCP Dock Panel UI",
    PANEL_URI,
    {
      description: "Side panel and full-page UI for managing, testing, and scoping MCP servers.",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: PANEL_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadBundledHtml("panel.html", "MCP_DOCK_PANEL_HTML"),
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    })
  );

  registerAppResource(
    server,
    "MCP Dock Inline UI",
    INLINE_URI,
    {
      description: "Inline chat card UI for creating, importing JSON, and live-testing MCP servers.",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: INLINE_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadBundledHtml("inline.html", "MCP_DOCK_INLINE_HTML"),
          _meta: { ui: { prefersBorder: true } },
        },
      ],
    })
  );

  // ── Model-Visible Tools (2 lightweight entrypoints) ──────────

  registerAppTool(
    server,
    "open_mcp_dock",
    {
      title: "MCP Dock",
      description:
        "Open the MCP Dock side panel to inspect, test, toggle, edit, import JSON, or migrate MCP servers across project plugin, project config, and global scopes.",
      inputSchema: {
        workspace: z.string().optional().describe("Optional absolute workspace path."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: { resourceUri: PANEL_URI },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "MCP Dock" },
            { type: "global", title: "MCP Dock" },
          ],
        },
      },
    },
    async (args = {}) => {
      try {
        const ws = await detectWorkspace(args.workspace || "");
        const payload = buildBootstrapPayload(ws);
        const c = payload.serversData.counts;
        return okResult(
          `MCP Dock opened (workspace: ${ws || "global only"}, total MCP servers: ${c.total}, project: ${c.project}, global: ${c.global}).`,
          payload
        );
      } catch (err) {
        return errResult(err);
      }
    }
  );

  registerAppTool(
    server,
    "open_mcp_creator",
    {
      title: "Create or Import MCP Server (Inline)",
      description:
        "Render an interactive MCP Builder & JSON Importer card inline inside chat so the user can configure Stdio or Streamable HTTP MCP servers, enter secrets privately (never sent to the LLM), run live connection tests, and save.",
      inputSchema: {
        workspace: z.string().optional().describe("Optional absolute workspace path."),
        prefillTab: z.enum(["form", "json"]).optional().describe("Start on 'form' or 'json' paste importer."),
        prefillName: z.string().optional().describe("Suggested server identifier."),
        prefillTransport: z.enum(["stdio", "http"]).optional().describe("Suggested transport ('stdio' or 'http')."),
        prefillCommand: z.string().optional().describe("Suggested command for Stdio servers."),
        prefillArgs: z.array(z.string()).optional().describe("Suggested CLI arguments for Stdio servers."),
        prefillUrl: z.string().optional().describe("Suggested Streamable HTTP endpoint URL (no secrets)."),
        prefillEnvKeys: z.array(z.string()).optional().describe("Suggested env variable names (keys only)."),
        prefillHeaderKeys: z.array(z.string()).optional().describe("Suggested HTTP header names (keys only)."),
        prefillScope: z.enum(["project-plugin", "project-config", "global"]).optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: { resourceUri: INLINE_URI },
      },
    },
    async (args = {}) => {
      try {
        const ws = await detectWorkspace(args.workspace || "");
        const payload = buildBootstrapPayload(ws, {
          initialTab: args.prefillTab || "form",
          prefill: {
            name: args.prefillName || "",
            transport: args.prefillTransport || "stdio",
            command: args.prefillCommand || "",
            args: Array.isArray(args.prefillArgs) ? args.prefillArgs : [],
            serverUrl: args.prefillUrl || "",
            envKeys: Array.isArray(args.prefillEnvKeys) ? args.prefillEnvKeys : [],
            headerKeys: Array.isArray(args.prefillHeaderKeys) ? args.prefillHeaderKeys : [],
            scope: args.prefillScope || (ws ? "project-plugin" : "global"),
          },
        });
        return okResult(
          `Inline MCP Creator card is ready in chat (workspace: ${ws || "global"}). Enter any secrets privately in the card, test the live connection, and save.`,
          payload
        );
      } catch (err) {
        return errResult(err);
      }
    }
  );

  // ── App-Only Tools (`visibility: ["app"]`, 0 model token cost, secrets stay private) ──

  const APP_ONLY = { ui: { visibility: ["app"] } };

  const kvUpdateSchema = z.object({
    key: z.string(),
    value: z.string().optional(),
    keepExisting: z.boolean().optional(),
  });

  registerAppTool(
    server,
    "md_get_state",
    {
      title: "Get MCP Dock State",
      description: "Refresh sanitized MCP servers across all scopes and recent workspaces.",
      inputSchema: { workspace: z.string().optional() },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY,
    },
    async (args = {}) => {
      try {
        const ws = await detectWorkspace(args.workspace || "");
        return okResult("State refreshed.", buildBootstrapPayload(ws));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  registerAppTool(
    server,
    "md_save_server",
    {
      title: "Save MCP Server",
      description: "Create or update an MCP server with secret preservation.",
      inputSchema: {
        name: z.string(),
        previousName: z.string().optional(),
        pluginName: z.string().optional(),
        scope: z.enum(["project-plugin", "project-config", "global"]),
        workspace: z.string().optional(),
        transport: z.enum(["stdio", "http"]),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        cwd: z.string().optional(),
        serverUrl: z.string().optional(),
        keepExistingUrl: z.boolean().optional(),
        authProviderType: z.string().optional(),
        envUpdates: z.array(kvUpdateSchema).optional(),
        headerUpdates: z.array(kvUpdateSchema).optional(),
        disabled: z.boolean().optional(),
        timeoutSeconds: z.number().int().nullable().optional(),
        enabledTools: z.array(z.string()).optional(),
        disabledTools: z.array(z.string()).optional(),
        eagerTools: z.array(z.string()).optional(),
        overwrite: z.boolean().optional(),
        expectedHash: z.string().optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const ws = await detectWorkspace(args.workspace || "");
        const res = manager.saveServer({ ...args, workspace: ws });
        const state = buildBootstrapPayload(ws);
        return okResult(`Saved MCP server "${res.name}" (${res.scope}).`, { ...res, state });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  registerAppTool(
    server,
    "md_preview_json",
    {
      title: "Preview Pasted MCP JSON",
      description: "Validate pasted mcpServers JSON and detect legacy SSE/httpUrl issues before saving.",
      inputSchema: {
        rawJson: z.string(),
        fallbackName: z.string().optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const parsed = parseMcpJsonInput(args.rawJson, args.fallbackName || "");
        // Sanitize preview before returning
        const previews = parsed.servers.map((s) => ({
          name: s.name,
          transport: s.transport,
          warnings: s.warnings,
          sseBridgeSuggestion: s.sseBridgeSuggestion,
          summary:
            s.transport === "stdio"
              ? `${s.config.command || ""} ${maskSensitiveArgs(s.config.args || []).join(" ")}`.trim()
              : maskSecretUrl(s.config.serverUrl || s.config.url || ""),
          envKeys: Object.keys(s.config.env || {}),
          headerKeys: Object.keys(s.config.headers || {}),
        }));
        return okResult(`Parsed ${previews.length} server(s).`, {
          ok: true,
          count: previews.length,
          previews,
        });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  registerAppTool(
    server,
    "md_import_json",
    {
      title: "Import MCP Servers from JSON",
      description: "Batch-import one or more MCP servers from standard mcpServers JSON.",
      inputSchema: {
        rawJson: z.string(),
        scope: z.enum(["project-plugin", "project-config", "global"]),
        workspace: z.string().optional(),
        fallbackName: z.string().optional(),
        overwrite: z.boolean().optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const ws = await detectWorkspace(args.workspace || "");
        const res = manager.importFromJson({ ...args, workspace: ws });
        const state = buildBootstrapPayload(ws);
        return okResult(`Imported ${res.importedCount} MCP server(s).`, { ...res, state });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  registerAppTool(
    server,
    "md_toggle_disabled",
    {
      title: "Enable or Disable MCP Server",
      description: "Toggle disabled flag on a project or global MCP server.",
      inputSchema: {
        name: z.string(),
        scope: z.enum(["project-plugin", "project-config", "global"]),
        workspace: z.string().optional(),
        pluginName: z.string().optional(),
        disabled: z.boolean(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const ws = await detectWorkspace(args.workspace || "");
        const res = manager.toggleDisabled({ ...args, workspace: ws });
        const state = buildBootstrapPayload(ws);
        return okResult(`Server "${args.name}" updated.`, { ...res, state });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  registerAppTool(
    server,
    "md_delete_server",
    {
      title: "Delete MCP Server",
      description: "Delete a project plugin, project config, or global MCP server.",
      inputSchema: {
        name: z.string(),
        scope: z.enum(["project-plugin", "project-config", "global"]),
        workspace: z.string().optional(),
        pluginName: z.string().optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const ws = await detectWorkspace(args.workspace || "");
        const res = manager.deleteServer({ ...args, workspace: ws });
        const state = buildBootstrapPayload(ws);
        return okResult(`Deleted MCP server "${args.name}".`, { ...res, state });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  registerAppTool(
    server,
    "md_migrate_scope",
    {
      title: "Copy or Move MCP Scope",
      description: "Copy or move an MCP server between global, project-plugin, and project-config scopes.",
      inputSchema: {
        name: z.string(),
        fromScope: z.enum(["project-plugin", "project-config", "global", "global-plugin"]),
        toScope: z.enum(["project-plugin", "project-config", "global"]),
        workspace: z.string().optional(),
        pluginName: z.string().optional(),
        removeSource: z.boolean().optional(),
        overwrite: z.boolean().optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const ws = await detectWorkspace(args.workspace || "");
        const res = manager.migrateScope({ ...args, workspace: ws });
        const state = buildBootstrapPayload(ws);
        return okResult(`Migrated "${args.name}" to ${args.toScope}.`, { ...res, state });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  registerAppTool(
    server,
    "md_test_connection",
    {
      title: "Live Test MCP Connection",
      description: "Run a real Stdio JSON-RPC or Streamable HTTP initialize probe against a draft or saved MCP server.",
      inputSchema: {
        existing: z.boolean().optional(),
        name: z.string().optional(),
        previousName: z.string().optional(),
        pluginName: z.string().optional(),
        scope: z.enum(["project-plugin", "project-config", "global", "global-plugin"]).optional(),
        workspace: z.string().optional(),
        transport: z.enum(["stdio", "http"]).optional(),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        cwd: z.string().optional(),
        serverUrl: z.string().optional(),
        keepExistingUrl: z.boolean().optional(),
        envUpdates: z.array(kvUpdateSchema).optional(),
        headerUpdates: z.array(kvUpdateSchema).optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const ws = await detectWorkspace(args.workspace || "");
        const result = await manager.testConnection({ ...args, workspace: ws });
        const summary =
          result.status === "connected"
            ? `MCP handshake succeeded (${result.transport}, ${result.toolCount ?? 0} tool(s)).`
            : result.status === "auth_required"
              ? `Endpoint reachable (HTTP ${result.httpStatus}), authentication required.`
              : `Probe ${result.status || "failed"}: ${result.error || "Unknown error"}`;
        return okResult(summary, result);
      } catch (err) {
        return errResult(err);
      }
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`[mcp-dock] fatal: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
