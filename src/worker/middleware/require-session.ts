import type { MiddlewareHandler } from 'hono';
import { verifySession } from '../auth';
import type { WorkerEnv } from '../env';

export const requireSession: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  c.set('sessionExpiresAt', await verifySession(c.req.header('Authorization'), c.env));
  await next();
};
