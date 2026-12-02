import type { Hono } from 'hono';
import type { WorkerEnv } from '../env';
import { RequestError } from '../errors/request-error';
import { getPan123ShareStore } from '../pan123-share-store';
import { readMutationBody, requireSameOrigin } from '../utils/request';

export function registerPan123SyncRoutes(app: Hono<WorkerEnv>) {
  const path = '/api/123pan/settings/sync';

  app.get(path, async (c) => c.json(await getPan123ShareStore(c.env).getSyncSettings()));

  app.put(path, async (c) => {
    requireSameOrigin(c.req.raw);
    const { enabled } = await readMutationBody(c.req.raw);
    if (typeof enabled !== 'boolean') {
      throw new RequestError(400, 'invalid_sync_settings', '夜间同步开关需要是布尔值。');
    }
    const store = getPan123ShareStore(c.env);
    await store.setScheduledSync(enabled);
    return c.json(await store.getSyncSettings());
  });

  app.post(path, async (c) => {
    requireSameOrigin(c.req.raw);
    const mode = c.req.query('mode') ?? 'full';
    if (mode !== 'full' && mode !== 'incremental') {
      throw new RequestError(400, 'invalid_sync_mode', '请选择全量同步或增量同步。');
    }
    return c.json(await getPan123ShareStore(c.env).startSync(false, mode), 202);
  });
}
