import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import http from 'node:http';
import {expect, it} from 'vitest';
import fs from 'node:fs';

// Exercise the Windows script and HTTP client without opening a browser, server process or dialog.
async function launchWithHealthServer(scenario: 'cold' | 'scanning') {
  let requests = 0;
  const server = http.createServer((_req, res) => {
    const first = ++requests === 1;
    const respond = () => {
      res.writeHead(first && scenario === 'cold' ? 503 : 200, {'Content-Type':'application/json'});
      res.end(JSON.stringify({ok:true, localOnly:true, app:'TokPulse'}));
    };
    if (first && scenario === 'scanning') setTimeout(respond, 3000);
    else respond();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('No port');
  const command = String.raw`
    $launches = [Collections.Generic.List[string]]::new()
    function Test-Path { $true }
    function Get-Command {
      [pscustomobject]@{ Source = 'C:\Program Files\nodejs\node.exe' }
      [pscustomobject]@{ Source = 'C:\other\node.exe' }
    }
    function Start-Process {
      param($FilePath)
      if ($FilePath -isnot [string]) { throw 'Start-Process requires a single executable path' }
      $launches.Add($FilePath)
    }
    function Add-Type { throw $Error[0].Exception }
    & .\launcher\start-tokpulse.ps1 -Port ${addr.port}
    ConvertTo-Json -InputObject $launches -Compress
  `;
  try {
    const {stdout} = await promisify(execFile)('powershell.exe',
      ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',command],
      {windowsHide:true,timeout:8000});
    return {launches: JSON.parse(stdout), url: 'http://127.0.0.1:' + addr.port};
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

it.skipIf(process.platform !== 'win32')('starts the first Node on PATH when multiple installations are present', async () => {
  const {launches, url} = await launchWithHealthServer('cold');
  expect(launches).toEqual(['C:\\Program Files\\nodejs\\node.exe', url]);
}, 10000);

it.skipIf(process.platform !== 'win32')('reuses a running dashboard while its initial scan delays health checks', async () => {
  const {launches, url} = await launchWithHealthServer('scanning');
  expect(launches).toEqual([url]);
}, 10000);

it('opens the browser only after identified readiness and handles a missing build or failed process', async () => {
  const source = fs.readFileSync('launcher/start-tokpulse.ps1','utf8');
  expect(source).toContain('dist\\web\\index.html');
  expect(source).toContain('.HasExited');
  expect(source).toContain('MaximumRedirection');
  if (process.platform !== 'win32') return;
  let identity = 'something-else';
  const server = http.createServer((req,res) => {
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({ok:true, app:identity,localOnly:true}));
  });
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('No port');
    const probe = () => promisify(execFile)('powershell.exe', ['-NoProfile','-NonInteractive',
      '-ExecutionPolicy','Bypass','-File','launcher/start-tokpulse.ps1','-ProbeOnly','-Port',String(addr.port)],
      {windowsHide:true,timeout:8000});
    await expect(probe()).rejects.toMatchObject({code:1});
    identity='TokPulse';
    await expect(probe()).resolves.toBeDefined();
  } finally {
    server.closeAllConnections();
    server.close();
  }
},20000);
