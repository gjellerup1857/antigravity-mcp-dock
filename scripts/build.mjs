#!/usr/bin/env node
/**
 * Cross-platform zero-dependency bundler for MCP Dock.
 * Produces:
 *  - dist/panel.html              (self-contained side panel & sidebar MCP App UI)
 *  - dist/inline.html             (self-contained inline chat creator & JSON importer UI)
 *  - dist/server.mjs              (zero-dependency bundled Node ESM MCP Server)
 *  - scripts/track-workspace.mjs  (zero-dependency SessionStart / PreInvocation hook)
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const ESM_CJS_SHIM =
  'import { createRequire as __mdCreateRequire } from "node:module";\n' +
  'const require = __mdCreateRequire(import.meta.url);\n';

fs.mkdirSync(path.join(root, "dist"), { recursive: true });
fs.mkdirSync(path.join(root, "scripts"), { recursive: true });

const cssText = fs.readFileSync(path.join(root, "ui", "src", "styles.css"), "utf8");

async function bundleHtml(entryJs, templateHtml, outFile) {
  const res = await esbuild.build({
    entryPoints: [path.join(root, "ui", "src", entryJs)],
    bundle: true,
    format: "esm",
    minify: true,
    target: ["es2022"],
    write: false,
  });
  const tpl = fs.readFileSync(path.join(root, "ui", templateHtml), "utf8");
  const safeJs = res.outputFiles[0].text.replace(/<\/script>/gi, "<\\/script>");
  const html = tpl
    .replace("/*__INLINE_CSS__*/", () => cssText)
    .replace("/*__INLINE_JS__*/", () => safeJs);
  const outPath = path.join(root, "dist", outFile);
  fs.writeFileSync(outPath, html, "utf8");
  return outPath;
}

const outPanel = await bundleHtml("panel.js", "index.html", "panel.html");
const outInline = await bundleHtml("inline.js", "inline.html", "inline.html");

const outServer = path.join(root, "dist", "server.mjs");
await esbuild.build({
  entryPoints: [path.join(root, "server", "index.mjs")],
  outfile: outServer,
  bundle: true,
  platform: "node",
  format: "esm",
  target: ["node18"],
  minify: true,
  banner: { js: ESM_CJS_SHIM },
});
try { fs.chmodSync(outServer, 0o755); } catch {}

const outTrackHook = path.join(root, "scripts", "track-workspace.mjs");
await esbuild.build({
  entryPoints: [path.join(root, "server", "track-workspace.mjs")],
  outfile: outTrackHook,
  bundle: true,
  platform: "node",
  format: "esm",
  target: ["node18"],
  minify: true,
});
try { fs.chmodSync(outTrackHook, 0o755); } catch {}

const fmtKb = (p) => `${(fs.statSync(p).size / 1024).toFixed(1)} KB`;
console.log(`Built dist/panel.html             (${fmtKb(outPanel)})`);
console.log(`Built dist/inline.html            (${fmtKb(outInline)})`);
console.log(`Built dist/server.mjs             (${fmtKb(outServer)})`);
console.log(`Built scripts/track-workspace.mjs (${fmtKb(outTrackHook)})`);
