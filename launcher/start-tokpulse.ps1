param(
  [ValidateRange(1,65535)][int]$Port = 4790,
  [switch]$ProbeOnly
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$baseUrl = "http://127.0.0.1:$Port"
$cliPath = Join-Path $projectRoot 'dist\server\cli.js'
$startupTimeoutSec = 90

function Test-TokPulseReady {
  param([int]$TimeoutSec = 2)
  try {
    $status = Invoke-RestMethod -Uri "$baseUrl/api/health" -UseBasicParsing -MaximumRedirection 0 -TimeoutSec $TimeoutSec
    return ($status.ok -eq $true -and $status.localOnly -eq $true -and $status.app -eq 'TokPulse')
  } catch {
    return $false
  }
}

if ($ProbeOnly) {
  if (Test-TokPulseReady) { exit 0 }
  exit 1
}

try {
  # A running instance can accept the connection but delay its reply while scanning local logs.
  if (-not (Test-TokPulseReady -TimeoutSec $startupTimeoutSec)) {
    foreach ($asset in @($cliPath, (Join-Path $projectRoot 'dist\web\index.html'))) {
      if (-not (Test-Path -LiteralPath $asset -PathType Leaf)) {
        throw "Missing build. Run 'pnpm run build' in $projectRoot"
      }
    }
    # With -CommandType, Windows PowerShell can return every Node installation on PATH.
    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue |
      Select-Object -First 1
    if (-not $node) { throw 'Node.js was not found. Install Node.js 24 or check PATH.' }
    $process = Start-Process -FilePath $node.Source -WindowStyle Hidden -WorkingDirectory $projectRoot -PassThru `
      -ArgumentList @('--no-warnings=ExperimentalWarning', ('"' + $cliPath + '"'), 'web', '--port', $Port, '--host', '127.0.0.1')
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (-not (Test-TokPulseReady)) {
      if ($process.HasExited) {
        throw "TokPulse exited before startup. Check Node.js and whether port $Port is already in use."
      }
      if ($timer.Elapsed.TotalSeconds -gt $startupTimeoutSec) { throw "Timed out waiting for TokPulse on port $Port." }
      Start-Sleep -Milliseconds 250
    }
  }
  Start-Process -FilePath $baseUrl
} catch {
  Add-Type -AssemblyName PresentationFramework
  [System.Windows.MessageBox]::Show($_.Exception.Message, 'TokPulse', 'OK', 'Warning') | Out-Null
  exit 1
}
