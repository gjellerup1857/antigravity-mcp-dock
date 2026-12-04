# Security Policy

## Supported Versions

Security updates are provided for the latest minor release line of **Antigravity MCP Dock** (`antigravity-mcp-dock`).

| Version | Supported          |
| ------- | ------------------ |
| 1.0.x   | :white_check_mark: |
| < 1.0.0 | :x:                |

## Security Architecture & Guarantees

- **Secret-Safe Isolation (`visibility: ["app"]`)**: Only 2 read-only UI launcher tools (`open_mcp_dock`, `open_mcp_creator`) are exposed to the LLM. All configuration CRUD, JSON import, secret entry, and live connection probes run exclusively via app-only tools so API keys and headers never enter model context.
- **Strict Secret Masking**: Saved environment variables, HTTP headers, CLI tokens, and URL credentials are redacted before returning state payloads to UI views, and secret preservation allows editing server configs without re-exposing existing secrets.
- **User-Initiated Network Scope Only**: MCP Dock performs no background network requests or telemetry. Outbound network connections or local child-process launches occur exclusively when the user explicitly triggers `md_test_connection` (`openWorldHint: true`) against a user-configured MCP target.
- **Explicit MCP Tool Annotations**: Every registered tool declares all four standard MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) so MCP hosts can apply accurate safety warnings.
- **Zero Runtime Dependencies**: Shipped server and hook artifacts are pre-bundled with esbuild; production installs require no third-party runtime `node_modules`.

## Reporting a Vulnerability

If you discover a security vulnerability in **antigravity-mcp-dock**, please **do not** disclose it in a public GitHub issue.

1. Use GitHub's **Private Vulnerability Reporting** under the repository's **Security → Advisories** tab:
   `https://github.com/gjellerup1857/antigravity-mcp-dock/security/advisories/new`
2. Include a clear description of the issue, affected version, reproduction steps, and potential impact.

### Response Timeline

- **Acknowledgment**: Within 48 hours of submission.
- **Initial Assessment**: Within 7 days, including severity triage and remediation plan.
- **Fix & Disclosure**: Security fixes are released as a patch update as soon as verified, with coordinated disclosure credit if desired.
