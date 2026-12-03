# ShellGPT Windows PowerShell Installer
$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$NodeVersionRaw = (& node -v 2>$null)
if (-not $NodeVersionRaw) {
  Write-Error "Node.js >= 22.0.0 is required. Install from https://nodejs.org/."
  exit 1
}

$TargetDir = if ($env:SHELLGPT_BIN_DIR) { $env:SHELLGPT_BIN_DIR } else { Join-Path $HOME ".local\bin" }
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

$WrapperPath = Join-Path $TargetDir "shellgpt.cmd"
$CliEntry = Join-Path $RootDir "bin\bootstrap.mjs"
"@echo off`r`nnode --no-warnings `"$CliEntry`" %*`r`n" | Set-Content -Path $WrapperPath -Encoding Ascii

Write-Host "ShellGPT wrapper installed at $WrapperPath"
Write-Host "Ensure $TargetDir is in your user PATH, then run: shellgpt doctor"
