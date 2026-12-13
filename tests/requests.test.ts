import { expect, it } from 'vitest';
import { createDashboardLoader } from '../src/web/utils/requests.js';

it('cancels an old manual refresh when filters change and ignores its delayed JSON even if it resolves', async () => {
  const requests: Array<{resolve:(result:Response)=>void,signal:AbortSignal,method:string}> = [];
  const load = createDashboardLoader((_,options) => new Promise<Response>(resolve => {
    requests.push({resolve,signal:options!.signal!,method:options!.method!});
  }));
  const first = load.start('days=1',true);
  const latest = load.start('days=7',false);
  expect(requests[0]!.signal.aborted).toBe(true);
  expect(requests.map(r=>r.method)).toEqual(['POST','GET']);
  requests[1]!.resolve(Response.json({days:7}));
  requests[0]!.resolve(Response.json({days:1}));
  expect(await latest).toEqual({days:7});
  expect(await first).toBeUndefined();
  load.cancel();
  expect(requests[1]!.signal.aborted).toBe(true);
});
