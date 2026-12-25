import type {
  ApiError,
  CreateFolderResponse,
  FilePage,
  StorageProvidersResponse,
  UploadResponse,
} from '../shared/storage';
import type { LoginResponse, SessionResponse } from '../shared/auth';
import type { GuestOperationsSettings } from '../shared/guest-operations';
import type { Pan123SyncMode, Pan123SyncPoll, Pan123SyncSettings } from '../shared/pan123-sync';
import { isPan123PagePath, pan123SharePath } from '../shared/paths';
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
  return `/api/${encodeURIComponent(provider)}`;
}

function jsonRequest(body: object, method: 'POST' | 'PUT' = 'POST'): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export async function login(password: string, signal: AbortSignal): Promise<LoginResponse> {
  const response = await fetch('/api/login', {
    ...jsonRequest({ password }),
    signal,
    cache: 'no-store',
    redirect: 'error',
  });
  return (await checkResponse(response)).json();
}

export function validateSession(signal: AbortSignal) {
  return request<SessionResponse>('/api/auth/session', { signal });
}

export function getGuestOperationsSettings(provider: string, signal: AbortSignal) {
  return request<GuestOperationsSettings>(`${providerPath(provider)}/settings/guest-operations`, { signal });
}

export function updateGuestOperationsSettings(provider: string, settings: GuestOperationsSettings, signal: AbortSignal) {
  return request<GuestOperationsSettings>(`${providerPath(provider)}/settings/guest-operations`, { ...jsonRequest(settings, 'PUT'), signal });
}

const pan123SyncPath = '/api/123pan/settings/sync';

export function getPan123SyncState(signal: AbortSignal) {
  return request<Pan123SyncSettings>(pan123SyncPath, { signal });
}

export function pollPan123Sync(signal: AbortSignal) {
  return request<Pan123SyncPoll>(`${pan123SyncPath}?poll=1`, { signal });
}

export function updatePan123Sync(enabled: boolean, signal: AbortSignal) {
  return request<Pan123SyncSettings>(pan123SyncPath, { ...jsonRequest({ enabled }, 'PUT'), signal });
}

export function runPan123Sync(signal: AbortSignal, mode: Pan123SyncMode = 'full') {
  const path = mode === 'incremental' ? `${pan123SyncPath}?mode=incremental` : pan123SyncPath;
  return request<Pan123SyncSettings>(path, { method: 'POST', signal });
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

export async function getPrivateContentUrl(provider: string, id: string, signal: AbortSignal) {
  const query = new URLSearchParams({ id });
  const response = await request<{ url?: unknown } | null>(`${providerPath(provider)}/files/content-link?${query}`, { signal });
  const path = response?.url;
  if (typeof path === 'string' && path.startsWith('/private-content/')) {
    const url = new URL(path, window.location.origin);
    if (url.origin === window.location.origin && url.pathname.startsWith('/private-content/')) return url;
  }
  throw new ApiRequestError('文件访问链接无效。');
}

export async function createPan123ShareLink(id: string, signal: AbortSignal) {
  const response = await request<{ url?: unknown } | null>(
    '/api/123pan/files/share-link', { ...jsonRequest({ id }), signal },
  );
  const path = pan123SharePath(id);
  if (response?.url === path && !isPan123PagePath(path)) {
    const url = new URL(path, window.location.origin);
    if (url.origin === window.location.origin && url.pathname === path) return { url };
  }
  throw new ApiRequestError('分享直链无效，请重试。');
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
  return request<CreateFolderResponse>(`${providerPath(provider)}/folders`, jsonRequest({ name, folder }));
}

export function moveFile(provider: string, id: string, folder?: string) {
  return request<UploadResponse>(`${providerPath(provider)}/files/move`, jsonRequest({ id, folder }));
}

export function renameFile(provider: string, id: string, name: string) {
  return request<UploadResponse>(`${providerPath(provider)}/files/rename`, jsonRequest({ id, name }));
}

export async function deleteEntry(provider: string, id: string, kind: 'file' | 'folder') {
  const path = kind === 'file' ? 'files' : 'folders';
  await authenticatedFetch(`${providerPath(provider)}/${path}?${new URLSearchParams({ id })}`, { method: 'DELETE' });
}
