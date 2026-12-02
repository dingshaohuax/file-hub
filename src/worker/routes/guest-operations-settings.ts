import type { Hono } from 'hono';
import { guestOperationProviders } from '../../shared/guest-operations';
import type { GuestOperationProvider, GuestOperationsSettings } from '../../shared/guest-operations';
import type { WorkerEnv } from '../env';
import { RequestError } from '../errors/request-error';
import { getGuestOperationsStore } from '../guest-operations-store';
import { readMutationBody, requireSameOrigin } from '../utils/request';

export function registerGuestOperationsSettingsRoutes(app: Hono<WorkerEnv>): void {
  for (const provider of guestOperationProviders) {
    registerSettings(app, `/api/${provider}/settings/guest-operations`, provider);
  }
  registerSettings(app, '/api/settings/guest-operations', 'r2');
}

function registerSettings(app: Hono<WorkerEnv>, path: string, provider: GuestOperationProvider) {
  app.get(path, async (c) => {
    const settings = await getGuestOperationsStore(c.env, provider).getSettings();
    return c.json<GuestOperationsSettings>(settings);
  });

  app.put(path, async (c) => {
    requireSameOrigin(c.req.raw);
    const { enabled } = await readMutationBody(c.req.raw);
    if (typeof enabled !== 'boolean') {
      throw new RequestError(400, 'invalid_guest_operations_settings', '免登录操作开关必须是布尔值。');
    }
    const settings = await getGuestOperationsStore(c.env, provider).setEnabled(enabled);
    return c.json<GuestOperationsSettings>(settings);
  });
}
