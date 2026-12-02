import { collectFileViewerRendererPlugins, coreLiteRendererDefinitions, createRendererRegistry, resolveFileViewerRendererDefinition } from '@file-viewer/core';
import { Alert, Spin } from 'antd';
import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import type { ViewerOptions, ViewerState } from '@file-viewer/react';
import { configuredFileViewerRenderers } from 'virtual:file-viewer-renderers';
import type { StoredFile } from '../../shared/storage';

const Viewer = lazy(() => import('@file-viewer/react'));
const previewRenderers = createRendererRegistry([
  ...coreLiteRendererDefinitions,
  ...collectFileViewerRendererPlugins(configuredFileViewerRenderers).flatMap(({ definitions }) => definitions ?? []),
]);

const MAX_BUFFERED_MIB = 20;
const MAX_BUFFERED_BYTES = MAX_BUFFERED_MIB * 1024 * 1024;
const tooLarge = `文件超过 ${MAX_BUFFERED_MIB} MiB，可以下载后查看。`;
const readError = '无法读取预览，可以下载原文件查看。';
const renderError = '文件预览加载失败，可以下载原文件查看。';
const nativeImageTypes = new Set(['bmp', 'gif', 'jpeg', 'jpg', 'png', 'webp']);
const nativeAudioTypes = new Set(['aac', 'flac', 'm4a', 'mp3', 'oga', 'ogg', 'opus', 'wav']);
const nativeVideoTypes = new Set(['m4v', 'mov', 'mp4', 'ogv', 'webm']);
const textAliases = new Set(['bat', 'cmd', 'fish', 'ps1', 'text', 'zsh']);
const sourceTypes = new Set(['html', 'htm', 'm3u8']);

interface PreviewRecovery {
  refreshUrl: string;
  proxyUrl: string;
}

const viewerOptions: ViewerOptions = {
  ai: false,
  locale: 'zh-CN',
  theme: 'light',
  styleIsolation: 'shadow',
  toolbar: { download: false, exportHtml: false, print: false, theme: false },
  archive: { cache: false, maxEntryPreviewSize: MAX_BUFFERED_BYTES },
  text: { htmlView: 'source' },
  docx: {
    externalLinkPolicy: 'block',
    externalResourcePolicy: 'block',
    renderAltChunks: false,
  },
};

function LoadingPreview() {
  return <div className="preview-status" role="status"><Spin />正在加载预览…</div>;
}

function PreviewNotice({ message, danger = false }: { message: string; danger?: boolean }) {
  return <div className="preview-status"><Alert showIcon type={danger ? 'error' : 'info'} title={message} /></div>;
}

class PreviewRendererBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <PreviewNotice message={renderError} danger /> : this.props.children;
  }
}

async function readPreview(url: string, signal: AbortSignal, redirect: RequestRedirect = 'error') {
  const response = await fetch(url, {
    credentials: 'omit',
    redirect,
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal,
  });
  if (!response.ok) throw new Error(readError);
  if (Number(response.headers.get('Content-Length')) > MAX_BUFFERED_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(tooLarge);
  }

  const reader = response.body?.getReader();
  if (!reader) return new Blob();

  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BUFFERED_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error(tooLarge);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return new Blob(chunks);
}

async function readBufferedPreview(url: string, recovery: PreviewRecovery | undefined, signal: AbortSignal) {
  if (!recovery) return readPreview(url, signal);
  for (const target of [url, recovery.refreshUrl]) {
    try {
      return await readPreview(target, signal, 'follow');
    } catch (error) {
      if (signal.aborted || (error instanceof Error && (error.name === 'AbortError' || error.message === tooLarge))) throw error;
    }
  }
  return readPreview(recovery.proxyUrl, signal);
}

function blockViewerLinks(event: MouseEvent) {
  const link = event.nativeEvent.composedPath().find((element) => element instanceof HTMLAnchorElement);
  const href = link?.getAttribute('href');
  if (href && !href.startsWith('#')) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function BufferedPreview({ url, recovery, file, type }: { url: string; recovery?: PreviewRecovery; file: StoredFile; type?: string }) {
  const [source, setSource] = useState<File>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    readBufferedPreview(url, recovery, controller.signal).then((blob) => {
      if (!controller.signal.aborted) setSource(new File([blob], file.name));
    }).catch((problem: unknown) => {
      if (!controller.signal.aborted) {
        setError(problem instanceof Error && problem.message === tooLarge ? tooLarge : readError);
      }
    });
    return () => controller.abort();
  }, [url, recovery, file.name]);

  const handleViewerState = useCallback((state: ViewerState) => {
    if (state.error) setError(renderError);
  }, []);

  if (error) return <PreviewNotice message={error} danger />;
  if (!source) return <LoadingPreview />;

  return (
    <div className="preview-document" onClickCapture={blockViewerLinks} onAuxClickCapture={blockViewerLinks}>
      <PreviewRendererBoundary>
        <Suspense fallback={<LoadingPreview />}>
          <Viewer file={source} type={type} options={viewerOptions} onStateChange={handleViewerState} />
        </Suspense>
      </PreviewRendererBoundary>
    </div>
  );
}

function useNativePreview(url: string, recovery?: PreviewRecovery) {
  const [attempt, setAttempt] = useState(0);
  const urls = recovery ? [url, recovery.refreshUrl, recovery.proxyUrl] : [url];
  const onError = () => setAttempt((current) => current === attempt ? current + 1 : current);
  return { src: urls[attempt], onError };
}

function ImagePreview({ url, recovery, name }: { url: string; recovery?: PreviewRecovery; name: string }) {
  const { src, onError } = useNativePreview(url, recovery);
  if (!src) return <PreviewNotice message={renderError} danger />;

  return (
    <div className="preview-media">
      <img
        key={src}
        src={src}
        alt={name}
        referrerPolicy="no-referrer"
        style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
        onError={onError}
      />
    </div>
  );
}

function MediaPreview({ url, recovery, kind }: { url: string; recovery?: PreviewRecovery; kind: 'audio' | 'video' }) {
  const { src, onError } = useNativePreview(url, recovery);
  if (!src) return <PreviewNotice message={renderError} danger />;

  const Media = kind;
  return (
    <div className="preview-media">
      <Media
        key={src}
        aria-label={kind === 'audio' ? '音频预览' : '视频预览'}
        controls
        preload="metadata"
        src={src}
        onError={onError}
      />
    </div>
  );
}

function PreviewContent({ file, url, recovery }: { file: StoredFile; url: string; recovery?: PreviewRecovery }) {
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
  if (nativeAudioTypes.has(extension)) return <MediaPreview url={url} recovery={recovery} kind="audio" />;
  if (nativeVideoTypes.has(extension)) return <MediaPreview url={url} recovery={recovery} kind="video" />;

  const image = nativeImageTypes.has(extension);
  const renderer = resolveFileViewerRendererDefinition(previewRenderers, { filename: file.name });
  const textPreview = renderer?.id === 'markdown' || sourceTypes.has(extension) || (!renderer && textAliases.has(extension));
  if (!renderer && !image && !textPreview) {
    return <PreviewNotice message="此格式暂不支持在线预览，可以下载后查看。" />;
  }
  if (file.size > MAX_BUFFERED_BYTES) return <PreviewNotice message={tooLarge} />;
  if (file.size === 0) return <PreviewNotice message="文件为空，可以下载原文件。" />;
  if (image) return <ImagePreview url={url} recovery={recovery} name={file.name} />;
  return <BufferedPreview file={file} url={url} recovery={recovery} type={textPreview ? 'txt' : undefined} />;
}

export default function FilePreview({ file, contentUrl, recoverPan123Redirect }: {
  file: StoredFile;
  contentUrl: string;
  recoverPan123Redirect?: boolean;
}) {
  const recovery = useMemo(() => {
    if (!recoverPan123Redirect) return undefined;
    const refresh = new URL(contentUrl);
    refresh.searchParams.set('refresh', '1');
    const proxy = new URL(contentUrl);
    proxy.searchParams.set('proxy', '1');
    return { refreshUrl: refresh.href, proxyUrl: proxy.href };
  }, [contentUrl, recoverPan123Redirect]);
  return <PreviewContent key={contentUrl} file={file} url={contentUrl} recovery={recovery} />;
}
