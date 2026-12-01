import {
  ApiOutlined,
  AppstoreOutlined,
  CloudOutlined,
  DatabaseOutlined,
  FolderOutlined,
  LockOutlined,
  LogoutOutlined,
  RightOutlined,
} from '@ant-design/icons';
import { Alert, Button, Form, Input, Modal, Spin } from 'antd';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { LoginResponse } from '../shared/auth';
import type { StorageProviderInfo } from '../shared/storage';
import { ApiRequestError, listProviders, login, validateSession } from './api';
import { ApiAccessGuide } from './ApiAccessGuide';
import { clearSession, getSession, saveSession, subscribeToSession } from './auth-session';
import { FilesPanel } from './FilesPanel';
import { errorMessage } from './useFolderPage';

function StorageIcon({ id }: { id: string }) {
  return id === 'r2' ? <DatabaseOutlined /> : <CloudOutlined />;
}

export function App() {
  const session = useSyncExternalStore(subscribeToSession, getSession);
  const [verified, setVerified] = useState<LoginResponse>();
  const [checkError, setCheckError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!session) return;
    const timer = window.setTimeout(() => clearSession(session.token), Math.max(0, session.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [session]);

  useEffect(() => {
    if (!session) {
      setVerified(undefined);
      setCheckError('');
      return;
    }
    if (session === verified) return;
    const controller = new AbortController();
    setCheckError('');
    validateSession(controller.signal)
      .then(() => { if (!controller.signal.aborted) setVerified(session); })
      .catch((error) => { if (!controller.signal.aborted) setCheckError(errorMessage(error)); });
    return () => controller.abort();
  }, [session, verified, retry]);

  if (!session) {
    return <LoginDialog onLogin={(value) => {
      setVerified(value);
      saveSession(value);
    }} />;
  }
  if (session === verified) return <StorageWorkspace key={session.token} />;
  return (
    <div className="session-check">
      {checkError ? (
        <Alert
          showIcon
          type="error"
          title={checkError}
          action={(
            <>
              <Button size="small" onClick={() => setRetry((value) => value + 1)}>重试</Button>
              <Button size="small" type="text" onClick={() => clearSession()}>重新登录</Button>
            </>
          )}
        />
      ) : <div className="initial-loader" role="status"><Spin /><span>正在验证登录状态…</span></div>}
    </div>
  );
}

function LoginDialog({ onLogin }: { onLogin: (session: LoginResponse) => void }) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController>(null);

  useEffect(() => () => request.current?.abort(), []);

  async function submit({ password }: { password: string }) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSubmitting(true);
    setError('');
    try {
      const value = await login(password, controller.signal);
      if (!controller.signal.aborted) onLogin(value);
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(error instanceof ApiRequestError ? error.message : '无法连接登录服务，请重试。');
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      centered
      closable={false}
      keyboard={false}
      mask={{ closable: false }}
      width={392}
      footer={null}
      title={(
        <span className="login-title">
          <span className="brand-icon" aria-hidden="true"><LockOutlined /></span>
          登录 File Hub
        </span>
      )}
    >
      <Form<{ password: string }> layout="vertical" className="login-form" onFinish={submit} onValuesChange={() => setError('')}>
        <Form.Item label="管理口令" name="password" rules={[{ required: true, message: '请输入管理口令。' }]}>
          <Input.Password autoFocus autoComplete="current-password" maxLength={1024} disabled={submitting} />
        </Form.Item>
        {error && <Alert className="login-error" showIcon type="error" title={error} />}
        <Button type="primary" htmlType="submit" block loading={submitting}>登录</Button>
      </Form>
    </Modal>
  );
}

function StorageWorkspace() {
  const [providers, setProviders] = useState<StorageProviderInfo[]>();
  const [selectedId, setSelectedId] = useState<string>();
  const [providerError, setProviderError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [showApiGuide, setShowApiGuide] = useState(false);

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
          <Button className="logout-button" type="text" icon={<LogoutOutlined />} onClick={() => clearSession()}>退出登录</Button>
        </header>
        <main className="content">
          <div className="page-heading">
            <h1>文件管理</h1>
            <Button icon={<ApiOutlined />} aria-haspopup="dialog" onClick={() => setShowApiGuide(true)}>
              API 接入说明
            </Button>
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
              onBusyChange={setBusy}
            />
          ) : providers ? (
            <Alert showIcon type="info" title="暂无可用的存储空间" />
          ) : (
            <div className="initial-loader" role="status"><Spin /> <span>正在加载存储空间…</span></div>
          )}
        </main>
      </div>
      <ApiAccessGuide open={showApiGuide} onClose={() => setShowApiGuide(false)} />
    </div>
  );
}
