import { Alert, Button, Spin, Switch } from 'antd';
import { useEffect, useRef, useState } from 'react';
import type { GuestOperationsSettings } from '../../shared/guest-operations';
import { getGuestOperationsSettings, updateGuestOperationsSettings } from '../api';
import { errorMessage } from '../utils/error-message';

export function GuestOperationsSwitch({ providerId, labelId, descriptionId }: {
  providerId: string;
  labelId: string;
  descriptionId: string;
}) {
  const updateRequest = useRef<AbortController>(null);
  const [settings, setSettings] = useState<GuestOperationsSettings>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => () => updateRequest.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    getGuestOperationsSettings(providerId, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setSettings(result);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(errorMessage(failure));
      });
    return () => controller.abort();
  }, [providerId, retry]);

  async function changeSetting(enabled: boolean) {
    if (updateRequest.current) return;
    const controller = new AbortController();
    updateRequest.current = controller;
    setSaving(true);
    try {
      const result = await updateGuestOperationsSettings(providerId, { enabled }, controller.signal);
      if (!controller.signal.aborted) setSettings(result);
    } catch (failure) {
      if (!controller.signal.aborted) {
        setSettings(undefined);
        setError(errorMessage(failure));
      }
    } finally {
      updateRequest.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  if (error) {
    return (
      <Alert
        showIcon
        type="error"
        title={error}
        action={<Button size="small" onClick={() => {
          setError('');
          setRetry((value) => value + 1);
        }}>重试</Button>}
      />
    );
  }

  if (!settings) {
    return <div className="initial-loader" role="status"><Spin size="small" />正在读取设置…</div>;
  }

  return (
    <Switch
      aria-labelledby={labelId}
      aria-describedby={descriptionId}
      checked={settings.enabled}
      loading={saving}
      checkedChildren="已启用"
      unCheckedChildren="已关闭"
      onChange={changeSetting}
    />
  );
}
