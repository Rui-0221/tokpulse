$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$vbsPath = Join-Path $PSScriptRoot 'launch-tokpulse.vbs'
$icoPath = Join-Path $PSScriptRoot 'tokpulse.ico'
$genScript = Join-Path $PSScriptRoot 'generate-icon.mjs'

if (-not (Test-Path -LiteralPath $icoPath)) {
  Write-Output 'Generating TokPulse application icon...'
  node $genScript
}

$desktop = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desktop 'TokPulse.lnk'

$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut($lnkPath)
$sc.TargetPath = "$env:SystemRoot\System32\wscript.exe"
$sc.Arguments = "`"$vbsPath`""
$sc.WorkingDirectory = $projectRoot
$sc.IconLocation = "$icoPath,0"
$sc.Description = 'TokPulse - Zero-Risk Local Multi-Agent Token & Cache Analytics'
$sc.Save()

Write-Output "Desktop shortcut created: $lnkPath"
