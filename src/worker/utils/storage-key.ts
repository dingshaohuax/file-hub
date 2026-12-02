import { RequestError } from '../errors/request-error';

// Keep records created by earlier versions out of the file manager.
const shareMetadataPrefix = '.file-hub-shares/';
const maxKeyBytes = 1024;
const encoder = new TextEncoder();

export function isShareMetadataKey(key: string): boolean {
  return key.startsWith(shareMetadataPrefix);
}

export function checkStorageKey(key: string) {
  if (isShareMetadataKey(key)) {
    throw new RequestError(400, 'invalid_path', '该路径由 File Hub 保留。');
  }
  if (encoder.encode(key).byteLength > maxKeyBytes) {
    throw new RequestError(400, 'invalid_path', '完整路径不能超过 1024 字节。');
  }
}

export function checkFileId(id: string) {
  if (!id || id.endsWith('/')) {
    throw new RequestError(400, 'invalid_id', '请选择有效的文件。');
  }
  checkStorageKey(id);
}
