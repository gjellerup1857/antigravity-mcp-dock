#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/mcp-dock"

echo "Installing MCP Dock -> ${TARGET_DIR}"

if [[ ! -f "${SCRIPT_DIR}/dist/server.mjs" || ! -f "${SCRIPT_DIR}/dist/panel.html" || ! -f "${SCRIPT_DIR}/dist/inline.html" ]]; then
  echo "Building bundles..."
  (cd "${SCRIPT_DIR}" && npm run build)
fi

mkdir -p "${TARGET_DIR}"
rm -rf "${TARGET_DIR}/dist" "${TARGET_DIR}/scripts" "${TARGET_DIR}/skills" "${TARGET_DIR}/assets"

cp "${SCRIPT_DIR}/plugin.json" "${TARGET_DIR}/plugin.json"
cp "${SCRIPT_DIR}/mcp_config.json" "${TARGET_DIR}/mcp_config.json"
cp "${SCRIPT_DIR}/hooks.json" "${TARGET_DIR}/hooks.json"
cp "${SCRIPT_DIR}/README.md" "${TARGET_DIR}/README.md"
cp "${SCRIPT_DIR}/LICENSE" "${TARGET_DIR}/LICENSE"
cp -R "${SCRIPT_DIR}/assets" "${TARGET_DIR}/assets"
cp -R "${SCRIPT_DIR}/skills" "${TARGET_DIR}/skills"

mkdir -p "${TARGET_DIR}/dist" "${TARGET_DIR}/scripts"
cp "${SCRIPT_DIR}/dist/server.mjs" "${TARGET_DIR}/dist/server.mjs"
cp "${SCRIPT_DIR}/dist/panel.html" "${TARGET_DIR}/dist/panel.html"
cp "${SCRIPT_DIR}/dist/inline.html" "${TARGET_DIR}/dist/inline.html"
cp "${SCRIPT_DIR}/scripts/track-workspace.mjs" "${TARGET_DIR}/scripts/track-workspace.mjs"

chmod +x "${TARGET_DIR}/dist/server.mjs" "${TARGET_DIR}/scripts/track-workspace.mjs"

echo "Done! MCP Dock installed to ${TARGET_DIR}."
echo "Tip: Type /new-mcp or /mcp-dock in Antigravity."
