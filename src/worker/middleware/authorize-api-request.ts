import type { MiddlewareHandler } from 'hono';
import { guestOperationHeader, guestOperationProviders } from '../../shared/guest-operations';
import type { WorkerEnv } from '../env';
import { RequestError } from '../errors/request-error';
import { getGuestOperationsStore } from '../guest-operations-store';
import { requireSession } from './require-session';

const guestHeaderName = guestOperationHeader.toLowerCase();

export const authorizeApiRequest: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  const provider = guestOperationProviders.find((id) => c.req.path === `/api/${id}/files`);
  if (!provider) {
    return requireSession(c, next);
  }

  const method = c.req.method;
  const origin = c.req.header('Origin');
  const preflightMethod = c.req.header('Access-Control-Request-Method');
  const preflight = method === 'OPTIONS' && origin !== undefined && preflightMethod !== undefined;
  const guestWrite = (method === 'POST' || method === 'DELETE') && c.req.header(guestOperationHeader) === 'true' &&
    c.req.header('Authorization') === undefined;
  if (!preflight && !guestWrite) {
    return requireSession(c, next);
  }

  if (preflight) {
    const headers = c.req.header('Access-Control-Request-Headers')?.toLowerCase().split(',').map((header) => header.trim()) ?? [];
    if ((preflightMethod !== 'POST' && preflightMethod !== 'DELETE') || !headers.includes(guestHeaderName) ||
        headers.some((header) => header !== guestHeaderName && header !== 'content-type')) {
      throw new RequestError(403, 'guest_preflight_denied', '此跨域请求未获授权。');
    }
  }

  const { enabled } = await getGuestOperationsStore(c.env, provider).getSettings();
  if (!enabled) {
    throw new RequestError(403, 'guest_operations_disabled', '免登录操作已关闭。');
  }

  c.header('Access-Control-Allow-Origin', '*');
  if (preflight) {
    c.header('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
    c.header('Access-Control-Allow-Methods', 'POST, DELETE');
    c.header('Access-Control-Allow-Headers', `${guestOperationHeader}, Content-Type`);
    return c.body(null, 204);
  }

  c.set('guestOperation', true);
  await next();
};
