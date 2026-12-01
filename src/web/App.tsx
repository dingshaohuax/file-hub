import {
  AppstoreOutlined,
  CloudOutlined,
  DatabaseOutlined,
  FolderOutlined,
  RightOutlined,
} from '@ant-design/icons';
import { Alert, Button, Spin } from 'antd';
import { useEffect, useState } from 'react';
import type { StorageProviderInfo } from '../shared/storage';
import { listProviders } from './api';
import { FilesPanel } from './FilesPanel';
import { errorMessage } from './useFolderPage';

function StorageIcon({ id }: { id: string }) {
  return id === 'r2' ? <DatabaseOutlined /> : <CloudOutlined />;
}

export function App() {
  const [providers, setProviders] = useState<StorageProviderInfo[]>();
  const [selectedId, setSelectedId] = useState<string>();
  const [providerError, setProviderError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    listProviders(controller.signal)
      .then(({ providers: result }) => {
        if (controller.signal.aborted) return;
        setProviders(result);
        setSelectedId((current) => current ?? result.find((provider) => provider.available)?.id);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setProviderError(errorMessage(error));
      });

    return () => controller.abort();
  }, [retry]);

  const selectedProvider = providers?.find((provider) => provider.id === selectedId && provider.available);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-icon" aria-hidden="true"><FolderOutlined /></span>
          <strong>File Hub</strong>
        </div>
        <nav className="storage-nav" aria-label="切换存储空间">
          <h2>存储空间</h2>
          <div className="storage-options">
            {providers?.map((provider) => (
              <button
                type="button"
                key={provider.id}
                className="storage-option"
                aria-current={provider.id === selectedId ? 'true' : undefined}
                disabled={!provider.available || (busy && provider.id !== selectedId)}
                onClick={() => setSelectedId(provider.id)}
              >
                <span className="storage-icon" aria-hidden="true"><StorageIcon id={provider.id} /></span>
                <span className="storage-name">{provider.name}</span>
                {provider.available
                  ? <RightOutlined className="storage-chevron" aria-hidden="true" />
                  : <span className="storage-unavailable">待接入</span>}
              </button>
            ))}
          </div>
        </nav>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <span className="topbar-icon" aria-hidden="true"><AppstoreOutlined /></span>
          <span>存储空间</span>
          {selectedProvider && <>
            <RightOutlined className="topbar-divider" aria-hidden="true" />
            <strong>{selectedProvider.name}</strong>
          </>}
        </header>
        <main className="content">
          <div className="page-heading"><h1>文件管理</h1></div>
          {providerError ? (
            <Alert
              showIcon
              type="error"
              title={providerError}
              action={<Button size="small" onClick={() => {
                setProviderError('');
                setRetry((value) => value + 1);
              }}>重试</Button>}
            />
          ) : selectedProvider ? (
            <FilesPanel
              key={selectedProvider.id}
              provider={selectedProvider}
              onBusyChange={setBusy}
            />
          ) : providers ? (
            <Alert showIcon type="info" title="暂无可用的存储空间" />
          ) : (
            <div className="initial-loader" role="status"><Spin /> <span>正在加载存储空间…</span></div>
          )}
        </main>
      </div>
    </div>
  );
}
