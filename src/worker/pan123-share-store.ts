import { DurableObject } from 'cloudflare:workers';
import type { WorkerEnv } from './env';
import { RequestError } from './errors/request-error';
import { sha256 } from './utils/sha256';

export class Pan123ShareStore extends DurableObject {
  async publish(id: string, revision: string): Promise<void> {
    await this.ctx.storage.put(await sha256(id), revision);
  }

  async getRevision(id: string): Promise<string | undefined> {
    return this.ctx.storage.get<string>(await sha256(id));
  }

  async revoke(id: string, revision: string): Promise<void> {
    const key = await sha256(id);
    await this.ctx.storage.transaction(async (transaction) => {
      if (await transaction.get<string>(key) === revision) await transaction.delete(key);
    });
  }
}

export function getPan123ShareStore(env: WorkerEnv['Bindings']): DurableObjectStub<Pan123ShareStore> {
  const username = env.PAN123_WEBDAV_USERNAME?.trim();
  if (!env.PAN123_SHARES || !username) {
    throw new RequestError(503, 'pan123_shares_unavailable', '123 网盘的分享记录暂不可用。');
  }
  return env.PAN123_SHARES.getByName(username);
}
