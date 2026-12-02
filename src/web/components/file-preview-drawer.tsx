import { DownloadOutlined } from '@ant-design/icons';
import { Alert, Button, Drawer, Spin } from 'antd';
import { Component, lazy, Suspense, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { StoredFile } from '../../shared/storage';
import { getPrivateContentUrl } from '../api';
import { getSessionSignal } from '../auth-session';
import { errorMessage } from '../utils/error-message';
import './file-preview.css';

const FilePreview = lazy(() => import('./file-preview'));
const loadingPreview = <div className="preview-status" role="status"><Spin />正在加载预览…</div>;

class PreviewErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return <div className="preview-status"><Alert showIcon type="error" title="暂时无法打开预览。" /></div>;
    }
    return this.props.children;
  }
}

export function FilePreviewDrawer({ file, contentUrl, privateProvider, onDownload, downloading, onClose }: {
  file: StoredFile;
  contentUrl?: string;
  privateProvider?: string;
  onDownload?: () => void;
  downloading?: boolean;
  onClose: () => void;
}) {
  const [privateContent, setPrivateContent] = useState<{ url?: string; error?: string }>();
  useEffect(() => {
    if (!privateProvider) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, getSessionSignal()]);
    getPrivateContentUrl(privateProvider, file.id, signal)
      .then((url) => {
        if (!signal.aborted) setPrivateContent({ url: url.href });
      })
      .catch((error: unknown) => {
        if (!signal.aborted) setPrivateContent({ error: errorMessage(error) });
      });
    return () => controller.abort();
  }, [privateProvider, file.id]);

  const previewUrl = contentUrl ?? privateContent?.url;
  const fallbackUrl = privateProvider === '123pan' && privateContent?.url ? new URL(privateContent.url) : undefined;
  fallbackUrl?.searchParams.set('proxy', '1');
  return (
    <Drawer
      open
      onClose={onClose}
      size="min(100vw, 1000px)"
      styles={{ title: { minWidth: 0 }, body: { padding: 0 } }}
      title={<span className="preview-title" title={file.name}>{file.name}</span>}
      extra={(
        contentUrl ? (
          <Button href={contentUrl} target="_blank" rel="noopener noreferrer" download={file.name} icon={<DownloadOutlined />}>
            下载
          </Button>
        ) : (
          <Button onClick={onDownload} loading={downloading} icon={<DownloadOutlined />}>
            下载
          </Button>
        )
      )}
    >
      {privateContent?.error ? (
        <div className="preview-status"><Alert showIcon type="error" title={privateContent.error} /></div>
      ) : previewUrl ? (
        <PreviewErrorBoundary>
          <Suspense fallback={loadingPreview}>
            <FilePreview file={file} contentUrl={previewUrl} fallbackUrl={fallbackUrl?.href} />
          </Suspense>
        </PreviewErrorBoundary>
      ) : loadingPreview}
    </Drawer>
  );
}
