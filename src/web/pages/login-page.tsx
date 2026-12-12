import { LockOutlined } from '@ant-design/icons';
import { Alert, Button, Form, Input } from 'antd';
import { useEffect, useRef, useState } from 'react';
import type { LoginResponse } from '../../shared/auth';
import { ApiRequestError, login } from '../api';
import uploadArt from '../assets/upload.svg';
import './login-page.css';

export function LoginPage({ onLogin }: { onLogin: (session: LoginResponse) => void }) {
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
    <main className="login-page" aria-labelledby="login-heading">
      <section className="login-card">
        <header className="login-header">
          <img src={uploadArt} width="128" alt="" />
          <h1 id="login-heading">登录 File Hub</h1>
        </header>
        <Form<{ password: string }>
          name="file-hub-login"
          layout="vertical"
          size="large"
          requiredMark={false}
          className="login-form"
          aria-busy={submitting}
          onFinish={submit}
          onValuesChange={() => setError('')}
        >
          <Form.Item label="管理口令" name="password" rules={[{ required: true, message: '请输入管理口令。' }]}>
            <Input.Password autoFocus autoComplete="current-password" maxLength={1024} disabled={submitting}
              prefix={<LockOutlined aria-hidden="true" />} placeholder="请输入管理口令" />
          </Form.Item>
          {error && <Alert className="login-error" showIcon type="error" title={error} />}
          <Button type="primary" htmlType="submit" block loading={submitting}>登录</Button>
        </Form>
      </section>
    </main>
  );
}
