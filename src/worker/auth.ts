import { sign, verify } from 'hono/jwt';
import { timingSafeEqual } from 'hono/utils/buffer';
import type { LoginResponse } from '../shared/auth';
import { RequestError } from './errors';

export interface AuthBindings {
  FILE_HUB_PASSWORD?: string;
  FILE_HUB_SESSION_SECRET?: string;
}

const issuer = 'file-hub';
const sessionDurationSeconds = 24 * 60 * 60;

function requireAuthConfig(env: AuthBindings) {
  const { FILE_HUB_PASSWORD: password, FILE_HUB_SESSION_SECRET: sessionSecret } = env;
  if (!password || !sessionSecret || sessionSecret === password) {
    throw new RequestError(503, 'auth_unconfigured', '文件管理服务尚未配置登录凭据。');
  }
  return { password, sessionSecret };
}

export async function createSession(input: unknown, env: AuthBindings): Promise<LoginResponse> {
  const { password, sessionSecret } = requireAuthConfig(env);
  if (typeof input !== 'string' || !await timingSafeEqual(input, password)) {
    throw new RequestError(401, 'unauthorized', '口令错误，请重试。');
  }

  const exp = Math.floor(Date.now() / 1000) + sessionDurationSeconds;
  const token = await sign({ iss: issuer, exp, jti: crypto.randomUUID() }, sessionSecret, 'HS256');
  return { token, expiresAt: exp * 1000 };
}

export async function verifySession(authorization: string | undefined, env: AuthBindings): Promise<number> {
  const { sessionSecret } = requireAuthConfig(env);
  const token = /^Bearer +([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(authorization ?? '')?.[1];
  const payload = token ? await verify(token, sessionSecret, { alg: 'HS256', iss: issuer }).catch(() => undefined) : undefined;
  if (typeof payload?.exp !== 'number') {
    throw new RequestError(401, 'unauthorized', '请登录后继续。', {
      'WWW-Authenticate': 'Bearer realm="File Hub"',
    });
  }
  return payload.exp * 1000;
}
