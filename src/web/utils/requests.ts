import type { DashboardPayload } from '../../shared/types.js';

/** Manual refresh and filter changes must share one cancellation scope. */
export function createDashboardLoader(request: typeof fetch = fetch) {
  let pending: AbortController | undefined;
  return {
    cancel() { pending?.abort(); },
    async start(query: string, refresh: boolean): Promise<DashboardPayload | undefined> {
      pending?.abort();
      const controller = new AbortController();
      const { signal } = controller;
      pending = controller;
      const endpoint = refresh ? '/api/refresh' : '/api/dashboard';
      try {
        const response = await request(endpoint + '?' + query, {method: refresh ? 'POST' : 'GET', signal});
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data = await response.json() as DashboardPayload;
        return signal.aborted ? undefined : data;
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    },
  };
}
