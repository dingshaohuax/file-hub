import type { Hono } from 'hono';
import type { SessionResponse } from '../../shared/auth';
import { createSession } from '../auth';
import type { WorkerEnv } from '../env';
import { authorizeApiRequest } from '../middleware/authorize-api-request';
import { readMutationBody, requireSameOrigin } from '../utils/request';

export function registerAuthRoutes(app: Hono<WorkerEnv>): void {
  app.post('/api/login', async (c) => {
    requireSameOrigin(c.req.raw);
    const { password } = await readMutationBody(c.req.raw);
    return c.json(await createSession(password, c.env));
  });

  // Register the public login before applying API authorization.
  app.use('/api/*', authorizeApiRequest);

  app.get('/api/auth/session', (c) => {
    return c.json<SessionResponse>({ authenticated: true, expiresAt: c.var.sessionExpiresAt });
  });
}
