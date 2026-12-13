$ErrorActionPreference = 'SilentlyContinue'
$projectRoot = Split-Path -Parent $PSScriptRoot
$port = 4790
$baseUrl = "http://127.0.0.1:$port"
$healthUrl = "$baseUrl/api/health"
$cliPath = Join-Path $projectRoot 'dist\server\cli.js'

function Test-TokPulseReady {
  try {
    $resp = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -TimeoutSec 1
    return ($resp.StatusCode -eq 200)
  } catch {
    return $false
  }
}

if (-not (Test-TokPulseReady)) {
  if (-not (Test-Path -LiteralPath $cliPath)) {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show("TokPulse has not been built yet. Please run 'pnpm run build' in:`n$projectRoot", 'TokPulse', 'OK', 'Warning') | Out-Null
    exit 1
  }

  $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
  $nodeExe = if ($nodeCmd) { $nodeCmd.Source } else { 'node.exe' }

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $nodeExe
  $psi.Arguments = "--no-warnings=ExperimentalWarning `"$cliPath`" web --port $port --host 127.0.0.1"
  $psi.WorkingDirectory = $projectRoot
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden

  [System.Diagnostics.Process]::Start($psi) | Out-Null

  # Wait up to 20 seconds for cold/warm local scan & HTTP bind
  for ($i = 0; $i -lt 80; $i++) {
    Start-Sleep -Milliseconds 250
    if (Test-TokPulseReady) { break }
  }
}

Start-Process $baseUrl
