import {
  ApiOutlined,
  AppstoreOutlined,
  CloudOutlined,
  DatabaseOutlined,
  FolderOutlined,
  LogoutOutlined,
  RightOutlined,
} from '@ant-design/icons';
import { Alert, Button, Spin } from 'antd';
import { useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import type { StorageProviderInfo } from '../../shared/storage';
import { listProviders } from '../api';
import { clearSession } from '../auth-session';
import { FilesPanel } from '../components/files-panel';
import { GuestOperationsSwitch } from '../components/guest-operations-switch';
import { Pan123SettingsButton } from '../components/pan123-settings';
import { storageGuidePath, storagePath, storageRoutes } from '../routes/storage-paths';
import { errorMessage } from '../utils/error-message';

const guestOperationsDescription = '开启后，任何调用方都可免登录上传或删除当前存储空间的文件。';

function StorageIcon({ id }: { id: string }) {
  return id === 'r2' ? <DatabaseOutlined /> : <CloudOutlined />;
}

export function StoragePage({ providerId }: { providerId?: string }) {
  const navigate = useNavigate();
  const { search } = useLocation();
  const [providers, setProviders] = useState<StorageProviderInfo[]>();
  const [providerError, setProviderError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busyProvider, setBusyProvider] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    listProviders(controller.signal)
      .then(({ providers: result }) => {
        if (controller.signal.aborted) return;
        setProviders(result);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setProviderError(errorMessage(error));
      });

    return () => controller.abort();
  }, [retry]);

  const selectedProvider = providers?.find((provider) => (
    provider.available && provider.id === providerId
  ));

  if (!providerId) {
    const legacyId = new URLSearchParams(search).get('provider');
    const fallback = providers?.find((provider) => provider.available && storagePath(provider.id));
    const destination = storagePath(legacyId) ?? storagePath(fallback?.id);
    if (destination) return <Navigate to={destination} replace />;
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/">
          <span className="brand-icon" aria-hidden="true"><FolderOutlined /></span>
          <strong>File Hub</strong>
        </a>
        <nav className="storage-nav" aria-label="切换存储空间">
          <h2>存储空间</h2>
          <div className="storage-options">
            {providers?.map((provider) => {
              const destination = storagePath(provider.id);
              if (!destination) return null;
              const selected = provider.id === providerId;
              return (
                <button
                  type="button"
                  key={provider.id}
                  className="storage-option"
                  aria-current={selected ? 'page' : undefined}
                  disabled={!provider.available || (busyProvider !== undefined && !selected)}
                  onClick={() => { if (!selected) navigate(destination); }}
                >
                  <span className="storage-icon" aria-hidden="true"><StorageIcon id={provider.id} /></span>
                  <span className="storage-name">{provider.name}</span>
                  {provider.available
                    ? <RightOutlined className="storage-chevron" aria-hidden="true" />
                    : <span className="storage-unavailable">待接入</span>}
                </button>
              );
            })}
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
          <Button className="logout-button" type="text" icon={<LogoutOutlined />} onClick={() => clearSession()}>退出登录</Button>
        </header>
        <main className="content">
          <div className="page-heading storage-page-heading">
            <h1>文件管理</h1>
            <div className="storage-page-actions">
              {selectedProvider && selectedProvider.id !== '123pan' && (
                <div className="guest-operations-control" title={guestOperationsDescription}>
                  <span id="guest-operations-label">免登录操作</span>
                  <span id="guest-operations-description" hidden>{guestOperationsDescription}</span>
                  <GuestOperationsSwitch
                    key={selectedProvider.id}
                    providerId={selectedProvider.id}
                    labelId="guest-operations-label"
                    descriptionId="guest-operations-description"
                  />
                </div>
              )}
              {selectedProvider?.id === '123pan' && <Pan123SettingsButton />}
              <Button icon={<ApiOutlined />} onClick={() => navigate(storageGuidePath(providerId) ?? storageRoutes[0].guidePath)}>
                API 接入说明
              </Button>
            </div>
          </div>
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
              writeLocked={busyProvider !== undefined}
              onBusyChange={(busy) => setBusyProvider((current) => (
                busy ? selectedProvider.id : current === selectedProvider.id ? undefined : current
              ))}
            />
          ) : providers ? (
            <Alert showIcon type="info" title={providerId ? '该存储空间暂不可用，请从左侧选择。' : '暂无可用的存储空间'} />
          ) : (
            <div className="initial-loader" role="status"><Spin /> <span>正在加载存储空间…</span></div>
          )}
        </main>
      </div>
    </div>
  );
}
