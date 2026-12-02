import { Alert, Button, Spin } from 'antd';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { matchPath, Navigate, Outlet, Route, Routes, useLocation } from 'react-router';
import type { LoginResponse } from '../../shared/auth';
import { validateSession } from '../api';
import { clearSession, getSession, saveSession, subscribeToSession } from '../auth-session';
import { ApiAccessGuidePage } from '../pages/api-access-guide-page';
import { LoginPage } from '../pages/login-page';
import { StoragePage } from '../pages/storage-page';
import { errorMessage } from '../utils/error-message';
import { storageGuidePath, storageRoutes } from './storage-paths';

const protectedRoutes = [
  { path: '/', title: '文件管理', element: <StoragePage /> },
  ...storageRoutes.map(({ providerId, path }) => ({ path, title: '文件管理', element: <StoragePage providerId={providerId} /> })),
  ...storageRoutes.map((provider) => ({
    path: provider.guidePath,
    title: `${provider.name} API 接入说明`,
    element: <ApiAccessGuidePage key={provider.providerId} provider={provider} />,
  })),
  { path: '/api-access-guide', title: 'API 接入说明', element: <LegacyApiGuideRedirect /> },
];

function LegacyApiGuideRedirect() {
  const { search, state } = useLocation();
  const destination = storageGuidePath(state?.storageProvider)
    ?? storageGuidePath(new URLSearchParams(search).get('provider'))
    ?? storageRoutes[0].guidePath;
  return <Navigate to={destination} replace />;
}

export function AppRoutes() {
  const { pathname, search, state } = useLocation();
  const currentRoute = protectedRoutes.find(({ path }) => matchPath(path, pathname));
  const pageTitle = matchPath('/login', pathname) ? '登录' : currentRoute?.title ?? '文件管理';
  const session = useSyncExternalStore(subscribeToSession, getSession);
  const [verified, setVerified] = useState<LoginResponse>();
  const [checkError, setCheckError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    document.title = `File Hub · ${pageTitle}`;
  }, [pageTitle]);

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

  function handleLogin(value: LoginResponse) {
    setVerified(value);
    saveSession(value);
  }

  let protectedPage;
  if (!session) {
    protectedPage = <Navigate to="/login" replace state={{
      returnTo: { pathname: currentRoute?.path ?? '/', search },
      storageProvider: state?.storageProvider,
    }} />;
  } else if (session === verified) {
    protectedPage = <Outlet key={session.token} />;
  } else {
    protectedPage = (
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

  const returnPath = protectedRoutes.find(({ path }) => path === state?.returnTo?.pathname)?.path;
  const returnSearch = state?.returnTo?.search;
  const returnTo = returnPath
    ? { pathname: returnPath, search: typeof returnSearch === 'string' && returnSearch.startsWith('?') ? returnSearch : '' }
    : '/';
  return (
    <Routes>
      <Route element={protectedPage}>
        {protectedRoutes.map(({ path, element }) => <Route key={path} path={path} element={element} />)}
      </Route>
      <Route path="/login" element={session
        ? <Navigate to={returnTo} replace state={{ storageProvider: state?.storageProvider }} />
        : <LoginPage onLogin={handleLogin} />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
