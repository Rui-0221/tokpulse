param(
  [ValidateRange(1,65535)][int]$Port = 4790,
  [switch]$ProbeOnly
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$baseUrl = "http://127.0.0.1:$Port"
$cliPath = Join-Path $projectRoot 'dist\server\cli.js'

function Test-TokPulseReady {
  try {
    $status = Invoke-RestMethod -Uri "$baseUrl/api/health" -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 2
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
  if (-not (Test-TokPulseReady)) {
    foreach ($asset in @($cliPath, (Join-Path $projectRoot 'dist\web\index.html'))) {
      if (-not (Test-Path -LiteralPath $asset -PathType Leaf)) {
        throw "Missing build. Run 'pnpm run build' in $projectRoot"
      }
    }
    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
    if (-not $node) { throw 'Node.js was not found. Install Node.js 24 or check PATH.' }
    $process = Start-Process -FilePath $node.Source -WindowStyle Hidden -WorkingDirectory $projectRoot -PassThru `
      -ArgumentList @('--no-warnings=ExperimentalWarning', ('"' + $cliPath + '"'), 'web', '--port', $Port, '--host', '127.0.0.1')
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (-not (Test-TokPulseReady)) {
      if ($process.HasExited) {
        throw "TokPulse exited before startup. Check Node.js and whether port $Port is already in use."
      }
      if ($timer.Elapsed.TotalSeconds -gt 90) { throw "Timed out waiting for TokPulse on port $Port." }
      Start-Sleep -Milliseconds 250
    }
  }
  Start-Process -FilePath $baseUrl
} catch {
  Add-Type -AssemblyName PresentationFramework
  [System.Windows.MessageBox]::Show($_.Exception.Message, 'TokPulse', 'OK', 'Warning') | Out-Null
  exit 1
}
