# MCP Dock

[![M8ven Score](https://m8ven.ai/badge/mcp/gjellerup1857-mcp-dock-6skhev?v=fe0d115d17c5730603bc50375d879e05)](https://m8ven.ai/mcp/gjellerup1857-mcp-dock-6skhev?s=readme)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/Node.js-%3E%3D18-339933.svg)](https://nodejs.org/)
[![Platform: macOS | Windows | Linux](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-6e56cf.svg)](#安裝方式-installation)

> **Go from a raw MCP JSON snippet to a live-verified, project-isolated Antigravity MCP server in under 30 seconds — with API keys guaranteed never to enter LLM chat history.**
>
> **30 秒內把任何 MCP JSON 片段轉成通過真實連線驗證、單專案隔離的 Antigravity MCP 伺服器**——私密 API Key 全程隔離於 UI 層（0 模型外洩風險），落盤前實測連線並自動攔截不相容的 `httpUrl` 與舊版 `/sse`。

---

## 解決什麼問題與產品價值 What Problem It Solves & Value Delivered

- **解決什麼問題（Problem Solved）**：解決讓 AI 幫忙編輯 MCP 設定時 API Key 裸奔進對話上下文、手動編寫 `mcp_config.json` 誤踩過時 `httpUrl` 與 `/sse` 陷阱、無法落盤前驗證指令或端點是否連通，以及將單專案 MCP 塞進全域拖累無關專案工具預算的痛點。
- **產生什麼價值（Value Delivered）**：私密憑證全程走 `visibility: ["app"]` 零進 LLM 對話並嚴格遮罩；提供具環境變數白名單隔離（DT-01）的 Stdio 探測與封鎖 Metadata SSRF 的 HTTP 四態即時探測；30 秒內完成舊協議一鍵轉換與單專案外掛／專案設定／全域三範圍無損治理（防併發與壞檔覆蓋，12/12 測試通過）。

---

## Before vs. After MCP Dock

| Workflow | Before (Manual JSON Editing) | After (With MCP Dock) |
| :--- | :--- | :--- |
| **Adding Custom MCP Servers** | Hand-editing `~/.gemini/config/mcp_config.json`; guessing whether legacy `httpUrl` or `/sse` is supported until Antigravity fails to load. | Type `/new-mcp` in chat to fill a guided form or paste any `mcpServers` JSON; auto-detects unsupported `httpUrl`/`/sse` with 1-click `mcp-remote` conversion. |
| **Verifying Connectivity** | Restarting sessions blindly to find out if a command path, auth header, or endpoint actually works. | Built-in **Live Connection Probe** runs real Stdio `initialize` → `tools/list` (5.5s bounded timeout) or Streamable HTTP checks before saving. |
| **Protecting API Keys** | Asking the AI to edit configs exposes secrets directly inside conversation transcripts and model context. | Credentials travel exclusively via `visibility: ["app"]` RPCs directly to disk and are automatically masked in all UI views — **never entering LLM context**. |
| **Scoping to One Project** | Dumping project-specific MCP servers into global config, bloating tool lists in every unrelated chat. | One-click packaging into validated per-project plugins (`.agents/plugins/md-mcp-<name>/`), project config, or global config. |

![MCP Dock Workflow — Inline Builder, Live Connection Probe, Strict Secret Masking & 3 Scopes](./assets/screenshots/01-hero-workflow.png)

---

## 介面預覽 Screenshots

| 對話內聯建立表單（`/new-mcp` · 範本 ＋ 即時連線探測） | 智慧 JSON 匯入器（自動偵測舊版 `httpUrl` 與 `/sse`） |
| :---: | :---: |
| ![Inline MCP Builder](./assets/screenshots/02-inline-creator.png) | ![Smart JSON Importer](./assets/screenshots/03-inline-json-import.png) |

### 側邊欄 MCP 管理面板（`/mcp-dock` — 三範圍分層 · 快取工具數 · 即時探測結果）

![MCP Dock Side Panel](./assets/screenshots/04-side-panel.png)

---

## 核心功能 Highlights

- **對話視窗內聯建立與 JSON 智慧匯入（`/new-mcp`）**：
  - 透過 Inline MCP App 直接於對話流渲染互動卡片，支援 **Stdio 本地指令**（`command` / `args` / `cwd` / `env`）與 **Streamable HTTP 遠端服務**（`serverUrl` / `headers` / `google_credentials` ADC / OAuth）以及 5 款精選範本。
  - **貼上 JSON 智慧解析**：支援標準 `{"mcpServers": {...}}`、多筆映射或單一伺服器物件，主動偵測 Antigravity 不支援的舊版 `httpUrl` 與 HTTP+SSE `/sse`，提供一鍵轉換為官方建議的 `npx -y mcp-remote <url>` Stdio 橋接！
- **私密憑證零外洩設計（Secrets Never Enter Model Context）**：
  - 全外掛僅暴露 2 支輕量 model-visible 工具（`open_mcp_creator`、`open_mcp_dock`），所有 CRUD、匯入、切換與連線探測皆為 `visibility: ["app"]`。
  - 使用者輸入的 API Key / Headers 直接落地本機，絕不經過 LLM 對話歷史；所有回傳欄位嚴格遮罩 `env`、`headers`、URL query/userinfo、敏感旗標與高熵位置參數 token，編輯時自動無損保留未改動的真實密鑰值！
- **真實即時連線探測（`⚡ Test Connection`）**：
  - **Stdio**：於 5.5 秒嚴格超時隔離子進程內實跑 MCP JSON-RPC `initialize` → `tools/list`（保證清理進程），直接列出耗時、Server 名稱版本與抓到的真實工具清單。
  - **Streamable HTTP**：發送標準 `POST` `initialize` 探測端點，明確區分 `200` 成功、`401/403`（需至 Customizations OAuth 登入或補 Header）與網路錯誤。
- **三大作用範圍彈性切換（`/mcp-dock`）**：
  - **專案外掛（推薦 · `.agents/plugins/md-mcp-<name>/`）**：自動封裝為通過 `agy plugin validate` 的單專案獨立外掛，跨 App / CLI / IDE 全相容且絕不汙染其他專案。
  - **專案設定（`.agents/mcp_config.json`）** 與 **全域常駐（`~/.gemini/config/mcp_config.json`）**：原子合併寫入保留 `$schema` 與既有設定，支援原地 `disabled` 開關、快取工具數統計、Eager 核心工具預載與跨範圍遷移。

---

## 相容性與系統需求 Compatibility & Requirements

| Host / Platform | Support | Available Capabilities |
| :--- | :---: | :--- |
| **Antigravity Desktop App (2.0+)** | ✅ Full | Inline MCP Builder & JSON Importer (`/new-mcp`), Side Panel (`aux_pane`), Left Sidebar (`global`), live probing & zero-leak secret isolation |
| **Antigravity IDE** | ✅ Full | Inline Chat Cards (`/new-mcp`), Side Panel (`/mcp-dock`), live connection probing & project plugin packaging |
| **Antigravity CLI (`agy`)** | ✅ Supported | Generated per-project plugins (`.agents/plugins/md-mcp-*`) & `mcp_config.json` configs pass `agy plugin validate` and run natively across CLI sessions (interactive builder UI requires Desktop/IDE) |
| **Operating Systems** | ✅ Cross-Platform | **macOS**, **Windows**, and **Linux** (requires **Node.js ≥ 18.0.0**, zero external runtime dependencies) |

---

## 安裝方式 Installation

### 方式一：透過 Antigravity CLI 直接從 GitHub 安裝（推薦）

```bash
agy plugin install https://github.com/gjellerup1857/antigravity-mcp-dock
```

### 方式二：下載本倉庫執行跨平台一鍵安裝腳本（免 npm）

**macOS / Linux：**
```bash
chmod +x ./install.sh
./install.sh
```

**Windows (PowerShell)：**
```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\install.ps1
```

### 方式三：從原始碼自行建置與測試（開發者）

```bash
git clone https://github.com/gjellerup1857/antigravity-mcp-dock.git
cd antigravity-mcp-dock
npm install
npm run build
npm test
agy plugin validate .
```

安裝完成後，在對話視窗輸入 **`/new-mcp`** 或 **`/mcp-dock`**，或從左側欄 **Plugins → MCP Dock** 開啟完整面板。

---

## Antigravity 外掛生態系 Antigravity Plugin Ecosystem

| Plugin | Focus | Install Command |
| :--- | :--- | :--- |
| **[Ora](https://github.com/gjellerup1857/antigravity-ora)** | Dual k-hop code/feature graphs, CaptureOnce secret firewall, bilingual BM25 traces & evidence-gated DAG autopilot | `agy plugin install https://github.com/gjellerup1857/antigravity-ora` |
| **[Context Dock](https://github.com/gjellerup1857/antigravity-context-dock)** | 5-dimension context health monitor, color-coded Turn Minimap, 0-token chat health bars & 1-click Smart Handoff | `agy plugin install https://github.com/gjellerup1857/antigravity-context-dock` |
| **[Skill Dock](https://github.com/gjellerup1857/antigravity-skill-dock)** | Per-project Skills, Rules, Agents & MCP library manager + Skill Mixer dedup & 2-way diff sync | `agy plugin install https://github.com/gjellerup1857/antigravity-skill-dock` |
| **[Agent Dock](https://github.com/gjellerup1857/antigravity-agent-dock)** | Inline `/new-agent` builder, live Subagent Radar (`/save-agent`), and `@rules:agent-` mention bridge | `agy plugin install https://github.com/gjellerup1857/antigravity-agent-dock` |
| **[MCP Dock](https://github.com/gjellerup1857/antigravity-mcp-dock)** | Inline `/new-mcp` builder & JSON importer, live SSRF-safe Stdio/HTTP probe, and 3-scope MCP manager | `agy plugin install https://github.com/gjellerup1857/antigravity-mcp-dock` |

---

## 作者與授權 Author & License

- **Author**: [gjellerup1857](https://github.com/gjellerup1857)
- **Email**: [gjellerup1857@gmail.com](mailto:gjellerup1857@gmail.com)
- **LinkedIn**: [linkedin.com/in/gjellerup1857](https://www.linkedin.com/in/gjellerup1857)
- **License**: Released under the [MIT License](./LICENSE).
