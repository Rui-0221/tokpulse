import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { expect, it } from 'vitest';
import { createTokPulseServer } from '../src/server/http.js';

it('validates calendar and filters before scanning, accepts 1D on dashboard, detail and refresh', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokpulse-api-'));
  const root = path.join(homeDir, '.claude/projects/demo');
  fs.mkdirSync(root, {recursive:true});
  fs.writeFileSync(path.join(root, 'test.jsonl'), JSON.stringify({
    type:'assistant', timestamp:new Date().toISOString(), sessionId:'s', message:{
      model:'claude-sonnet-4-5', usage:{input_tokens:10, output_tokens:1}
    }
  }));
  const { server } = createTokPulseServer({homeDir, host:'127.0.0.1', useDiskCache:false});
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('No port');
    const base = 'http://127.0.0.1:' + addr.port + '/api/';
    for (const query of ['since=2026-02-29','days=1.5','days=0','days=3651','groupBy=other',
      'clients=bogus','since=2025-01-05&until=2025-01-01']) {
      expect((await fetch(base+'dashboard?'+query)).status).toBe(400);
    }
    const q = '?days=1D&clients=claude&groupBy=model';
    const d = await (await fetch(base+'dashboard'+q)).json();
    expect(d.timeline).toHaveLength(24);
    expect(d.summary.totalTokens).toBe(11);
    const refreshed = await (await fetch(base+'refresh'+q, {method:'POST'})).json();
    expect(refreshed.rows).toEqual(d.rows);
    const detail = await (await fetch(base+'model'+q+'&key='+encodeURIComponent(d.rows[0].key))).json();
    expect(detail.dailyBreakdown).toEqual(d.timeline);
    expect((await (await fetch(base+'health')).json()).app).toBe('TokPulse');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
