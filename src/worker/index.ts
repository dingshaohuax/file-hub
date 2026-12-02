import { Hono } from 'hono';
import { pan123SyncCron } from '../shared/pan123-sync';
import type { WorkerEnv } from './env';
import { handleError } from './errors/handle-error';
import { findPan123ShareStore } from './pan123-share-store';
import { registerRoutes } from './routes';

const app = new Hono<WorkerEnv>();
registerRoutes(app);
app.onError(handleError);

export default Object.assign(app, {
  async scheduled(controller: ScheduledController, env: WorkerEnv['Bindings']) {
    if (controller.cron === pan123SyncCron) await findPan123ShareStore(env)?.startSync(true);
  },
});
export { GuestOperationsStore } from './guest-operations-store';
export { Pan123ShareStore } from './pan123-share-store';
