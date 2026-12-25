import { ReloadOutlined, SafetyOutlined, SettingOutlined, SyncOutlined } from '@ant-design/icons';
import { Alert, Button, Modal, Space, Spin, Switch, Tag } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { pan123CacheMinutes } from '../../shared/pan123-sync';
import type { Pan123SyncMode, Pan123SyncPoll, Pan123SyncSettings } from '../../shared/pan123-sync';
import { getPan123SyncState, pollPan123Sync, runPan123Sync, updatePan123Sync } from '../api';
import { getSessionSignal } from '../auth-session';
import { errorMessage } from '../utils/error-message';
import { GuestOperationsSwitch } from './guest-operations-switch';
import './pan123-settings.css';

const syncTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  dateStyle: 'medium',
  timeStyle: 'short',
  hourCycle: 'h23',
});

type SyncAction = 'refresh' | 'toggle' | 'poll' | Pan123SyncMode;

const syncModeLabel = { full: '全量同步', incremental: '增量同步' } satisfies Record<Pan123SyncMode, string>;
const syncResultTag = {
  success: { color: 'success', label: '成功' },
  partial: { color: 'gold', label: '部分成功' },
  failed: { color: 'error', label: '失败' },
};

function Pan123SettingsDialog({ onClose }: { onClose: () => void }) {
  const activeRequest = useRef<AbortController>(null);
  const [state, setState] = useState<Pan123SyncSettings>();
  const [action, setAction] = useState<SyncAction | undefined>('refresh');
  const [error, setError] = useState('');

  const requestState = useCallback(async (nextAction: SyncAction, load: (signal: AbortSignal) => Promise<Pan123SyncPoll>) => {
    if (activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    const signal = AbortSignal.any([controller.signal, getSessionSignal()]);
    setAction(nextAction);
    setError('');
    try {
      const result = await load(signal);
      if (!signal.aborted) {
        setState((previous) => 'fileCount' in result ? result : previous && { ...previous, ...result });
      }
    } catch (failure) {
      if (!signal.aborted) setError(errorMessage(failure));
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        if (!signal.aborted) setAction(undefined);
      }
    }
  }, []);

  useEffect(() => {
    void requestState('refresh', getPan123SyncState);
    return () => {
      activeRequest.current?.abort();
      activeRequest.current = null;
    };
  }, [requestState]);

  const running = state?.running === true;
  const pendingMode = action === 'full' || action === 'incremental' ? action : undefined;
  const activeMode = running ? state?.runningMode ?? 'full' : pendingMode;
  const manualSyncDisabled = !state || running || action !== undefined;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void requestState('poll', pollPan123Sync), 2000);
    return () => window.clearInterval(timer);
  }, [requestState, running]);

  const lastSync = state?.lastSync;
  const finishedAt = lastSync ? new Date(lastSync.finishedAt) : undefined;
  return (
    <Modal
      title="123 网盘设置"
      open
      centered
      width={760}
      onCancel={onClose}
      footer={null}
    >
      <div className="pan123-settings-grid">
        <section className="pan123-settings-panel" aria-labelledby="pan123-access-heading">
          <h3 id="pan123-access-heading"><SafetyOutlined aria-hidden="true" />访问权限</h3>
          <div className="pan123-settings-option">
            <span id="pan123-guest-operations-label">免登录操作</span>
            <GuestOperationsSwitch providerId="123pan" labelId="pan123-guest-operations-label"
              descriptionId="pan123-guest-operations-description" />
          </div>
          <p className="pan123-settings-note" id="pan123-guest-operations-description">
            开启后，任何人都可免登录上传或删除文件。
          </p>
        </section>

        <section className="pan123-settings-panel" aria-labelledby="pan123-sync-heading">
          <h3 id="pan123-sync-heading"><SyncOutlined aria-hidden="true" />同步与缓存</h3>
          {error && <Alert showIcon type="error" title={error} />}
          {state ? (
            <>
              <div className="pan123-settings-option">
                <span id="pan123-auto-sync-label">每日自动同步</span>
                <Switch aria-labelledby="pan123-auto-sync-label" aria-describedby="pan123-auto-sync-description"
                  checked={state.enabled} loading={action === 'toggle'} disabled={action !== undefined && action !== 'toggle'}
                  onChange={(enabled) => void requestState('toggle', (signal) => updatePan123Sync(enabled, signal))} />
              </div>
              <p className="pan123-settings-note" id="pan123-auto-sync-description">北京时间每天 02:00 全量同步文件清单。</p>

              <dl className="pan123-settings-counts">
                <div><dt>已同步文件</dt><dd>{state.fileCount}</dd></div>
                <div><dt>已缓存直链</dt><dd>{state.cachedCount}</dd></div>
              </dl>
              <p className="pan123-settings-note">
                同步时补充缺失或已过期的直链，无需下载文件。CDN 直链最长缓存 {pan123CacheMinutes} 分钟。
              </p>

              <div className="pan123-settings-last-sync">
                <span>最近一次同步</span>
                {lastSync ? (
                  <Space wrap size={[6, 4]}>
                    {lastSync.mode && <span>{syncModeLabel[lastSync.mode]}</span>}
                    <Tag color={syncResultTag[lastSync.status].color}>{syncResultTag[lastSync.status].label}</Tag>
                    {finishedAt && Number.isFinite(finishedAt.getTime()) && <time dateTime={lastSync.finishedAt}>{syncTime.format(finishedAt)}</time>}
                  </Space>
                ) : <span>尚未同步</span>}
              </div>
              {lastSync?.message && <p className="pan123-settings-note">{lastSync.message}</p>}
            </>
          ) : action === 'refresh' && <div className="initial-loader" role="status"><Spin size="small" />正在读取设置…</div>}
          {activeMode && <p className="pan123-settings-note" role="status">正在{syncModeLabel[activeMode]}文件并缓存直链，完成后自动更新统计。</p>}
          <div className="pan123-settings-actions">
            <Button icon={<ReloadOutlined />} loading={action === 'refresh'} disabled={action !== undefined && action !== 'refresh'}
              onClick={() => void requestState('refresh', getPan123SyncState)}>刷新状态</Button>
            <Space wrap>
              <Button icon={<SyncOutlined />} loading={activeMode === 'incremental'} disabled={manualSyncDisabled}
                onClick={() => void requestState('incremental', (signal) => runPan123Sync(signal, 'incremental'))}>仅增量同步</Button>
              <Button type="primary" icon={<SyncOutlined />} loading={activeMode === 'full'} disabled={manualSyncDisabled}
                onClick={() => void requestState('full', runPan123Sync)}>立即同步</Button>
            </Space>
          </div>
        </section>
      </div>
    </Modal>
  );
}

export function Pan123SettingsButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button icon={<SettingOutlined />} onClick={() => setOpen(true)}>设置</Button>
      {open && <Pan123SettingsDialog onClose={() => setOpen(false)} />}
    </>
  );
}
