import { Hono } from 'hono';
import { basicAuth } from 'hono/basic-auth';
import { HTTPException } from 'hono/http-exception';
import config from '../../file-hub.config.json';
import type { ApiError, CreateFolderResponse, FilePage, StorageProvidersResponse, UploadResponse } from '../shared/storage';
import { RequestError } from './errors';
import { fileContentResponse } from './file-content';
import { getStorageProviders, type UploadBody } from './storage';

interface Bindings {
  ASSETS: Fetcher;
  FILES?: R2Bucket;
  FILE_HUB_USERNAME?: string;
  FILE_HUB_PASSWORD?: string;
}

declare const __FILE_HUB_DEV_SERVER__: boolean;

const allowLocalLoginBypass = typeof __FILE_HUB_DEV_SERVER__ !== 'undefined' &&
  __FILE_HUB_DEV_SERVER__ && config.localDevWithoutLogin === true;
const r2PublicBaseUrl = readR2PublicBaseUrl(config.r2PublicBaseUrl);
const app = new Hono<{ Bindings: Bindings }>();

app.use('*', async (c, next) => {
  const {
    FILE_HUB_USERNAME: username,
    FILE_HUB_PASSWORD: password,
  } = c.env;

  if (username && password) {
    const invalidUserMessage: ApiError = {
      error: { code: 'unauthorized', message: '请输入文件管理账号和密码。' },
    };
    return basicAuth({ username, password, realm: 'File Hub', invalidUserMessage })(c, next);
  }

  if (allowLocalLoginBypass && !username && !password) {
    await next();
    return;
  }

  throw new RequestError(503, 'auth_unconfigured', '文件管理服务尚未配置登录凭据。');
});

app.use('/api/*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  await next();
});

app.get('/api/providers', (c) => {
  const providers = getStorageProviders(c.env.FILES).map(({ id, name, adapter }) => ({
    id,
    name,
    available: Boolean(adapter),
    ...(adapter && { maxUploadBytes: adapter.maxUploadBytes }),
    ...(id === 'r2' && adapter && r2PublicBaseUrl && { publicBaseUrl: r2PublicBaseUrl }),
  }));
  return c.json<StorageProvidersResponse>({ providers });
});

app.get('/api/providers/:provider/files', async (c) => {
  const adapter = requireStorage(c.env, c.req.param('provider'));
  const folder = readFolderId(c.req.query('folder'));
  const page = await adapter.list(folder, readCursor(c.req.query('cursor')));
  const cursor = page.cursor ? btoa(encodeURIComponent(page.cursor)) : undefined;
  return c.json<FilePage>({ files: page.files, ...(page.folders && { folders: page.folders }), ...(cursor && { cursor }) });
});

app.post('/api/providers/:provider/files', async (c) => {
  const request = c.req.raw;
  requireSameOrigin(request, 'upload');

  const adapter = requireStorage(c.env, c.req.param('provider'));
  const folder = readFolderId(c.req.query('folder'));
  const name = readName(c.req.query('name'), '文件');
  const limitError = new RequestError(413, 'file_too_large', '文件超过该存储服务的单文件上传上限。');
  const body = await readBoundedBody(request, adapter.maxUploadBytes, limitError);
  const file = await adapter.createFile(folder, name, body, c.req.header('Content-Type'));
  if (!file) {
    throw new RequestError(409, 'file_exists', '已有同名文件，请重命名后再上传。');
  }

  return c.json<UploadResponse>({ file }, 201);
});

app.post('/api/providers/:provider/folders', async (c) => {
  requireSameOrigin(c.req.raw);
  const adapter = requireStorage(c.env, c.req.param('provider'));
  const input = await readMutationBody(c.req.raw);
  const folder = await adapter.createFolder(readFolderId(input.folder), readName(input.name, '文件夹'));
  return c.json<CreateFolderResponse>({ folder }, 201);
});

app.post('/api/providers/:provider/files/move', async (c) => {
  requireSameOrigin(c.req.raw);
  const adapter = requireStorage(c.env, c.req.param('provider'));
  const input = await readMutationBody(c.req.raw);
  const file = await adapter.moveFile(readEntryId(input.id), readFolderId(input.folder));
  return c.json<UploadResponse>({ file });
});

app.post('/api/providers/:provider/files/rename', async (c) => {
  requireSameOrigin(c.req.raw);
  const adapter = requireStorage(c.env, c.req.param('provider'));
  const input = await readMutationBody(c.req.raw);
  const file = await adapter.renameFile(readEntryId(input.id), readName(input.name, '文件'));
  return c.json<UploadResponse>({ file });
});

app.get('/api/providers/:provider/files/content', async (c) => {
  const adapter = requireStorage(c.env, c.req.param('provider'));
  const content = await adapter.openFile(readEntryId(c.req.query('id')), c.req.header('Range'));
  return fileContentResponse(content, c.req.query('download') === '1');
});

app.delete('/api/providers/:provider/files', async (c) => {
  requireSameOrigin(c.req.raw);
  const adapter = requireStorage(c.env, c.req.param('provider'));
  await adapter.deleteFile(readEntryId(c.req.query('id')));
  return c.body(null, 204);
});

app.delete('/api/providers/:provider/folders', async (c) => {
  requireSameOrigin(c.req.raw);
  const adapter = requireStorage(c.env, c.req.param('provider'));
  await adapter.deleteFolder(readEntryId(c.req.query('id')));
  return c.body(null, 204);
});

app.all('/api/*', () => {
  throw new RequestError(404, 'route_not_found', '接口不存在。');
});

app.get('*', (c) => c.env.ASSETS.fetch(c.req.raw));

app.onError((error, c) => {
  if (error instanceof HTTPException) {
    const response = error.getResponse();
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }
  c.header('Cache-Control', 'no-store');
  if (error instanceof RequestError) {
    for (const [key, value] of new Headers(error.headers)) c.header(key, value);
    return c.json<ApiError>({ error: { code: error.code, message: error.message } }, error.status);
  }
  return c.json<ApiError>({ error: { code: 'internal_error', message: '操作失败，请稍后重试。' } }, 500);
});

function requireStorage(env: Bindings, id: string) {
  const provider = getStorageProviders(env.FILES).find((entry) => entry.id === id);
  if (!provider) {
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

function requireSameOrigin(request: Request, operation: 'upload' | 'write' = 'write') {
  const origin = request.headers.get('Origin');
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (
    (origin !== null && origin !== new URL(request.url).origin) ||
    (fetchSite !== null && fetchSite !== 'same-origin' && fetchSite !== 'none')
  ) {
    const verb = operation === 'upload' ? '上传' : '写入';
    throw new RequestError(403, `cross_origin_${operation}`, `${verb}请求必须来自文件管理页面所在的站点。`);
  }
}

async function readMutationBody(request: Request): Promise<Record<string, unknown>> {
  const limitError = new RequestError(413, 'request_too_large', '请求数据超过大小上限。');
  const body = await readBoundedBody(request, 16 * 1024, limitError);
  const input = await new Response(body).json<unknown>().catch(() => null);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RequestError(400, 'invalid_request', '请求需要提供 JSON 对象。');
  }
  return input as Record<string, unknown>;
}

async function readBoundedBody(request: Request, maxBytes: number, limitError: RequestError): Promise<UploadBody> {
  const contentLength = request.headers.get('Content-Length');
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) {
      throw new RequestError(400, 'invalid_length', '上传内容长度无效。');
    }
    if (Number(contentLength) > maxBytes) {
      throw limitError;
    }
    // Cloudflare enforces the HTTP body length and R2 can consume the request stream directly.
    return request.body;
  }
  if (!request.body) {
    return null;
  }

  // R2 needs the body length before it accepts a stream. Bound chunked requests before buffering.
  let bytesRead = 0;
  const boundedBody = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytesRead += chunk.byteLength;
      if (bytesRead > maxBytes) {
        throw limitError;
      }
      controller.enqueue(chunk);
    },
  }));
  return new Response(boundedBody).arrayBuffer();
}

export default app;
