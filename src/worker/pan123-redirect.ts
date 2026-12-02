import { pan123CacheMinutes } from '../shared/pan123-sync';
import { RequestError } from './errors/request-error';
import type { Pan123ResourceSnapshot, Pan123ResourceVersion, Pan123ShareStore } from './pan123-share-store';
import type { Pan123WebDav } from './pan123-webdav';
import { resolveRange } from './utils/file-content';

export async function tryPan123Cache<T>(operation: () => Promise<T>): Promise<T | undefined> {
  try {
    return await operation();
  } catch {
    console.warn('123 网盘资源数据库操作失败。');
  }
}

export function pan123RedirectExpiresAt(url: string, now = Date.now()): number {
  const params = new URL(url).searchParams;
  const timestamp = params.get('t') ?? '';
  const endHint = /^\d{10}$/.test(timestamp) && params.get('s')?.startsWith(timestamp)
    ? Number(timestamp) * 1000 - 60_000
    : Infinity;
  return Math.min(now + pan123CacheMinutes * 60_000, endHint);
}

async function rememberRedirect(store: DurableObjectStub<Pan123ShareStore>, id: string,
  snapshot: Pan123ResourceSnapshot, url: string, file?: Pan123ResourceVersion) {
  const now = Date.now();
  const expiresAt = pan123RedirectExpiresAt(url, now);
  if (expiresAt > now) {
    await tryPan123Cache(() => store.putRedirect(id, snapshot.epoch, { url, expiresAt, revision: file?.revision }, file));
  } else if (snapshot.redirect) {
    await tryPan123Cache(() => store.deleteRedirect(id, snapshot.epoch));
  }
}

export async function privatePan123Redirect(adapter: Pan123WebDav, store: DurableObjectStub<Pan123ShareStore> | undefined,
  id: string, range: string | undefined, refresh: boolean) {
  const snapshot = store && await tryPan123Cache(() => store.getResource(id));
  const cached = snapshot?.redirect;
  if (!refresh && cached) {
    if (!range) return cached.url;
    if (snapshot.file && cached.revision === snapshot.file.revision) {
      resolveRange(range, snapshot.file.size);
      return cached.url;
    }
  }

  try {
    if (refresh || snapshot?.shareRevision || (snapshot && range)) {
      const { file, url } = await adapter.getVerifiedRedirect(id, range);
      if (store && snapshot) {
        if (url) await rememberRedirect(store, id, snapshot, url, file);
        else {
          await tryPan123Cache(() => store.deleteRedirect(id, snapshot.epoch));
        }
      }
      return url;
    }

    const url = await adapter.getDownloadRedirect(id, range);
    if (store && snapshot && url) await rememberRedirect(store, id, snapshot, url);
    return url;
  } catch (error) {
    if (store && snapshot && error instanceof RequestError && error.code === 'file_not_found') {
      await tryPan123Cache(() => store.applyFile(id, undefined, snapshot.epoch));
    } else if (store && snapshot && refresh) {
      await tryPan123Cache(() => store.deleteRedirect(id, snapshot.epoch));
    }
    throw error;
  }
}

export async function sharedPan123Redirect(adapter: Pan123WebDav, store: DurableObjectStub<Pan123ShareStore>,
  id: string, revision: string, snapshot: Pan123ResourceSnapshot | undefined, refresh: boolean) {
  const cached = snapshot?.redirect;
  if (!refresh && cached?.revision === revision) return cached.url;
  try {
    const { file, url } = await adapter.openShareLink(id, revision);
    if (snapshot) await rememberRedirect(store, id, snapshot, url, file);
    return url;
  } catch (error) {
    if (snapshot && error instanceof RequestError && error.code === 'file_not_found') {
      await tryPan123Cache(() => store.applyFile(id, undefined, snapshot.epoch));
    } else if (snapshot && refresh && cached?.revision === revision) {
      await tryPan123Cache(() => store.deleteRedirect(id, snapshot.epoch));
    }
    throw error;
  }
}
