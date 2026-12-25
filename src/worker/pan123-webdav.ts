import { DOMParser, onErrorStopParsing } from '@xmldom/xmldom';
import type { Element } from '@xmldom/xmldom';
import type { FilePage, StorageFolder, StoredFile } from '../shared/storage';
import type { WorkerEnv } from './env';
import { RequestError } from './errors/request-error';
import type { Pan123ResourceVersion } from './pan123-share-store';
import type { StorageAdapter, UploadBody } from './storage';
import { resolveRange, type StoredContent } from './utils/file-content';
import { readBoundedBody } from './utils/request';
import { sha256 } from './utils/sha256';

const davNamespace = 'DAV:';
const davHostname = /^webdav(?:-\d+\.pd1)?\.123pan\.cn$/;
const downloadHostname = /(^|\.)(123pan\.(cn|com)|pd1\.cjjd19\.com)$/;
const redirectStatuses = [301, 302, 303, 307, 308];
const warmRedirectTimeoutMs = 8000;
export const PAN123_ROOT_NAME = 'file-hub';
const endpoint = new URL(`https://webdav.123pan.cn/webdav/${PAN123_ROOT_NAME}/`);
const properties = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/><D:getcontentlength/><D:creationdate/>
<D:getlastmodified/><D:getcontenttype/><D:getetag/></D:prop></D:propfind>`;

interface DavEntry {
  id: string;
  folder: boolean;
  properties: Map<string, Element>;
}

export interface Pan123ListedResource extends Pan123ResourceVersion {
  etag?: string;
}

function upstreamError() {
  return new RequestError(503, 'pan123_upstream_error', '123 网盘操作失败，请稍后重试。');
}

function unavailableFile() {
  return new RequestError(404, 'file_not_found', '文件不存在或已被移动。');
}

function unavailableFolder() {
  return new RequestError(404, 'folder_not_found', '文件夹不存在。');
}

function duplicateFile() {
  return new RequestError(409, 'file_exists', '已有同名文件，请重命名后重试。');
}

function duplicateFolder() {
  return new RequestError(409, 'folder_exists', '已有同名文件夹。');
}

function requireEmptyFolder(result: { entry?: DavEntry; responseCount: number }) {
  if (!result.entry?.folder) throw unavailableFolder();
  if (result.responseCount !== 1) {
    throw new RequestError(409, 'folder_not_empty', '请先清空文件夹，再删除它。');
  }
  return result.entry;
}

function checkStatus(response: Response, missing: () => RequestError, conflict = upstreamError) {
  if (response.status === 401) {
    throw new RequestError(503, 'pan123_auth_failed', '123 网盘认证失败，请检查 WebDAV 用户名和应用密码。');
  }
  if (response.status === 403) {
    throw new RequestError(403, 'pan123_permission_denied', '123 网盘拒绝了操作，请检查目录授权和账号可用额度。');
  }
  if (response.status === 404 || response.status === 410) throw missing();
  if ([405, 409, 412].includes(response.status)) throw conflict();
  if (response.status === 413) {
    throw new RequestError(413, 'file_too_large', '文件超过 123 网盘的单文件上传上限。');
  }
  throw upstreamError();
}

function validSegment(value: string) {
  return value !== '' && value !== '.' && value !== '..' && !/[\\/\x00-\x1F\x7F\uD800-\uDFFF]/u.test(value);
}

function pathSegments(id: string, folder: boolean) {
  if (folder && id === '') return [];
  const segments = (folder ? id.slice(0, -1) : id).split('/');
  if (folder !== id.endsWith('/') || !segments.every(validSegment)) {
    throw new RequestError(400, 'invalid_id', '请选择有效的文件或文件夹。');
  }
  return segments;
}

function basename(id: string) {
  return id.replace(/\/$/, '').split('/').at(-1) ?? '';
}

function parentFolder(id: string) {
  const path = id.replace(/\/$/, '');
  return path.slice(0, path.lastIndexOf('/') + 1);
}

function children(element: Element, name: string): Element[] {
  const matches: Element[] = [];
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (child.nodeType !== 1) continue;
    const candidate = child as Element;
    if (candidate.namespaceURI === davNamespace && candidate.localName === name) matches.push(candidate);
  }
  return matches;
}

function parseDav(xml: string) {
  try {
    const document = new DOMParser({ onError: onErrorStopParsing }).parseFromString(xml, 'application/xml');
    const root = document.documentElement;
    if (!document.doctype && root?.namespaceURI === davNamespace && root.localName === 'multistatus') {
      return children(root, 'response');
    }
  } catch {
    // Upstream XML errors are returned without response contents.
  }
  throw upstreamError();
}

function toFile(entry: DavEntry): StoredFile {
  const length = entry.properties.get('getcontentlength')?.textContent?.trim();
  const size = length && /^\d+$/.test(length) ? Number(length) : NaN;
  const date = ['creationdate', 'getlastmodified']
    .map((key) => Date.parse(entry.properties.get(key)?.textContent?.trim() ?? ''))
    .find(Number.isFinite);
  if (!Number.isSafeInteger(size) || date === undefined) throw upstreamError();
  return { id: entry.id, name: basename(entry.id), size, uploadedAt: new Date(date).toISOString() };
}

function strongEtag(value: string | undefined) {
  return value && /^"[\x21\x23-\x7E\x80-\xFF]*"$/.test(value) ? value : undefined;
}

function etag(entry: DavEntry) {
  return strongEtag(entry.properties.get('getetag')?.textContent?.trim());
}

function shareRevision(entry: DavEntry, file = toFile(entry)) {
  const modifiedAt = entry.properties.get('getlastmodified')?.textContent?.trim();
  return sha256(JSON.stringify([file.size, file.uploadedAt, modifiedAt, etag(entry)]));
}

async function resourceVersion(entry: DavEntry, file = toFile(entry)): Promise<Pan123ListedResource> {
  const tag = etag(entry);
  return { id: file.id, size: file.size, revision: await shareRevision(entry, file), ...(tag && { etag: tag }) };
}

export class Pan123WebDav implements StorageAdapter {
  readonly maxUploadBytes = 50 * 1024 * 1024;
  private readonly endpoint: URL;
  private readonly authorization: string;

  constructor(endpoint: URL, username: string, password: string) {
    this.endpoint = new URL(endpoint);
    if (!this.endpoint.pathname.endsWith('/')) this.endpoint.pathname += '/';
    const credentials = new TextEncoder().encode(`${username}:${password}`);
    this.authorization = 'Basic ' + btoa(String.fromCharCode(...credentials));
  }

  async list(folder: string): Promise<FilePage> {
    return (await this.listWithResources(folder)).page;
  }

  async listWithResources(folder: string): Promise<{ page: FilePage; resources: Pan123ListedResource[]; complete: boolean }> {
    const { entry, members, responseCount } = await this.propfind(folder, true, 1);
    if (!entry || !entry.folder) throw unavailableFolder();
    const files: StoredFile[] = [];
    const folders: StorageFolder[] = [];
    const resources: Array<Promise<Pan123ListedResource>> = [];
    for (const member of members) {
      if (member.folder) {
        folders.push({ id: member.id, name: basename(member.id) });
      } else {
        const file = toFile(member);
        files.push(file);
        resources.push(resourceVersion(member, file));
      }
    }
    return {
      page: { files, ...(folders.length && { folders }) },
      resources: await Promise.all(resources),
      complete: responseCount === members.length + 1,
    };
  }

  async createFile(
    folder: string, name: string, body: UploadBody, contentType?: string, contentLength?: number,
    onCommitted?: (id: string) => Promise<void>,
  ) {
    const id = folder + name;
    const url = this.url(id, false);
    await this.requireFolder(folder);
    if ((await this.propfind(id, false, 0)).entry) return null;

    const headers = new Headers({ 'If-None-Match': '*', 'Content-Type': contentType ?? 'application/octet-stream' });
    let uploadBody: UploadBody = body ?? new ArrayBuffer(0);
    let pipe: Promise<void> | undefined;
    const upload = new AbortController();
    if (uploadBody instanceof ReadableStream && contentLength !== undefined) {
      const stream = new FixedLengthStream(contentLength);
      pipe = uploadBody.pipeTo(stream.writable, { signal: upload.signal });
      void pipe.catch(() => undefined);
      uploadBody = stream.readable;
    }

    try {
      const response = await this.request(url, { method: 'PUT', headers, body: uploadBody });
      await response.body?.cancel();
      if (response.status === 412) return null;
      if (response.status !== 200 && response.status !== 201 && response.status !== 204) {
        checkStatus(response, unavailableFolder, duplicateFile);
      }
      await pipe;
    } finally {
      upload.abort();
    }
    await onCommitted?.(id);
    const entry = await this.requireFile(id);
    const file = toFile(entry);
    return { ...file, resource: await resourceVersion(entry, file) };
  }

  async createFolder(folder: string, name: string): Promise<StorageFolder> {
    const id = folder + name + '/';
    const url = this.url(id, true);
    await this.requireFolder(folder);
    if ((await this.propfind(id, true, 0)).entry) throw duplicateFolder();
    const response = await this.request(url, { method: 'MKCOL', headers: { 'If-None-Match': '*' } });
    await response.body?.cancel();
    if (response.status !== 201) checkStatus(response, unavailableFolder, duplicateFolder);
    return { id, name };
  }

  moveFile(id: string, folder: string): Promise<StoredFile> {
    return this.relocateFile(id, folder, basename(id));
  }

  renameFile(id: string, name: string): Promise<StoredFile> {
    return this.relocateFile(id, parentFolder(id), name);
  }

  async getShareRevision(id: string) {
    return shareRevision(await this.requireFile(id));
  }

  async getResourceVersion(id: string) {
    const { entry } = await this.propfind(id, false, 0);
    return entry && !entry.folder ? resourceVersion(entry) : undefined;
  }

  async getDownloadRedirect(id: string, rangeHeader?: string) {
    if (!rangeHeader) return this.downloadRedirect(id);

    const entry = await this.requireFile(id);
    const range = resolveRange(rangeHeader, toFile(entry).size);
    const headers = new Headers({ Range: `bytes=${range.start}-${range.end}` });
    const tag = etag(entry);
    if (tag) headers.set('If-Match', tag);
    return this.downloadRedirect(entry.id, headers);
  }

  async getListedRedirect(file: Pick<Pan123ListedResource, 'id' | 'revision' | 'etag'>): Promise<string | undefined> {
    const signal = AbortSignal.timeout(warmRedirectTimeoutMs);
    const tag = strongEtag(file.etag);
    if (tag) return this.downloadRedirect(file.id, { 'If-Match': tag }, signal);

    const { url } = await this.getVerifiedRedirect(file.id, undefined, file.revision, signal);
    return url;
  }

  async openShareLink(id: string, revision: string) {
    const { file, url } = await this.getVerifiedRedirect(id, undefined, revision);
    if (url) return { file, url };
    throw new RequestError(503, 'pan123_share_unavailable', '123 网盘暂未返回此文件的下载地址。');
  }

  async getVerifiedRedirect(id: string, rangeHeader?: string, revision?: string, signal?: AbortSignal) {
    const entry = await this.requireFile(id, signal);
    const file = await resourceVersion(entry);
    if (revision !== undefined && file.revision !== revision) {
      throw new RequestError(403, 'share_file_changed', '文件已变更，需要分享者重新分享。');
    }
    if (rangeHeader) resolveRange(rangeHeader, file.size);
    const tag = etag(entry);
    const url = await this.downloadRedirect(entry.id, tag ? { 'If-Match': tag } : undefined, signal);
    return { file, url };
  }

  private async downloadRedirect(id: string, headers?: HeadersInit, signal?: AbortSignal) {
    const url = this.url(id, false);
    const response = await this.request(url, { headers, signal });
    if (redirectStatuses.includes(response.status)) {
      const target = await this.readRedirect(response, url);
      if (!davHostname.test(target.hostname)) return target.href;
    } else {
      await response.body?.cancel();
      if (!response.ok) checkStatus(response, unavailableFile);
    }
  }

  async openFile(id: string, rangeHeader?: string): Promise<StoredContent> {
    const entry = await this.requireFile(id);
    const file = toFile(entry);
    const range = rangeHeader ? resolveRange(rangeHeader, file.size) : undefined;
    const headers = new Headers({ 'Accept-Encoding': 'identity' });
    if (range) headers.set('Range', `bytes=${range.start}-${range.end}`);

    let url = this.url(id, false);
    let response = await this.request(url, { headers });
    for (let hop = 0; hop < 3 && redirectStatuses.includes(response.status); hop++) {
      url = await this.readRedirect(response, url);
      response = await this.request(url, { headers }, false);
    }

    const expectedRange = range && `bytes ${range.start}-${range.end}/${file.size}`;
    const expectedLength = range ? range.end - range.start + 1 : file.size;
    const actualLength = response.headers.get('Content-Length');
    if (response.status !== (range ? 206 : 200) ||
        (range && response.headers.get('Content-Range') !== expectedRange) ||
        (actualLength !== null && actualLength !== String(expectedLength)) ||
        (!response.body && expectedLength > 0)) {
      await response.body?.cancel();
      checkStatus(response, unavailableFile);
    }

    return {
      file,
      body: response.body ?? new Blob().stream(),
      contentType: entry.properties.get('getcontenttype')?.textContent?.trim() || response.headers.get('Content-Type') || undefined,
      range,
    };
  }

  async deleteFile(id: string): Promise<void> {
    const { entry } = await this.propfind(id, false, 0);
    if (!entry) return;
    if (entry.folder) throw unavailableFile();
    await this.remove(id, false, etag(entry));
  }

  async deleteFolder(id: string): Promise<void> {
    if (!id) throw new RequestError(400, 'invalid_id', '请选择要删除的文件夹。');
    const entry = requireEmptyFolder(await this.propfind(id, true, 1));
    const staged = `${parentFolder(id)}File Hub 删除 ${crypto.randomUUID()}/`;
    const incomplete = () => new RequestError(409, 'folder_delete_incomplete',
      `删除结果未确认，请刷新列表并检查原文件夹和「${basename(staged)}」。`);
    try {
      await this.moveResource(id, staged, true, etag(entry));
    } catch (error) {
      if (!(error instanceof RequestError) || error.code !== 'pan123_upstream_error') throw error;
      const current = await this.propfind(staged, true, 0).catch(() => { throw incomplete(); });
      if (!current.entry?.folder) throw error;
    }

    // A collection DELETE is recursive. Move away from the original path and re-check for concurrent uploads.
    try {
      const current = requireEmptyFolder(await this.propfind(staged, true, 1));
      await this.remove(staged, true, etag(current));
    } catch (error) {
      try {
        await this.moveResource(staged, id, true);
      } catch {
        throw incomplete();
      }
      throw error;
    }
  }

  private async relocateFile(id: string, folder: string, name: string): Promise<StoredFile> {
    const destinationId = folder + name;
    const entry = await this.requireFile(id);
    const file = toFile(entry);
    if (id === destinationId) return file;
    await this.requireFolder(folder);
    if ((await this.propfind(destinationId, false, 0)).entry) throw duplicateFile();
    await this.moveResource(id, destinationId, false, etag(entry));
    return { ...file, id: destinationId, name };
  }

  private async moveResource(id: string, destinationId: string, folder: boolean, tag?: string) {
    const source = this.url(id, folder);
    const destination = this.url(destinationId, folder);
    const headers = new Headers({ Destination: destination.href, Overwrite: 'F' });
    if (tag) headers.set('If-Match', tag);
    const response = await this.request(source, { method: 'MOVE', headers });
    await response.body?.cancel();
    if (response.status !== 201 && response.status !== 204) {
      checkStatus(response, folder ? unavailableFolder : unavailableFile, folder ? duplicateFolder : duplicateFile);
    }
  }

  private async remove(id: string, folder: boolean, tag?: string) {
    const response = await this.request(this.url(id, folder), {
      method: 'DELETE', headers: tag ? { 'If-Match': tag } : undefined,
    });
    await response.body?.cancel();
    if ([200, 204, 404, 410].includes(response.status)) return;
    if (response.status === 412) {
      throw new RequestError(409, 'file_changed', '项目发生变化，请刷新后重试。');
    }
    checkStatus(response, folder ? unavailableFolder : unavailableFile);
  }

  private async requireFile(id: string, signal?: AbortSignal) {
    const { entry } = await this.propfind(id, false, 0, signal);
    if (!entry || entry.folder) throw unavailableFile();
    return entry;
  }

  private async requireFolder(id: string) {
    const { entry } = await this.propfind(id, true, 0);
    if (!entry || !entry.folder) throw unavailableFolder();
  }

  private url(id: string, folder: boolean) {
    const encoded = pathSegments(id, folder).map(encodeURIComponent).join('/');
    return new URL(this.endpoint.href + encoded + (folder && id ? '/' : ''));
  }

  private readEntry(element: Element, requestUrl: URL): DavEntry | undefined {
    const href = children(element, 'href')[0]?.textContent?.trim();
    if (!href) return;

    const properties = new Map<string, Element>();
    for (const propstat of children(element, 'propstat')) {
      const status = children(propstat, 'status')[0]?.textContent ?? '';
      if (!/^HTTP\/\S+\s+2\d\d(?:\s|$)/.test(status.trim())) continue;
      for (const prop of children(propstat, 'prop')) {
        for (let child = prop.firstChild; child; child = child.nextSibling) {
          if (child.nodeType !== 1) continue;
          const property = child as Element;
          if (property.namespaceURI === davNamespace && property.localName) properties.set(property.localName, property);
        }
      }
    }
    const resourceType = properties.get('resourcetype');
    if (!resourceType) return;

    const folder = children(resourceType, 'collection').length > 0;
    try {
      const url = new URL(href, requestUrl);
      if (url.origin !== this.endpoint.origin || url.search || url.hash || url.username || url.password) return;
      if (url.pathname === this.endpoint.pathname.slice(0, -1)) return { id: '', folder, properties };
      if (!url.pathname.startsWith(this.endpoint.pathname)) return;
      const relative = url.pathname.slice(this.endpoint.pathname.length).replace(/\/$/, '');
      const segments = relative ? relative.split('/').map(decodeURIComponent) : [];
      if (!segments.every(validSegment)) return;
      return { id: segments.join('/') + (folder && relative ? '/' : ''), folder, properties };
    } catch {
      return;
    }
  }

  private async propfind(id: string, folder: boolean, depth: 0 | 1, signal?: AbortSignal) {
    const url = this.url(id, folder);
    const response = await this.request(url, {
      method: 'PROPFIND',
      headers: { Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8' },
      body: properties,
      signal,
    });
    if (response.status !== 207) {
      await response.body?.cancel();
      if (response.status === 404 || response.status === 410) return { entry: undefined, members: [], responseCount: 0 };
      checkStatus(response, folder ? unavailableFolder : unavailableFile);
    }

    const body = await readBoundedBody(response, 8 * 1024 * 1024, upstreamError(), false);
    const elements = parseDav(await new Response(body).text());
    const members = new Map<string, DavEntry>();
    let entry: DavEntry | undefined;
    for (const element of elements) {
      const item = this.readEntry(element, url);
      if (!item) continue;
      if (item.id.replace(/\/$/, '') === id.replace(/\/$/, '')) {
        entry = item;
      } else if (depth === 1 && parentFolder(item.id) === id) {
        members.set(item.id, item);
      }
    }
    // A 207 without readable target properties does not confirm that the resource is missing.
    if (!entry) throw upstreamError();
    return { entry, members: [...members.values()], responseCount: elements.length };
  }

  private async request(url: URL, init: RequestInit, authenticated = true) {
    const headers = new Headers(init.headers);
    if (authenticated) headers.set('Authorization', this.authorization);
    try {
      return await fetch(url, { ...init, headers, redirect: 'manual' });
    } catch {
      throw upstreamError();
    }
  }

  private async readRedirect(response: Response, current: URL) {
    const location = response.headers.get('Location');
    await response.body?.cancel();
    const next = location ? URL.parse(location, current) : null;
    if (!next || next.protocol !== 'https:' || next.username || next.password || next.port ||
        !downloadHostname.test(next.hostname) ||
        (davHostname.test(next.hostname) && !next.pathname.startsWith(this.endpoint.pathname))) {
      throw upstreamError();
    }
    return next;
  }
}

export function createPan123Storage(env: WorkerEnv['Bindings']) {
  const { PAN123_WEBDAV_USERNAME: user, PAN123_WEBDAV_PASSWORD: password } = env;
  const username = user?.trim();
  if (!username || username.includes(':') || !password) return;
  return new Pan123WebDav(endpoint, username, password);
}
