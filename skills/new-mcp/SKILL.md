---
name: new-mcp
description: >-
  Open an interactive inline MCP Server creator & JSON importer card directly
  inside the Antigravity chat canvas to configure Stdio or Streamable HTTP MCP
  servers, test live connections, and save to project plugin, project config, or
  global scope without exposing secrets in chat history. Use when the user wants
  to add, create, import, or paste JSON for an MCP server in chat. Not for
  creating custom agents (use new-agent) or opening the full side-panel manager
  (use mcp-dock).
---

# Create or Import an MCP Server in Chat (`/new-mcp`)

When this skill is invoked:

1. If the user described a specific MCP server (or pasted non-secret command/URL
   details), draft non-secret prefill parameters for `open_mcp_creator`:
   - `prefillName` (lowercase `kebab-case`, e.g. `sqlite-explorer`)
   - `prefillTransport` (`"stdio"` or `"http"`)
   - `prefillCommand`, `prefillArgs` (for `stdio`) or `prefillUrl` (for Streamable HTTP)
   - `prefillEnvKeys` / `prefillHeaderKeys` (key names **only** — never ask the user to paste secret tokens into chat; let them enter secrets privately inside the inline card!)
   - `prefillScope` (`"project-plugin"`, `"project-config"`, or `"global"`; default `"project-plugin"` when in a workspace)
   - `prefillTab` (`"form"` or `"json"`)
2. Call `open_mcp_creator` on `mcp-dock_mcp-dock-server`.
3. Because `open_mcp_creator` is an **inline MCP App**, Antigravity will render
   the interactive MCP Builder / JSON Importer card directly inside this chat.
4. Keep your reply concise: remind the user they can paste standard `mcpServers`
   JSON or fill credentials directly in the card (secrets stay local and never
   enter model context), click **Test Connection** to verify live tools, and
   save. Note that newly added MCP servers take effect after refreshing MCP
   Servers in **Customizations** or starting a new conversation.
