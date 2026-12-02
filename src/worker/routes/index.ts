import type { Hono } from 'hono';
import type { WorkerEnv } from '../env';
import { RequestError } from '../errors/request-error';
import { noStore } from '../middleware/no-store';
import { registerAuthRoutes } from './auth';
import { registerGuestOperationsSettingsRoutes } from './guest-operations-settings';
import { registerPan123SyncRoutes } from './pan123-sync';
import { registerStorageRoutes } from './storage';

export function registerRoutes(app: Hono<WorkerEnv>): void {
  app.use('/api/*', noStore);

  registerAuthRoutes(app);
  registerGuestOperationsSettingsRoutes(app);
  registerPan123SyncRoutes(app);
  registerStorageRoutes(app);

  app.all('/api/*', () => {
    throw new RequestError(404, 'route_not_found', '接口不存在。');
  });

  app.get('*', async (c) => {
    const request = c.req.raw;
    const response = await c.env.ASSETS.fetch(request);
    if (response.status === 404 && request.headers.get('Accept')?.includes('text/html')) {
      return c.env.ASSETS.fetch(new Request(new URL('/', request.url), request));
    }
    return response;
  });
}
