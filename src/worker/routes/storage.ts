import type { Hono } from 'hono';
import config from '../../../file-hub.config.json';
import type { CreateFolderResponse, FilePage, StorageProvidersResponse, UploadResponse } from '../../shared/storage';
import { signContentLink, verifyContentLink } from '../auth';
import type { WorkerEnv } from '../env';
import { RequestError } from '../errors/request-error';
import { getStorageProviders } from '../storage';
import { fileContentResponse } from '../utils/file-content';
import { readBoundedBody, readMutationBody, requireSameOrigin } from '../utils/request';

const r2PublicBaseUrl = readR2PublicBaseUrl(config.r2PublicBaseUrl);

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
    const page = await adapter.list(folder, readCursor(c.req.query('cursor')));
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
    const file = await adapter.createFile(folder, name, body, c.req.header('Content-Type'),
      contentLength === undefined ? undefined : Number(contentLength));
    if (!file) {
      throw new RequestError(409, 'file_exists', '已有同名文件，请重命名后再上传。');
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
    const file = await adapter.moveFile(readEntryId(input.id), readFolderId(input.folder));
    return c.json<UploadResponse>({ file });
  });

  app.post('/api/:provider/files/rename', async (c) => {
    requireSameOrigin(c.req.raw);
    const adapter = requireStorage(c.env, c.req.param('provider'));
    const input = await readMutationBody(c.req.raw);
    const file = await adapter.renameFile(readEntryId(input.id), readName(input.name, '文件'));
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
    const adapter = requireStorage(c.env, provider, true);
    const content = await adapter.openFile(id, c.req.header('Range'));
    const response = fileContentResponse(content, c.req.query('download') === '1');
    response.headers.set('Referrer-Policy', 'no-referrer');
    return response;
  });

  app.delete('/api/:provider/files', async (c) => {
    if (!c.var.guestOperation) requireSameOrigin(c.req.raw);
    const adapter = requireStorage(c.env, c.req.param('provider'));
    await adapter.deleteFile(readEntryId(c.req.query('id')));
    return c.body(null, 204);
  });

  app.delete('/api/:provider/folders', async (c) => {
    requireSameOrigin(c.req.raw);
    const adapter = requireStorage(c.env, c.req.param('provider'));
    await adapter.deleteFolder(readEntryId(c.req.query('id')));
    return c.body(null, 204);
  });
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
