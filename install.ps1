$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$TargetDir = Join-Path $env:USERPROFILE ".gemini\config\plugins\mcp-dock"

Write-Host "Installing MCP Dock -> $TargetDir"

if (-not (Test-Path (Join-Path $ScriptDir "dist\server.mjs"))) {
  Push-Location $ScriptDir
  npm run build
  Pop-Location
}

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
foreach ($sub in @("dist", "scripts", "skills", "assets")) {
  $p = Join-Path $TargetDir $sub
  if (Test-Path $p) { Remove-Item -Recurse -Force $p }
}

Copy-Item (Join-Path $ScriptDir "plugin.json") (Join-Path $TargetDir "plugin.json") -Force
Copy-Item (Join-Path $ScriptDir "mcp_config.json") (Join-Path $TargetDir "mcp_config.json") -Force
Copy-Item (Join-Path $ScriptDir "hooks.json") (Join-Path $TargetDir "hooks.json") -Force
Copy-Item (Join-Path $ScriptDir "README.md") (Join-Path $TargetDir "README.md") -Force
Copy-Item (Join-Path $ScriptDir "LICENSE") (Join-Path $TargetDir "LICENSE") -Force
Copy-Item (Join-Path $ScriptDir "assets") (Join-Path $TargetDir "assets") -Recurse -Force
Copy-Item (Join-Path $ScriptDir "skills") (Join-Path $TargetDir "skills") -Recurse -Force

New-Item -ItemType Directory -Force -Path (Join-Path $TargetDir "dist") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $TargetDir "scripts") | Out-Null
Copy-Item (Join-Path $ScriptDir "dist\server.mjs") (Join-Path $TargetDir "dist\server.mjs") -Force
Copy-Item (Join-Path $ScriptDir "dist\panel.html") (Join-Path $TargetDir "dist\panel.html") -Force
Copy-Item (Join-Path $ScriptDir "dist\inline.html") (Join-Path $TargetDir "dist\inline.html") -Force
Copy-Item (Join-Path $ScriptDir "scripts\track-workspace.mjs") (Join-Path $TargetDir "scripts\track-workspace.mjs") -Force

Write-Host "Done! MCP Dock installed to $TargetDir."
