import { Hono } from 'hono';
import type { WorkerEnv } from './env';
import { handleError } from './errors/handle-error';
import { registerRoutes } from './routes';

const app = new Hono<WorkerEnv>();
registerRoutes(app);
app.onError(handleError);

export default app;
export { GuestOperationsStore } from './guest-operations-store';
export { Pan123ShareStore } from './pan123-share-store';
