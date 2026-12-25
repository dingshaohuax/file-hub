import type { FilePage, StorageFolder, StoredFile } from '../shared/storage';
import type { WorkerEnv } from './env';
import { RequestError } from './errors/request-error';
import { createPan123Storage, PAN123_ROOT_NAME, type Pan123ListedResource } from './pan123-webdav';
import { resolveRange, type StoredContent } from './utils/file-content';
import { checkFileId, checkStorageKey, isShareMetadataKey } from './utils/storage-key';

export type UploadBody = ReadableStream<Uint8Array> | ArrayBuffer | null;

export interface StorageAdapter {
  maxUploadBytes: number;
  list(folder: string, cursor?: string): Promise<FilePage>;
  createFile(
    folder: string, name: string, body: UploadBody, contentType?: string, contentLength?: number,
    onCommitted?: (id: string) => Promise<void>,
  ): Promise<(StoredFile & { resource?: Pan123ListedResource }) | null>;
  createFolder(folder: string, name: string): Promise<StorageFolder>;
  moveFile(id: string, folder: string): Promise<StoredFile>;
  renameFile(id: string, name: string): Promise<StoredFile>;
  openFile(id: string, rangeHeader?: string): Promise<StoredContent>;
  deleteFile(id: string): Promise<void>;
  deleteFolder(id: string): Promise<void>;
}

interface StorageProvider {
  id: string;
  name: string;
  adapter?: StorageAdapter;
  privateContent?: boolean;
  rootName?: string;
}

const R2_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const R2_LIST_PAGE_SIZE = 50;

function basename(key: string): string {
  return key.slice(key.lastIndexOf('/') + 1);
}

function toFile(object: R2Object): StoredFile {
  return {
    id: object.key,
    name: basename(object.key),
    size: object.size,
    uploadedAt: object.uploaded.toISOString(),
  };
}

function toFolder(id: string): StorageFolder {
  return { id, name: basename(id.slice(0, -1)) || '/' };
}

function checkFolderId(id: string) {
  if (id && !id.endsWith('/')) {
    throw new RequestError(400, 'invalid_id', '请选择有效的文件夹。');
  }
  checkStorageKey(id);
}

function missingFile() {
  return new RequestError(404, 'file_not_found', '文件不存在或已被移动。');
}

function missingFolder() {
  return new RequestError(404, 'folder_not_found', '文件夹不存在。');
}

function createOnly() {
  return new Headers({ 'If-None-Match': '*' });
}

class R2Storage implements StorageAdapter {
  readonly maxUploadBytes = R2_MAX_UPLOAD_BYTES;

  constructor(private readonly bucket: R2Bucket) {}

  async list(folder: string, cursor?: string): Promise<FilePage> {
    checkFolderId(folder);
    const result = await this.bucket.list({
      prefix: folder, delimiter: '/', limit: R2_LIST_PAGE_SIZE, cursor,
    });
    if (folder && !cursor && !result.objects.length && !result.delimitedPrefixes.length) {
      throw missingFolder();
    }
    const files = result.objects.filter(({ key }) => !key.endsWith('/') && !isShareMetadataKey(key)).map(toFile);
    const folders = result.delimitedPrefixes
      .map((prefix) => prefix.endsWith('/') ? prefix : `${prefix}/`)
      .filter((prefix) => !isShareMetadataKey(prefix))
      .map(toFolder);
    return {
      files,
      ...(folders.length > 0 && { folders }),
      ...(result.truncated && { cursor: result.cursor }),
    };
  }

  async createFile(folder: string, name: string, body: UploadBody, contentType?: string): Promise<StoredFile | null> {
    const key = `${folder}${name}`;
    checkStorageKey(key);
    await this.requireFolder(folder);
    const object = await this.bucket.put(key, body, {
      onlyIf: createOnly(),
      httpMetadata: contentType ? { contentType } : undefined,
    });
    return object ? toFile(object) : null;
  }

  async createFolder(folder: string, name: string): Promise<StorageFolder> {
    const key = `${folder}${name}/`;
    checkStorageKey(key);
    await this.requireFolder(folder);

    const existing = await this.bucket.list({ prefix: key, limit: 1 });
    const marker = existing.objects.length ? null : await this.bucket.put(key, null, { onlyIf: createOnly() });
    if (!marker) {
      throw new RequestError(409, 'folder_exists', '已有同名文件夹。');
    }
    return toFolder(key);
  }

  async moveFile(id: string, folder: string): Promise<StoredFile> {
    checkFileId(id);
    const destination = `${folder}${basename(id)}`;
    checkStorageKey(destination);
    await this.requireFolder(folder);
    return this.relocateFile(id, destination, 'move');
  }

  async renameFile(id: string, name: string): Promise<StoredFile> {
    checkFileId(id);
    const destination = `${id.slice(0, id.lastIndexOf('/') + 1)}${name}`;
    checkStorageKey(destination);
    return this.relocateFile(id, destination, 'rename');
  }

  private async relocateFile(id: string, destination: string, operation: 'move' | 'rename'): Promise<StoredFile> {
    if (id === destination) {
      const file = await this.bucket.head(id);
      if (!file) throw missingFile();
      return toFile(file);
    }

    const source = await this.bucket.get(id);
    if (!source) throw missingFile();
    const copy = await this.bucket.put(destination, source.body, {
      onlyIf: createOnly(),
      httpMetadata: source.httpMetadata,
      customMetadata: source.customMetadata,
      storageClass: source.storageClass,
    });
    if (!copy) {
      const folder = operation === 'rename' ? '当前文件夹' : '目标文件夹';
      throw new RequestError(409, 'file_exists', `${folder}已有同名文件。`);
    }

    // R2 only supports conditional reads and writes. Re-check before the unconditional delete.
    const recovery = operation === 'rename' ? '请刷新后检查当前文件夹。' : '请刷新后检查两个文件夹。';
    try {
      const current = await this.bucket.head(id);
      if (current?.version !== source.version) {
        throw new RequestError(409, 'move_incomplete', `文件已复制，但原文件状态有变化。${recovery}`);
      }
      await this.bucket.delete(id);
    } catch (error) {
      if (error instanceof RequestError) throw error;
      throw new RequestError(500, 'move_incomplete', `文件已复制，但清理原文件失败。${recovery}`);
    }
    return toFile(copy);
  }

  async openFile(id: string, rangeHeader?: string): Promise<StoredContent> {
    checkFileId(id);
    if (!rangeHeader) {
      const object = await this.bucket.get(id);
      if (!object) throw missingFile();
      return { file: toFile(object), body: object.body, contentType: object.httpMetadata?.contentType };
    }

    const metadata = await this.bucket.head(id);
    if (!metadata) throw missingFile();
    const range = resolveRange(rangeHeader, metadata.size);
    const object = await this.bucket.get(id, {
      onlyIf: { etagMatches: metadata.etag },
      range: { offset: range.start, length: range.end - range.start + 1 },
    });
    if (!object) throw missingFile();
    if (!('body' in object)) {
      throw new RequestError(409, 'file_changed', '文件发生变化，请刷新后重试。');
    }
    return { file: toFile(object), body: object.body, contentType: object.httpMetadata?.contentType, range };
  }

  async deleteFile(id: string): Promise<void> {
    checkFileId(id);
    await this.bucket.delete(id);
  }

  async deleteFolder(id: string): Promise<void> {
    checkFolderId(id);
    if (!id) throw new RequestError(400, 'invalid_id', '请选择要删除的文件夹。');
    const { objects, truncated } = await this.bucket.list({ prefix: id, limit: 2 });
    if (truncated || objects.some(({ key, size }) => key !== id || size !== 0)) {
      throw new RequestError(409, 'folder_not_empty', '请先清空文件夹，再删除它。');
    }
    await this.bucket.delete(id);
  }

  private async requireFolder(id: string): Promise<void> {
    checkFolderId(id);
    if (!id) return;
    const existing = await this.bucket.list({ prefix: id, limit: 1 });
    if (existing.objects.length === 0) throw missingFolder();
  }
}

export function getStorageProviders(env: WorkerEnv['Bindings']): StorageProvider[] {
  return [
    { id: 'r2', name: 'Cloudflare R2', adapter: env.FILES ? new R2Storage(env.FILES) : undefined },
    { id: '123pan', name: '123 网盘', adapter: createPan123Storage(env), privateContent: true, rootName: PAN123_ROOT_NAME },
  ];
}
