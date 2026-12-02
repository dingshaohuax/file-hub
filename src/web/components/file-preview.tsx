import { Alert, Spin } from 'antd';
import { Component, lazy, Suspense, useCallback, useEffect, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import type { ViewerOptions, ViewerState } from '@file-viewer/react';
import type { StoredFile } from '../../shared/storage';

const DocumentViewer = lazy(async () => {
  const [viewer] = await Promise.all([
    import('@file-viewer/react'),
    import('virtual:file-viewer-renderers'),
  ]);
  return { default: viewer.default };
});

const MAX_BUFFERED_MIB = 20;
const MAX_BUFFERED_BYTES = MAX_BUFFERED_MIB * 1024 * 1024;
const tooLarge = `文件超过 ${MAX_BUFFERED_MIB} MiB，可以下载后查看。`;
const readError = '无法读取预览，可以下载原文件查看。';
const renderError = '文件预览加载失败，可以下载原文件查看。';
const imageTypes = new Set(['bmp', 'gif', 'jpeg', 'jpg', 'png', 'webp']);
const documentTypes = new Set(['csv', 'docx', 'json', 'pdf', 'pptx', 'tsv', 'txt', 'xlsx']);
const plainTextTypes = new Set(['log', 'md', 'markdown', 'text']);
const audioTypes = new Set(['aac', 'flac', 'm4a', 'mp3', 'oga', 'ogg', 'opus', 'wav']);
const videoTypes = new Set(['m4v', 'mov', 'mp4', 'ogv', 'webm']);

const viewerOptions: ViewerOptions = {
  ai: false,
  locale: 'zh-CN',
  theme: 'light',
  styleIsolation: 'shadow',
  toolbar: { download: false, exportHtml: false, print: false, theme: false },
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

async function readPreview(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal,
  });
  if (!response.ok) throw new Error(readError);
  if (Number(response.headers.get('Content-Length')) > MAX_BUFFERED_BYTES) {
    await response.body?.cancel();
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
        await reader.cancel();
        throw new Error(tooLarge);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return new Blob(chunks);
}

function blockViewerLinks(event: MouseEvent) {
  const link = event.nativeEvent.composedPath().find((element) => element instanceof HTMLAnchorElement);
  const href = link?.getAttribute('href');
  if (href && !href.startsWith('#')) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function BufferedPreview({ url, file, extension }: { url: string; file: StoredFile; extension: string }) {
  const [source, setSource] = useState<File>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    readPreview(url, controller.signal).then((blob) => {
      if (!controller.signal.aborted) setSource(new File([blob], file.name));
    }).catch((problem: unknown) => {
      if (!controller.signal.aborted) {
        setError(problem instanceof Error && problem.message === tooLarge ? tooLarge : readError);
      }
    });
    return () => controller.abort();
  }, [url, file.name]);

  const handleViewerState = useCallback((state: ViewerState) => {
    if (state.error) setError(renderError);
  }, []);

  if (error) return <PreviewNotice message={error} danger />;
  if (!source) return <LoadingPreview />;

  return (
    <div className="preview-document" onClickCapture={blockViewerLinks} onAuxClickCapture={blockViewerLinks}>
      <PreviewRendererBoundary>
        <Suspense fallback={<LoadingPreview />}>
          <DocumentViewer file={source} type={extension} options={viewerOptions} onStateChange={handleViewerState} />
        </Suspense>
      </PreviewRendererBoundary>
    </div>
  );
}

function ImagePreview({ url, name }: { url: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <PreviewNotice message={renderError} danger />;

  return (
    <div className="preview-media">
      <img
        src={url}
        alt={name}
        referrerPolicy="no-referrer"
        style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
        onError={() => setFailed(true)}
      />
    </div>
  );
}

function MediaPreview({ url, kind }: { url: string; kind: 'audio' | 'video' }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <PreviewNotice message={renderError} danger />;

  const Media = kind;
  return (
    <div className="preview-media">
      <Media
        aria-label={kind === 'audio' ? '音频预览' : '视频预览'}
        controls
        preload="metadata"
        src={url}
        onError={() => setFailed(true)}
      />
    </div>
  );
}

function PreviewContent({ file, url }: { file: StoredFile; url: string }) {
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
  if (audioTypes.has(extension)) return <MediaPreview url={url} kind="audio" />;
  if (videoTypes.has(extension)) return <MediaPreview url={url} kind="video" />;

  const image = imageTypes.has(extension);
  if (image || plainTextTypes.has(extension) || documentTypes.has(extension)) {
    if (file.size > MAX_BUFFERED_BYTES) return <PreviewNotice message={tooLarge} />;
    if (file.size === 0) return <PreviewNotice message="文件为空，可以下载原文件。" />;
    if (image) return <ImagePreview url={url} name={file.name} />;
    const renderType = plainTextTypes.has(extension) ? 'txt' : extension;
    return <BufferedPreview file={file} url={url} extension={renderType} />;
  }

  return <PreviewNotice message="此格式支持下载后查看。" />;
}

export default function FilePreview({ file, contentUrl }: {
  file: StoredFile;
  contentUrl: string;
}) {
  return <PreviewContent key={contentUrl} file={file} url={contentUrl} />;
}
