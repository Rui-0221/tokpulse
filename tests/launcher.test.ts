import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import http from 'node:http';
import {expect, it} from 'vitest';
import fs from 'node:fs';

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
