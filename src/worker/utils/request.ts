import { RequestError } from '../errors/request-error';

export function requireSameOrigin(request: Request, operation: 'upload' | 'write' = 'write') {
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

export async function readMutationBody(request: Request): Promise<Record<string, unknown>> {
  const limitError = new RequestError(413, 'request_too_large', '请求数据超过大小上限。');
  const body = await readBoundedBody(request, 16 * 1024, limitError);
  const input = await new Response(body).json<unknown>().catch(() => null);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RequestError(400, 'invalid_request', '请求需要提供 JSON 对象。');
  }
  return input as Record<string, unknown>;
}

export async function readBoundedBody(
  request: Pick<Request, 'headers' | 'body'>, maxBytes: number, limitError: RequestError, trustContentLength = true,
) {
  const contentLength = request.headers.get('Content-Length');
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) {
      throw new RequestError(400, 'invalid_length', '上传内容长度无效。');
    }
    if (Number(contentLength) > maxBytes) {
      throw limitError;
    }
    // Cloudflare enforces the HTTP body length and R2 can consume the request stream directly.
    if (trustContentLength) return request.body;
  }
  if (!request.body) {
    return null;
  }

  // Bound the actual bytes when the length is unknown or only describes the compressed response.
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
