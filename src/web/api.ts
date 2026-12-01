import type {
  ApiError,
  CreateFolderResponse,
  FilePage,
  StorageProvidersResponse,
  UploadResponse,
} from '../shared/storage';

export class ApiRequestError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

async function fetchApi(path: string, options?: RequestInit) {
  const response = await fetch(path, options);
  if (!response.ok) {
    const payload: ApiError | null = await response.json().catch(() => null);
    throw new ApiRequestError(payload?.error?.message ?? `请求失败（HTTP ${response.status}）`, payload?.error?.code);
  }
  return response;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetchApi(path, options);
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

export function fileContentUrl(provider: string, id: string, download = false) {
  const query = new URLSearchParams({ id });
  if (download) query.set('download', '1');
  return `${providerPath(provider)}/files/content?${query}`;
}

export async function deleteEntry(provider: string, id: string, kind: 'file' | 'folder') {
  const path = kind === 'file' ? 'files' : 'folders';
  await fetchApi(`${providerPath(provider)}/${path}?${new URLSearchParams({ id })}`, { method: 'DELETE' });
}
