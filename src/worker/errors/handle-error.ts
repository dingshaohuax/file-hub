import type { ErrorHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ApiError } from '../../shared/storage';
import type { WorkerEnv } from '../env';
import { RequestError } from './request-error';

export const handleError: ErrorHandler<WorkerEnv> = (error, c) => {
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
};
