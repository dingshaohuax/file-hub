import { FolderOutlined, HomeOutlined } from '@ant-design/icons';
import { Alert, Breadcrumb, Button, Form, Input, Modal, Spin } from 'antd';
import { useState } from 'react';
import type { StorageFolder, StoredFile } from '../../shared/storage';
import { useFolderPage } from '../hooks/use-folder-page';
import { errorMessage } from '../utils/error-message';

export function FolderBreadcrumb({ folders, rootName, onNavigate, disabled = false }: {
  folders: StorageFolder[];
  rootName: string;
  onNavigate: (depth: number) => void;
  disabled?: boolean;
}) {
  const entries = [{ id: '', name: rootName }, ...folders];
  return (
    <Breadcrumb
      className="folder-breadcrumb"
      aria-label="目录路径"
      items={entries.map(({ id, name }, index) => {
        const label = index === 0 ? <><HomeOutlined /> {name}</> : name;
        return {
          key: index === 0 ? 'root' : `folder:${id}`,
          title: index === entries.length - 1 ? (
            <span aria-current="page">{label}</span>
          ) : (
            <button type="button" disabled={disabled} onClick={() => onNavigate(index)}>{label}</button>
          ),
        };
      })}
    />
  );
}

interface DialogProps {
  busy: boolean;
  onClose: () => void;
}

function DialogError({ error }: { error: string }) {
  return error && <Alert className="file-dialog-error" showIcon type="error" title={error} />;
}

export function NewFolderDialog({ busy, onClose, onSubmit }: DialogProps & {
  onSubmit: (name: string) => Promise<boolean>;
}) {
  const [form] = Form.useForm<{ name: string }>();
  const [error, setError] = useState('');

  async function submit({ name }: { name: string }) {
    setError('');
    try {
      if (await onSubmit(name.trim())) onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  return (
    <Modal
      title="新建文件夹"
      open
      okText="创建"
      onOk={() => form.submit()}
      onCancel={onClose}
      closable={!busy}
      mask={{ closable: !busy }}
      keyboard={!busy}
      cancelButtonProps={{ disabled: busy }}
      confirmLoading={busy}
    >
      <Form form={form} layout="vertical" onFinish={submit} disabled={busy}>
        <Form.Item
          label="文件夹名称"
          name="name"
          rules={[{ required: true, whitespace: true, message: '请输入文件夹名称。' }]}
        >
          <Input autoFocus placeholder="输入名称" onChange={() => setError('')} />
        </Form.Item>
      </Form>
      <DialogError error={error} />
    </Modal>
  );
}

export function RenameFileDialog({ file, hasPublicLink, busy, onClose, onSubmit }: DialogProps & {
  file: StoredFile;
  hasPublicLink: boolean;
  onSubmit: (name: string) => Promise<boolean>;
}) {
  const [form] = Form.useForm<{ name: string }>();
  const [error, setError] = useState('');
  const name = Form.useWatch('name', form) ?? file.name;

  async function submit({ name }: { name: string }) {
    if (busy || name === file.name) return;
    setError('');
    try {
      if (await onSubmit(name)) onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  return (
    <Modal
      title="重命名文件"
      open
      okText="保存"
      onOk={() => form.submit()}
      onCancel={onClose}
      closable={!busy}
      mask={{ closable: !busy }}
      keyboard={!busy}
      okButtonProps={{ disabled: !name.trim() || name === file.name }}
      cancelButtonProps={{ disabled: busy }}
      confirmLoading={busy}
    >
      <Form form={form} layout="vertical" initialValues={{ name: file.name }} onFinish={submit} disabled={busy}>
        <Form.Item
          label="文件名称"
          name="name"
          rules={[{ required: true, whitespace: true, message: '请输入文件名称。' }]}
        >
          <Input autoFocus onChange={() => setError('')} />
        </Form.Item>
      </Form>
      {hasPublicLink && <p>重命名会更改此文件的 R2 直链。</p>}
      <DialogError error={error} />
    </Modal>
  );
}

export function MoveFileDialog({ file, provider, rootName, sourcePath, busy, onClose, onSubmit }: DialogProps & {
  file: StoredFile;
  provider: string;
  rootName: string;
  sourcePath: StorageFolder[];
  onSubmit: (file: StoredFile, destination?: string) => Promise<boolean>;
}) {
  const [path, setPath] = useState(sourcePath);
  const [error, setError] = useState('');
  const destination = path.at(-1)?.id;
  const sameFolder = destination === sourcePath.at(-1)?.id;
  const { page, status, error: listError, load } = useFolderPage(provider, destination);
  const folders = page?.folders ?? [];

  async function submit() {
    if (busy || sameFolder) return;
    setError('');
    try {
      if (await onSubmit(file, destination)) onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  return (
    <Modal
      title="移动到"
      open
      okText="移到这里"
      onOk={() => void submit()}
      onCancel={onClose}
      closable={!busy}
      mask={{ closable: !busy }}
      keyboard={!busy}
      okButtonProps={{ disabled: sameFolder || !!listError || status === 'loading' }}
      cancelButtonProps={{ disabled: busy }}
      confirmLoading={busy}
    >
      <p className="file-dialog-name" title={file.name}>{file.name}</p>
      <FolderBreadcrumb folders={path} rootName={rootName} disabled={busy} onNavigate={(depth) => {
        setError('');
        setPath(path.slice(0, depth));
      }} />
      <div className="folder-picker" aria-busy={status !== 'ready'}>
        {status === 'loading' && <div className="folder-picker-state" role="status"><Spin size="small" /> 正在加载…</div>}
        {listError && <Alert showIcon type="error" title={listError} action={
          <Button size="small" disabled={busy} onClick={() => void load()}>重试</Button>
        } />}
        {folders.length > 0 && (
          <ul>
            {folders.map((folder) => (
              <li key={folder.id}>
                <button type="button" disabled={busy} onClick={() => {
                  setError('');
                  setPath([...path, folder]);
                }}>
                  <FolderOutlined aria-hidden="true" /> <span>{folder.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {status === 'ready' && !listError && !folders.length && !page?.cursor && (
          <div className="folder-picker-state">此处没有子文件夹</div>
        )}
        {page?.cursor && (
          <Button type="link" loading={status === 'more'} disabled={busy} onClick={() => void load(page.cursor)}>
            加载更多文件夹
          </Button>
        )}
      </div>
      <DialogError error={error} />
    </Modal>
  );
}

export function DeleteEntryDialog({ entry, kind, busy, onClose, onSubmit }: DialogProps & {
  entry: StorageFolder | StoredFile;
  kind: 'file' | 'folder';
  onSubmit: () => Promise<boolean>;
}) {
  const [error, setError] = useState('');
  const label = kind === 'file' ? '文件' : '文件夹';

  async function submit() {
    if (busy) return;
    setError('');
    try {
      if (await onSubmit()) onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  return (
    <Modal
      title={`删除${label}`}
      open
      okText="删除"
      onOk={() => void submit()}
      onCancel={onClose}
      closable={!busy}
      mask={{ closable: !busy }}
      keyboard={!busy}
      okButtonProps={{ danger: true }}
      cancelButtonProps={{ disabled: busy }}
      confirmLoading={busy}
    >
      <p className="file-dialog-name">确定删除「{entry.name}」吗？</p>
      <p>{kind === 'folder' ? '可以删除空文件夹。' : '删除后无法恢复。'}</p>
      <DialogError error={error} />
    </Modal>
  );
}
