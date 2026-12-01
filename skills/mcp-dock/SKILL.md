---
name: mcp-dock
description: >-
  Open the full MCP Dock side panel to inspect, live-test, toggle, edit, scope
  (project plugin / project config / global), or delete MCP servers across the
  current workspace and global configuration. Use when the user wants to open
  MCP Dock or manage existing MCP servers. Not for quick single-server creation
  inline in chat (use new-mcp).
---

# Open MCP Dock Panel (`/mcp-dock`)

When this skill is invoked:

1. Call `open_mcp_dock` on `mcp-dock_mcp-dock-server` (pass `workspace` if known,
   or `{}` to auto-detect).
2. Antigravity will open the full **MCP Dock** panel in the side pane showing
   project plugin MCPs, `.agents/mcp_config.json` MCPs, global MCPs, and
   read-only plugin MCPs with cached tool counts, secret-masked metadata, live
   connection testing, and scope migration.
3. Reply briefly confirming the panel is open.
