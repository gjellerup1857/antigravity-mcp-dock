#!/usr/bin/env node
/**
 * SessionStart & PreInvocation Hook for MCP Dock.
 * Records active workspace to PLUGIN_DATA so MCP Dock auto-targets the right project.
 * Always exits 0 and outputs `{}`.
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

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
    let tmpPath = "";
    try {
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      if (process.platform !== "win32") {
        try {
          fs.chmodSync(dataDir, 0o700);
        } catch {}
      }
      const outPath = path.join(dataDir, "active-session.json");
      tmpPath = path.join(
        dataDir,
        `.active-session.json.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`
      );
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
        { encoding: "utf8", mode: 0o600 }
      );
      if (process.platform !== "win32") {
        try {
          fs.chmodSync(tmpPath, 0o600);
        } catch {}
      }
      fs.renameSync(tmpPath, outPath);
    } catch {
      try {
        if (tmpPath && fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
    }
  }

  process.stdout.write("{}\n");
}

main().catch(() => {
  process.stdout.write("{}\n");
});
