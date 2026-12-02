import type { StoredFile } from '../../shared/storage';
import { RequestError } from '../errors/request-error';

export interface ByteRange {
  start: number;
  end: number;
}

export interface StoredContent {
  file: StoredFile;
  body: ReadableStream;
  contentType?: string;
  range?: ByteRange;
}

const inlineTypesByExtension: Readonly<Record<string, string>> = {
  aac: 'audio/aac',
  avif: 'image/avif',
  bmp: 'image/bmp',
  csv: 'text/csv',
  flac: 'audio/flac',
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  json: 'application/json',
  log: 'text/plain',
  m4a: 'audio/mp4',
  m4v: 'video/mp4',
  markdown: 'text/markdown',
  md: 'text/markdown',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  oga: 'audio/ogg',
  ogg: 'audio/ogg',
  ogv: 'video/ogg',
  opus: 'audio/ogg',
  pdf: 'application/pdf',
  png: 'image/png',
  text: 'text/plain',
  tsv: 'text/tab-separated-values',
  txt: 'text/plain',
  wav: 'audio/wav',
  webm: 'video/webm',
  webp: 'image/webp',
};
const inlineTypes = new Set([...Object.values(inlineTypesByExtension), 'audio/webm']);
const genericTypes = new Set(['application/octet-stream', 'binary/octet-stream', 'application/ogg']);
const mediaAliases = new Map([
  ['audio/mp3', 'audio/mpeg'],
  ['audio/vnd.wave', 'audio/wav'],
  ['audio/wave', 'audio/wav'],
  ['audio/x-flac', 'audio/flac'],
  ['audio/x-m4a', 'audio/mp4'],
  ['audio/x-wav', 'audio/wav'],
  ['video/x-m4v', 'video/mp4'],
]);

function safeInlineType(name: string, contentType?: string): string | undefined {
  const mediaType = contentType?.split(';', 1)[0].trim().toLowerCase();
  if (!mediaType || genericTypes.has(mediaType)) {
    const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
    return extension && Object.hasOwn(inlineTypesByExtension, extension) ? inlineTypesByExtension[extension] : undefined;
  }
  return inlineTypes.has(mediaType) ? mediaType : mediaAliases.get(mediaType);
}

export function resolveRange(header: string, size: number): ByteRange {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  const invalid = new RequestError(416, 'invalid_range', '请求的文件范围不可用。', {
    'Accept-Ranges': 'bytes',
    'Content-Range': `bytes */${size}`,
  });
  if (!match || size === 0 || (!match[1] && !match[2])) {
    throw invalid;
  }

  if (!match[1]) {
    const length = Number(match[2]);
    if (length === 0) throw invalid;
    return { start: Math.max(0, size - length), end: size - 1 };
  }

  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start > end) throw invalid;
  return { start, end };
}

export function fileContentResponse(content: StoredContent, download: boolean): Response {
  const { file, body, range } = content;
  const safeType = safeInlineType(file.name, content.contentType);
  const disposition = download || !safeType ? 'attachment' : 'inline';
  const filename = file.name.replace(/[\x00-\x1F\x7F]/g, '_');
  const asciiName = filename.replace(/[^\x20-\x7E]|["\\]/g, '_');
  const encodedName = encodeURIComponent(filename).replace(/['()*]/g, (char) => (
    '%' + char.charCodeAt(0).toString(16).toUpperCase()
  ));
  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Content-Disposition': `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodedName}`,
    'Content-Length': String(range ? range.end - range.start + 1 : file.size),
    'Content-Type': safeType ?? 'application/octet-stream',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  });
  if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${file.size}`);
  return new Response(body, { status: range ? 206 : 200, headers });
}
