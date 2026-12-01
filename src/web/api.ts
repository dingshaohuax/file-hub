import type {
  ApiError,
  CreateFolderResponse,
  FilePage,
  StorageProvidersResponse,
  UploadResponse,
} from '../shared/storage';
import type { LoginResponse, SessionResponse } from '../shared/auth';
import { clearSession, getSession, getSessionSignal } from './auth-session';

export class ApiRequestError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

async function checkResponse(response: Response) {
  if (!response.ok) {
    const payload: ApiError | null = await response.json().catch(() => null);
    throw new ApiRequestError(payload?.error?.message ?? `请求失败（HTTP ${response.status}）`, payload?.error?.code);
  }
  return response;
}

async function authenticatedFetch(path: string, options?: RequestInit) {
  const url = new URL(path, window.location.href);
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) {
    throw new ApiRequestError('请求地址无效。');
  }
  const session = getSession();
  if (!session || session.expiresAt <= Date.now()) {
    if (session) clearSession(session.token);
    throw new ApiRequestError('请重新登录。', 'unauthorized');
  }

  const headers = new Headers(options?.headers);
  headers.set('Authorization', `Bearer ${session.token}`);
  const sessionSignal = getSessionSignal();
  const signal = options?.signal ? AbortSignal.any([options.signal, sessionSignal]) : sessionSignal;
  const response = await fetch(url, { ...options, headers, signal, cache: 'no-store', redirect: 'error' });
  if (response.status === 401) clearSession(session.token);
  return checkResponse(response);
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await authenticatedFetch(path, options);
  return response.json();
}

function providerPath(provider: string) {
  return `/api/providers/${encodeURIComponent(provider)}`;
}

function jsonPost(body: object): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export async function login(password: string, signal: AbortSignal): Promise<LoginResponse> {
  const response = await fetch('/api/auth/login', {
    ...jsonPost({ password }),
    signal,
    cache: 'no-store',
    redirect: 'error',
  });
  return (await checkResponse(response)).json();
}

export function validateSession(signal: AbortSignal) {
  return request<SessionResponse>('/api/auth/session', { signal });
}

export function listProviders(signal: AbortSignal) {
  return request<StorageProvidersResponse>('/api/providers', { signal });
}

export function listFiles(provider: string, signal: AbortSignal, folder?: string, cursor?: string) {
  const query = new URLSearchParams();
  if (folder) query.set('folder', folder);
  if (cursor) query.set('cursor', cursor);
  return request<FilePage>(`${providerPath(provider)}/files${query.size ? `?${query}` : ''}`, { signal });
}

export function uploadFile(provider: string, file: File, folder?: string) {
  const query = new URLSearchParams({ name: file.name });
  if (folder) query.set('folder', folder);
  return request<UploadResponse>(`${providerPath(provider)}/files?${query}`, {
    method: 'POST',
    body: file,
  });
}

export function createFolder(provider: string, name: string, folder?: string) {
  return request<CreateFolderResponse>(`${providerPath(provider)}/folders`, jsonPost({ name, folder }));
}

export function moveFile(provider: string, id: string, folder?: string) {
  return request<UploadResponse>(`${providerPath(provider)}/files/move`, jsonPost({ id, folder }));
}

export function renameFile(provider: string, id: string, name: string) {
  return request<UploadResponse>(`${providerPath(provider)}/files/rename`, jsonPost({ id, name }));
}

export async function deleteEntry(provider: string, id: string, kind: 'file' | 'folder') {
  const path = kind === 'file' ? 'files' : 'folders';
  await authenticatedFetch(`${providerPath(provider)}/${path}?${new URLSearchParams({ id })}`, { method: 'DELETE' });
}
