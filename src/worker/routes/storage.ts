import type { Hono } from 'hono';
import config from '../../../file-hub.config.json';
import { isPan123PagePath, pan123Path, pan123SharePath } from '../../shared/paths';
import type { CreateFolderResponse, FilePage, StorageProvidersResponse, UploadResponse } from '../../shared/storage';
import { signContentLink, verifyContentLink } from '../auth';
import type { WorkerEnv } from '../env';
import { RequestError } from '../errors/request-error';
import { pan123RedirectExpiresAt, privatePan123Redirect, sharedPan123Redirect, tryPan123Cache } from '../pan123-redirect';
import { findPan123ShareStore, getPan123ShareStore, type Pan123ShareStore } from '../pan123-share-store';
import { createPan123Storage, type Pan123ListedResource, Pan123WebDav } from '../pan123-webdav';
import { getStorageProviders, type StorageAdapter } from '../storage';
import { fileContentResponse } from '../utils/file-content';
import { readBoundedBody, readMutationBody, requireSameOrigin } from '../utils/request';

const r2PublicBaseUrl = readR2PublicBaseUrl(config.r2PublicBaseUrl);
const sharePathPrefix = `${pan123Path}/`;

export function registerStorageRoutes(app: Hono<WorkerEnv>): void {
  app.get('/api/providers', (c) => {
    const providers = getStorageProviders(c.env).map(({ id, name, adapter, privateContent, rootName }) => ({
      id,
      name,
      available: Boolean(adapter),
      ...(adapter && { maxUploadBytes: adapter.maxUploadBytes }),
      ...(id === 'r2' && adapter && r2PublicBaseUrl && { publicBaseUrl: r2PublicBaseUrl }),
      ...(adapter && privateContent && { privateContent }),
      ...(adapter && rootName && { rootName }),
    }));
    return c.json<StorageProvidersResponse>({ providers });
  });

  app.get('/api/:provider/files', async (c) => {
    const adapter = requireStorage(c.env, c.req.param('provider'));
    const folder = readFolderId(c.req.query('folder'));
    const requestedCursor = readCursor(c.req.query('cursor'));
    const store = adapter instanceof Pan123WebDav ? findPan123ShareStore(c.env) : undefined;
    let page: FilePage;
    if (store && adapter instanceof Pan123WebDav) {
      const epoch = await tryPan123Cache(() => store.getResourceEpoch());
      const result = await adapter.listWithResources(folder);
      page = result.page;
      if (epoch !== undefined && result.complete) {
        await tryPan123Cache(() => store.reconcileDirectory(folder, result.resources, epoch));
      }
    } else {
      page = await adapter.list(folder, requestedCursor);
    }
    const cursor = page.cursor ? btoa(encodeURIComponent(page.cursor)) : undefined;
    return c.json<FilePage>({ files: page.files, ...(page.folders && { folders: page.folders }), ...(cursor && { cursor }) });
  });

  app.post('/api/:provider/files', async (c) => {
    const request = c.req.raw;
    if (!c.var.guestOperation) requireSameOrigin(request, 'upload');

    const adapter = requireStorage(c.env, c.req.param('provider'));
    const folder = readFolderId(c.req.query('folder'));
    const name = readName(c.req.query('name'), '文件');
    const limitError = new RequestError(413, 'file_too_large', '文件超过该存储服务的单文件上传上限。');
    const body = await readBoundedBody(request, adapter.maxUploadBytes, limitError);
    const contentLength = c.req.header('Content-Length');
    const store = adapter instanceof Pan123WebDav ? findPan123ShareStore(c.env) : undefined;
    let committedEpoch: number | undefined;
    const uploaded = await adapter.createFile(folder, name, body, c.req.header('Content-Type'),
      contentLength === undefined ? undefined : Number(contentLength), async (id) => {
        if (store) committedEpoch = await tryPan123Cache(() => store.updateResources([], [{ id }]));
      });
    if (!uploaded) {
      throw new RequestError(409, 'file_exists', '已有同名文件，请重命名后再上传。');
    }
    const { resource, ...file } = uploaded;
    if (store && adapter instanceof Pan123WebDav && resource && committedEpoch !== undefined) {
      const expected = committedEpoch;
      const epoch = await tryPan123Cache(() => store.applyFile(file.id, resource, expected));
      if (epoch !== undefined) c.executionCtx.waitUntil(warmPan123Redirect(store, adapter, resource, epoch));
    }

    return c.json<UploadResponse>({ file }, 201);
  });

  app.post('/api/:provider/folders', async (c) => {
    requireSameOrigin(c.req.raw);
    const adapter = requireStorage(c.env, c.req.param('provider'));
    const input = await readMutationBody(c.req.raw);
    const folder = await adapter.createFolder(readFolderId(input.folder), readName(input.name, '文件夹'));
    return c.json<CreateFolderResponse>({ folder }, 201);
  });

  app.post('/api/:provider/files/move', async (c) => {
    requireSameOrigin(c.req.raw);
    const adapter = requireStorage(c.env, c.req.param('provider'));
    const input = await readMutationBody(c.req.raw);
    const id = readEntryId(input.id);
    const share = await readPan123Share(c.env, adapter, id);
    const file = await adapter.moveFile(id, readFolderId(input.folder));
    if (file.id !== id) {
      await Promise.all([
        updatePan123Resources(c.env, adapter, [id], file.id),
        share?.store.revoke(id, share.revision),
      ]);
    }
    return c.json<UploadResponse>({ file });
  });

  app.post('/api/:provider/files/rename', async (c) => {
    requireSameOrigin(c.req.raw);
    const adapter = requireStorage(c.env, c.req.param('provider'));
    const input = await readMutationBody(c.req.raw);
    const id = readEntryId(input.id);
    const share = await readPan123Share(c.env, adapter, id);
    const file = await adapter.renameFile(id, readName(input.name, '文件'));
    if (file.id !== id) {
      await Promise.all([
        updatePan123Resources(c.env, adapter, [id], file.id),
        share?.store.revoke(id, share.revision),
      ]);
    }
    return c.json<UploadResponse>({ file });
  });

  app.get('/api/:provider/files/content', async (c) => {
    const adapter = requireStorage(c.env, c.req.param('provider'));
    const content = await adapter.openFile(readEntryId(c.req.query('id')), c.req.header('Range'));
    return fileContentResponse(content, c.req.query('download') === '1');
  });

  app.get('/api/:provider/files/content-link', async (c) => {
    const provider = c.req.param('provider');
    requireStorage(c.env, provider, true);
    const id = readEntryId(c.req.query('id'));
    const ticket = await signContentLink(provider, id, c.var.sessionExpiresAt, c.env);
    return c.json({ url: `/private-content/${provider}?ticket=${ticket}` });
  });

  app.get('/private-content/:provider', async (c) => {
    const provider = c.req.param('provider');
    const id = await verifyContentLink(c.req.query('ticket'), provider, c.env);
    const range = c.req.header('Range');
    if (provider === '123pan' && c.req.query('proxy') !== '1') {
      const target = await privatePan123Redirect(requirePan123Storage(c.env), findPan123ShareStore(c.env),
        id, range, c.req.query('refresh') === '1');
      if (target) return downloadRedirectResponse(target);
    }
    const adapter = requireStorage(c.env, provider, true);
    const content = await adapter.openFile(id, range);
    const response = fileContentResponse(content, c.req.query('download') === '1');
    response.headers.set('Referrer-Policy', 'no-referrer');
    return response;
  });

  app.post('/api/123pan/files/share-link', async (c) => {
    requireSameOrigin(c.req.raw);
    const { id } = await readMutationBody(c.req.raw);
    const fileId = readEntryId(id);
    if (isPan123PagePath(`${sharePathPrefix}${fileId}`)) {
      throw new RequestError(409, 'share_path_reserved', '此路径用于 API 接入说明，请重命名文件或移动到子目录后分享。');
    }
    const adapter = requirePan123Storage(c.env);
    const shares = getPan123ShareStore(c.env);
    await shares.publish(fileId, await adapter.getShareRevision(fileId));
    return c.json({ url: pan123SharePath(fileId) }, 201);
  });

  app.get(`${sharePathPrefix}*`, async (c, next) => {
    const pathname = new URL(c.req.url).pathname;
    if (isPan123PagePath(pathname)) return next();
    const id = readSharePath(pathname);
    const adapter = requirePan123Storage(c.env);
    const shares = getPan123ShareStore(c.env);
    const snapshot = await tryPan123Cache(() => shares.getResource(id));
    const revision = snapshot ? snapshot.shareRevision : await shares.getRevision(id);
    if (!revision) throw missingShare();
    const target = await sharedPan123Redirect(adapter, shares, id, revision, snapshot, c.req.query('refresh') === '1');
    if (await shares.getRevision(id) !== revision) throw missingShare();
    return downloadRedirectResponse(target);
  });

  app.delete('/api/:provider/files', async (c) => {
    if (!c.var.guestOperation) requireSameOrigin(c.req.raw);
    const provider = c.req.param('provider');
    const adapter = requireStorage(c.env, provider);
    const id = readEntryId(c.req.query('id'));
    const shares = provider === '123pan' && c.env.PAN123_SHARES ? getPan123ShareStore(c.env) : undefined;
    const revision = await shares?.getRevision(id);
    await adapter.deleteFile(id);
    await updatePan123Resources(c.env, adapter, [id]);
    if (revision) await shares?.revoke(id, revision);
    return c.body(null, 204);
  });

  app.delete('/api/:provider/folders', async (c) => {
    requireSameOrigin(c.req.raw);
    const adapter = requireStorage(c.env, c.req.param('provider'));
    await adapter.deleteFolder(readEntryId(c.req.query('id')));
    return c.body(null, 204);
  });
}

async function readPan123Share(env: WorkerEnv['Bindings'], adapter: StorageAdapter, id: string) {
  const store = adapter instanceof Pan123WebDav ? findPan123ShareStore(env) : undefined;
  if (store) {
    const revision = await store.getRevision(id);
    if (revision) return { store, revision };
  }
}

async function updatePan123Resources(env: WorkerEnv['Bindings'], adapter: StorageAdapter, remove: string[], id?: string) {
  if (!(adapter instanceof Pan123WebDav)) return;
  const store = findPan123ShareStore(env);
  if (!store) return;
  const epoch = await tryPan123Cache(() => store.updateResources(remove, id ? [{ id }] : []));
  if (!id || epoch === undefined) return;

  const file = await tryPan123Cache(() => adapter.getResourceVersion(id));
  if (!file) return;
  const saved = await tryPan123Cache(() => store.applyFile(id, file, epoch));
  if (saved !== undefined) await warmPan123Redirect(store, adapter, file, saved);
}

async function warmPan123Redirect(store: DurableObjectStub<Pan123ShareStore>, adapter: Pan123WebDav,
  file: Pan123ListedResource, epoch: number) {
  // WebDAV has already committed the mutation. A failed warmup must not turn it into a failed write.
  const url = await adapter.getListedRedirect(file).catch(() => undefined);
  if (!url) return;
  const now = Date.now();
  const expiresAt = pan123RedirectExpiresAt(url, now);
  if (expiresAt > now) {
    await tryPan123Cache(() => store.putRedirect(file.id, epoch, { url, expiresAt, revision: file.revision }));
  }
}

function downloadRedirectResponse(target: string) {
  return new Response(null, { status: 302, headers: {
    Location: target,
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
  } });
}

function requirePan123Storage(env: WorkerEnv['Bindings']) {
  const adapter = createPan123Storage(env);
  if (!adapter) throw new RequestError(503, 'provider_unavailable', '123 网盘尚未接入。');
  return adapter;
}

function missingShare() {
  return new RequestError(404, 'share_not_found', '分享文件不存在或尚未分享。');
}

function readSharePath(pathname: string) {
  if (pathname.startsWith(sharePathPrefix)) {
    try {
      const id = pathname.slice(sharePathPrefix.length).split('/').map(decodeURIComponent).join('/');
      if (id && id.length <= 4096 && pan123SharePath(id) === pathname) return id;
    } catch {
      // Invalid URL encoding is reported below.
    }
  }
  throw missingShare();
}

function requireStorage(env: WorkerEnv['Bindings'], id: string, requirePrivateContent = false) {
  const provider = getStorageProviders(env).find((entry) => entry.id === id);
  if (!provider || (requirePrivateContent && !provider.privateContent)) {
    throw new RequestError(404, 'provider_not_found', '存储服务不存在。');
  }
  if (!provider.adapter) {
    throw new RequestError(503, 'provider_unavailable', '该存储服务尚未接入。');
  }
  return provider.adapter;
}

function readR2PublicBaseUrl(value?: string): string | undefined {
  try {
    const url = new URL(value?.trim() ?? '');
    if (url.protocol === 'https:' && !url.port && url.href === `${url.origin}/` &&
        !url.hostname.endsWith('.r2.cloudflarestorage.com')) {
      return url.origin;
    }
  } catch {
    // An invalid public domain leaves the direct-link action unavailable.
  }
}

function readCursor(encoded?: string): string | undefined {
  if (encoded === undefined) {
    return undefined;
  }
  if (encoded.length <= 4096) {
    try {
      const cursor = decodeURIComponent(atob(encoded));
      if (cursor && btoa(encodeURIComponent(cursor)) === encoded) {
        return cursor;
      }
    } catch {
      // Invalid encoding is reported below.
    }
  }
  throw new RequestError(400, 'invalid_cursor', '文件列表分页参数无效。');
}

function readName(value: unknown, kind: '文件' | '文件夹'): string {
  if (typeof value !== 'string' || !value.trim() || value === '.' || value === '..' || /[\\/\x00-\x1F\x7F\uD800-\uDFFF]/u.test(value)) {
    throw new RequestError(400, 'invalid_name', `请输入有效的${kind}名，名称不能包含斜杠或控制字符。`);
  }
  if (new TextEncoder().encode(value).byteLength > 1024) {
    throw new RequestError(400, 'invalid_name', `${kind}名不能超过 1024 字节。`);
  }
  return value;
}

function readEntryId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 4096) {
    throw new RequestError(400, 'invalid_id', '请选择有效的文件或文件夹。');
  }
  return value;
}

function readFolderId(value: unknown): string {
  return value === undefined || value === '' ? '' : readEntryId(value);
}
