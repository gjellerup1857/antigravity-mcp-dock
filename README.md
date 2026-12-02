# MCP Dock

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/Node.js-%3E%3D18-339933.svg)](https://nodejs.org/)
[![Platform: macOS | Windows | Linux](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-6e56cf.svg)](#安裝方式-installation)

> **跨平台、零執行期依賴的 Antigravity 原生 MCP App 外掛** — 讓你在對話視窗內直接建立或貼上 JSON 匯入自訂 MCP Server（`/new-mcp`）、一鍵實測 Stdio／Streamable HTTP 真實連線與工具探索、自動偵測不支援的 `httpUrl` 與舊版 `/sse`，並透過嚴格密鑰脫敏在三大作用範圍之間彈性管理（`/mcp-dock`）。
>
> **A cross-platform, zero-runtime-dependency native MCP App plugin for Google Antigravity** to create, paste-import JSON, live-test (Stdio & Streamable HTTP), and scope custom MCP servers directly inside chat (`/new-mcp`) or the side panel (`/mcp-dock`) — with strict zero-leak secret masking.

---

## 為什麼需要 MCP Dock？Why MCP Dock?

Antigravity 原生 Customizations 僅提供預置商店清單，無法直接在對話視窗填表或貼上 `mcpServers` JSON 建立自訂 MCP，也無法在落盤前驗證指令／URL 是否連通。**MCP Dock** 一次解決「對話建表 ＋ JSON 智慧匯入 ＋ 真實連線探測 ＋ 密鑰零外洩 ＋ 單專案隔離封裝」五大痛點：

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

## 系統需求 Requirements

- **Google Antigravity**（支援 MCP Apps 與外掛系統之桌面版或 CLI）
- **Node.js ≥ 18.0.0**（macOS / Windows / Linux 皆支援）

---

## 安裝方式 Installation

### 方式一：透過 Antigravity CLI 直接從 GitHub 安裝（推薦）

```bash
agy plugin install https://github.com/gjellerup1857/mcp-dock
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
git clone https://github.com/gjellerup1857/mcp-dock.git
cd mcp-dock
npm install
npm run build
npm test
agy plugin validate .
```

安裝完成後，在對話視窗輸入 **`/new-mcp`** 或 **`/mcp-dock`**，或從左側欄 **Plugins → MCP Dock** 開啟完整面板。

---

## Dock 系列外掛生態 Dock Plugin Family

| Plugin | Focus | Install Command |
| :--- | :--- | :--- |
| **[Skill Dock](https://github.com/gjellerup1857/skill-dock)** | Per-project Skills, Rules, Agents & MCP library manager + Skill Mixer | `agy plugin install https://github.com/gjellerup1857/skill-dock` |
| **[Agent Dock](https://github.com/gjellerup1857/agent-dock)** | Inline `/new-agent` builder, live Subagent Radar (`/save-agent`), and `@rules:agent-` mention bridge | `agy plugin install https://github.com/gjellerup1857/agent-dock` |
| **[MCP Dock](https://github.com/gjellerup1857/mcp-dock)** | Inline `/new-mcp` builder & JSON importer, live Stdio/HTTP connection probe, and 3-scope MCP manager | `agy plugin install https://github.com/gjellerup1857/mcp-dock` |

---

## 作者與授權 Author & License

- **Author**: [gjellerup1857](https://github.com/gjellerup1857)
- **Email**: [gjellerup1857@gmail.com](mailto:gjellerup1857@gmail.com)
- **LinkedIn**: [linkedin.com/in/gjellerup1857](https://www.linkedin.com/in/gjellerup1857)
- **License**: Released under the [MIT License](./LICENSE).
