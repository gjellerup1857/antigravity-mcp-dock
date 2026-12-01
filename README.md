# MCP Dock

Cross-platform **Antigravity MCP App Plugin** for creating, pasting JSON to import, live-testing, and scoping custom MCP servers directly inside chat or the side panel.

## Highlights

1. **Create & Import MCP Servers Inline in Chat (`/new-mcp`)**
   - Renders an interactive **MCP Builder & Smart JSON Importer** card directly inside the conversation stream.
   - Supports **Stdio** (`command` + `args` + `env` + `cwd`) and **Streamable HTTP** (`serverUrl` + `headers` + `google_credentials` ADC / OAuth).
   - **Private Secrets by Design**: Environment variables and HTTP headers typed into the card go straight through `visibility: ["app"]` tools to local disk — secrets never enter model context and are always masked on read.
   - **Legacy SSE & `httpUrl` Guard**: Automatically detects unsupported `httpUrl` and legacy `/sse` endpoints with a one-click conversion to `npx -y mcp-remote <url>`.

2. **Real Live Connection Probing (`⚡ Test Connection`)**
   - **Stdio**: Spawns the server in a bounded 5.5s probe, executes real MCP JSON-RPC `initialize` + `tools/list`, and shows live latency, server version, and discovered tool names.
   - **Streamable HTTP**: Sends a standard Streamable HTTP `POST` `initialize` request and clearly distinguishes reachable `200`, `401/403` (OAuth/token needed), and network errors.

3. **Three Flexible Scopes & Side Panel Manager (`/mcp-dock`)**
   - **Project Plugin (`.agents/plugins/md-mcp-<name>/`)**: Self-contained valid Antigravity plugin scoped strictly to one repository across App, CLI, and IDE.
   - **Project Config (`.agents/mcp_config.json`)**: Native workspace MCP configuration.
   - **Global (`~/.gemini/config/mcp_config.json`)**: Atomic merge preserving `$schema` and sibling entries, with lossless secret preservation on edit, inline `disabled` toggle, eager tool hints, and scope migration.

## Install

```bash
# Option 1: Official Antigravity CLI
agy plugin install ./mcp-dock

# Option 2: Cross-platform installer script (macOS / Linux)
./install.sh
```

```powershell
# Windows PowerShell
.\install.ps1
```

## Development

```bash
npm install
npm run build
npm test
agy plugin validate .
```
