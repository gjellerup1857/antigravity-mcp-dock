#!/usr/bin/env node
/**
 * SessionStart & PreInvocation Hook for MCP Dock.
 * Records active workspace to PLUGIN_DATA so MCP Dock auto-targets the right project.
 * Always exits 0 and outputs `{}`.
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";

async function main() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;

  let payload = {};
  try {
    payload = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    process.stdout.write("{}\n");
    return;
  }

  const ws =
    (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) ||
    payload.cwd ||
    "";

  if (ws && fs.existsSync(ws)) {
    const dataDir =
      process.env.PLUGIN_DATA ||
      path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "mcp-dock");
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const outPath = path.join(dataDir, "active-session.json");
      const tmpPath = `${outPath}.tmp-${process.pid}`;
      fs.writeFileSync(
        tmpPath,
        JSON.stringify(
          {
            workspace: path.resolve(ws),
            conversationId: String(payload.conversationId || ""),
            hookEvent: String(payload.hookEventName || "PreInvocation"),
            updatedAt: new Date().toISOString(),
          },
          null,
          2
        ) + "\n",
        "utf8"
      );
      fs.renameSync(tmpPath, outPath);
    } catch {}
  }

  process.stdout.write("{}\n");
}

main().catch(() => {
  process.stdout.write("{}\n");
});
