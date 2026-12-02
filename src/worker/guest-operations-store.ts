import { DurableObject } from 'cloudflare:workers';
import type { GuestOperationsSettings } from '../shared/guest-operations';
import type { WorkerEnv } from './env';
import { RequestError } from './errors/request-error';

const enabledKey = 'enabled';

export class GuestOperationsStore extends DurableObject {
  async getSettings(): Promise<GuestOperationsSettings> {
    return { enabled: (await this.ctx.storage.get<boolean>(enabledKey)) === true };
  }

  async setEnabled(enabled: boolean): Promise<GuestOperationsSettings> {
    await this.ctx.storage.put(enabledKey, enabled);
    return { enabled };
  }
}

export function getGuestOperationsStore(env: WorkerEnv['Bindings']): DurableObjectStub<GuestOperationsStore> {
  if (!env.GUEST_OPERATIONS) {
    throw new RequestError(503, 'guest_operations_unavailable', '免登录操作设置暂不可用。');
  }
  return env.GUEST_OPERATIONS.getByName('settings');
}
