$procs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object {
  $_.CommandLine -like '*tokpulse*cli.js*web*--port 4790*'
}
if ($procs) {
  foreach ($p in $procs) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Write-Output "Stopped $($procs.Count) TokPulse background process(es)."
} else {
  Write-Output "TokPulse is not currently running on port 4790."
}
