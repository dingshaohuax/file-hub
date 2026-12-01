import { DownloadOutlined } from '@ant-design/icons';
import { Alert, Button, Drawer, Spin } from 'antd';
import { Component, lazy, Suspense } from 'react';
import type { ReactNode } from 'react';
import type { StoredFile } from '../shared/storage';
import { fileContentUrl } from './api';
import './file-preview.css';

const FilePreview = lazy(() => import('./FilePreview'));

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

export function FilePreviewDrawer({ file, provider, onClose }: {
  file: StoredFile;
  provider: string;
  onClose: () => void;
}) {
  const downloadUrl = fileContentUrl(provider, file.id, true);

  return (
    <Drawer
      open
      onClose={onClose}
      size="min(100vw, 1000px)"
      styles={{ title: { minWidth: 0 }, body: { padding: 0 } }}
      title={<span className="preview-title" title={file.name}>{file.name}</span>}
      extra={<Button aria-label="下载" href={downloadUrl} icon={<DownloadOutlined />}>下载</Button>}
    >
      <PreviewErrorBoundary>
        <Suspense fallback={<div className="preview-status" role="status"><Spin />正在加载预览…</div>}>
          <FilePreview file={file} contentUrl={fileContentUrl(provider, file.id)} />
        </Suspense>
      </PreviewErrorBoundary>
    </Drawer>
  );
}
