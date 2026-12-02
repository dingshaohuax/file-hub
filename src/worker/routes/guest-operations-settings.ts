import type { Hono } from 'hono';
import type { GuestOperationsSettings } from '../../shared/guest-operations';
import type { WorkerEnv } from '../env';
import { RequestError } from '../errors/request-error';
import { getGuestOperationsStore } from '../guest-operations-store';
import { readMutationBody, requireSameOrigin } from '../utils/request';

export function registerGuestOperationsSettingsRoutes(app: Hono<WorkerEnv>): void {
  app.get('/api/settings/guest-operations', async (c) => {
    const settings = await getGuestOperationsStore(c.env).getSettings();
    return c.json<GuestOperationsSettings>(settings);
  });

  app.put('/api/settings/guest-operations', async (c) => {
    requireSameOrigin(c.req.raw);
    const { enabled } = await readMutationBody(c.req.raw);
    if (typeof enabled !== 'boolean') {
      throw new RequestError(400, 'invalid_guest_operations_settings', '免登录操作开关必须是布尔值。');
    }
    const settings = await getGuestOperationsStore(c.env).setEnabled(enabled);
    return c.json<GuestOperationsSettings>(settings);
  });
}
