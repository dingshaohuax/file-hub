import { FolderAddOutlined, ReloadOutlined, UploadOutlined } from '@ant-design/icons';
import { Alert, Button, Input, Modal, message } from 'antd';
import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import type { StorageFolder, StorageProviderInfo, StoredFile } from '../../shared/storage';
import { ApiRequestError, createFolder, createPan123ShareLink, deleteEntry, getPrivateContentUrl, moveFile, renameFile, uploadFile } from '../api';
import { getSessionSignal } from '../auth-session';
import { useFolderPage } from '../hooks/use-folder-page';
import { errorMessage } from '../utils/error-message';
import { formatSize } from '../utils/format-size';
import { DeleteEntryDialog, FolderBreadcrumb, MoveFileDialog, NewFolderDialog, RenameFileDialog } from './file-dialogs';
import { FilePreviewDrawer } from './file-preview-drawer';
import { FileTable } from './file-table';

type Dialog =
  | { type: 'create' }
  | { type: 'move'; file: StoredFile }
  | { type: 'rename'; file: StoredFile }
  | { type: 'delete'; entry: StorageFolder | StoredFile; kind: 'file' | 'folder' };

interface UploadResult {
  succeeded: number;
  errors: string[];
  destination: string;
}

function readDroppedFiles(transfer: DataTransfer) {
  const items = Array.from(transfer.items).filter((item) => item.kind === 'file');
  const files: File[] = [];
  const errors: string[] = [];
  for (const item of items) {
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) {
      errors.push(`${entry.name}：请打开本地文件夹后拖入其中的文件。`);
    } else {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  return { files: items.length ? files : Array.from(transfer.files), errors };
}

export function FilesPanel({ provider, writeLocked, onBusyChange }: {
  provider: StorageProviderInfo;
  writeLocked: boolean;
  onBusyChange: (busy: boolean) => void;
}) {
  const [messageApi, messageHolder] = message.useMessage({ maxCount: 1 });
  const input = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const dragDepth = useRef(0);
  const [writing, setWriting] = useState(false);
  const busy = writing || writeLocked;
  const [path, setPath] = useState<StorageFolder[]>([]);
  const [uploadStatus, setUploadStatus] = useState('');
  const [uploadResult, setUploadResult] = useState<UploadResult>();
  const [actionResult, setActionResult] = useState<{ message: string; type: 'success' | 'error' }>();
  const [dragging, setDragging] = useState(false);
  const [dialog, setDialog] = useState<Dialog>();
  const [preview, setPreview] = useState<{ file: StoredFile; url?: string }>();
  const downloadRequest = useRef<AbortController>(null);
  const shareRequest = useRef<AbortController>(null);
  const [downloading, setDownloading] = useState(false);
  const [shareLink, setShareLink] = useState<string>();
  const publicBaseUrl = provider.publicBaseUrl;
  const rootName = provider.rootName ?? '根目录';
  const hasContent = Boolean(publicBaseUrl || provider.privateContent);
  const currentFolder = path.at(-1);
  const { page, status, error: listError, load } = useFolderPage(provider.id, currentFolder?.id);
  const loading = status === 'loading';
  const listingMore = status === 'more';

  useEffect(() => () => {
    downloadRequest.current?.abort();
    shareRequest.current?.abort();
  }, []);

  function navigate(next: StorageFolder[]) {
    if (busyRef.current) return;
    setPath(next);
    setUploadResult(undefined);
    setActionResult(undefined);
  }

  function startWrite() {
    if (busyRef.current || writeLocked) return false;
    busyRef.current = true;
    setWriting(true);
    onBusyChange(true);
    setActionResult(undefined);
    return true;
  }

  function finishWrite() {
    busyRef.current = false;
    setWriting(false);
    onBusyChange(false);
  }

  async function write(action: () => Promise<unknown>, message?: string) {
    if (!startWrite()) return false;
    const sessionSignal = getSessionSignal();
    try {
      await action();
      if (sessionSignal.aborted) return false;
      await load();
      if (sessionSignal.aborted) return false;
      if (message) setActionResult({ message, type: 'success' });
      return true;
    } catch (error) {
      if (sessionSignal.aborted) return false;
      if (error instanceof ApiRequestError && ['move_incomplete', 'folder_delete_incomplete'].includes(error.code ?? '')) await load();
      throw error;
    } finally {
      finishWrite();
    }
  }

  function move(file: StoredFile, destination?: string) {
    return write(() => moveFile(provider.id, file.id, destination), `已移动「${file.name}」`);
  }

  async function rename(file: StoredFile, name: string) {
    const saved = await write(() => renameFile(provider.id, file.id, name));
    if (saved) void messageApi.success('已重命名');
    return saved;
  }

  function fileUrl(file: StoredFile) {
    const segments = file.id.split('/');
    if (!publicBaseUrl || segments.some((segment) => segment === '.' || segment === '..')) {
      void messageApi.warning('该文件路径无法生成 R2 直链。');
      return;
    }
    return `${publicBaseUrl}/${segments.map(encodeURIComponent).join('/')}`;
  }

  function openPreview(file: StoredFile) {
    if (publicBaseUrl) {
      const url = fileUrl(file);
      if (url) setPreview({ file, url });
    } else if (provider.privateContent) {
      setPreview({ file });
    }
  }

  function saveDownload(file: StoredFile, url: string | undefined, publicLink: boolean) {
    if (!url) return;
    const link = document.createElement('a');
    link.href = url;
    if (publicLink) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
  }

  async function downloadFile(file: StoredFile) {
    if (publicBaseUrl) {
      saveDownload(file, fileUrl(file), true);
      return;
    }
    if (!provider.privateContent || downloadRequest.current) return;
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, getSessionSignal()]);
    downloadRequest.current = request;
    setDownloading(true);
    try {
      const url = await getPrivateContentUrl(provider.id, file.id, signal);
      if (signal.aborted) return;
      url.searchParams.set('download', '1');
      saveDownload(file, url.href, false);
    } catch (error) {
      if (!signal.aborted) void messageApi.error(errorMessage(error));
    } finally {
      downloadRequest.current = null;
      if (!request.signal.aborted) setDownloading(false);
    }
  }

  async function copyPublicLink(file: StoredFile) {
    const url = fileUrl(file);
    if (!url) return;

    try {
      await navigator.clipboard.writeText(url);
      void messageApi.success('已复制直链');
    } catch {
      void messageApi.error('复制链接失败，请重试。');
    }
  }

  async function copyShareLink(file: StoredFile) {
    if (shareRequest.current) return;
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, getSessionSignal()]);
    shareRequest.current = request;
    const dismiss = messageApi.loading('正在生成分享直链…', 0);
    try {
      const { url } = await createPan123ShareLink(file.id, signal);
      if (signal.aborted) return;
      try {
        await navigator.clipboard.writeText(url.href);
        if (!signal.aborted) void messageApi.success('已复制分享直链，链接不会自动过期。');
      } catch {
        if (!signal.aborted) setShareLink(url.href);
      }
    } catch (error) {
      if (!signal.aborted) void messageApi.error(errorMessage(error));
    } finally {
      dismiss();
      shareRequest.current = null;
    }
  }

  async function handleUpload(files: File[], target = currentFolder, skipped: string[] = []) {
    if ((!files.length && !skipped.length) || !startWrite()) return;
    const sessionSignal = getSessionSignal();
    const destination = target?.name ?? rootName;
    const errors = [...skipped];
    let succeeded = 0;
    setUploadResult(undefined);

    try {
      for (const [index, file] of files.entries()) {
        if (sessionSignal.aborted) return;
        setUploadStatus(`正在上传 ${index + 1} / ${files.length} · ${file.name}`);
        if (provider.maxUploadBytes !== undefined && file.size > provider.maxUploadBytes) {
          errors.push(`${file.name}：超过单文件 ${formatSize(provider.maxUploadBytes)} 的上限。`);
          continue;
        }

        try {
          await uploadFile(provider.id, file, target?.id);
          succeeded += 1;
        } catch (error) {
          errors.push(`${file.name}：${errorMessage(error)}`);
        }
      }
      if (sessionSignal.aborted) return;
      if (succeeded && target?.id === currentFolder?.id) await load();
      if (sessionSignal.aborted) return;
      setUploadResult({ succeeded, errors, destination });
    } finally {
      setUploadStatus('');
      finishWrite();
    }
  }

  function dropToFolder(transfer: DataTransfer, folder?: StorageFolder) {
    const { files, errors } = readDroppedFiles(transfer);
    void handleUpload(files, folder, errors);
  }

  function startDrag(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dragDepth.current += 1;
    if (!busy) setDragging(true);
  }

  function endDrag(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  }

  const entryCount = (page?.files.length ?? 0) + (page?.folders?.length ?? 0);
  const closeDialog = () => setDialog(undefined);
  return (
    <>
      {messageHolder}
      <section
        className={`upload-area${dragging ? ' upload-area-dragging' : ''}`}
        aria-label="上传文件"
        onDragEnter={startDrag}
        onDragLeave={endDrag}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
            event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
          }
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          dropToFolder(event.dataTransfer);
        }}
      >
        <span className="upload-icon" aria-hidden="true"><UploadOutlined /></span>
        <div className="upload-copy">
          <h2>上传文件</h2>
          <p>
            {dragging ? '松开鼠标上传文件' : '拖放文件到这里，或选择本地文件。'}
            {provider.maxUploadBytes !== undefined && (
              <span className="upload-limit">单个文件最大 {formatSize(provider.maxUploadBytes)}</span>
            )}
          </p>
        </div>
        <input
          ref={input}
          type="file"
          hidden
          multiple
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            void handleUpload(files);
          }}
        />
        <Button
          className="upload-button"
          type="primary"
          size="large"
          icon={<UploadOutlined />}
          loading={!!uploadStatus}
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          选择文件
        </Button>
      </section>

      <div role="status" className={uploadStatus ? 'upload-status' : undefined}>{uploadStatus}</div>
      {downloading && <div role="status" className="upload-status">正在准备下载…</div>}
      {uploadResult && (
        <Alert
          className="upload-result"
          showIcon
          type={uploadResult.errors.length ? (uploadResult.succeeded ? 'warning' : 'error') : 'success'}
          title={uploadResult.succeeded
            ? `已上传 ${uploadResult.succeeded} 个文件到「${uploadResult.destination}」`
            : '文件上传失败'}
          description={uploadResult.errors.length > 0 && (
            <ul>{uploadResult.errors.map((error, index) => <li key={index}>{error}</li>)}</ul>
          )}
          closable
          onClose={() => setUploadResult(undefined)}
        />
      )}
      {actionResult && (
        <Alert className="upload-result" showIcon type={actionResult.type} title={actionResult.message}
          closable onClose={() => setActionResult(undefined)} />
      )}

      <section className="files-panel" aria-labelledby="file-list-heading" aria-busy={loading || listingMore}>
        <div className="files-panel-heading">
          <div className="files-panel-title">
            <h2 id="file-list-heading">文件列表</h2>
            {page && !loading && <span className="file-count">{page.cursor ? '已加载 ' : ''}{entryCount} 项</span>}
          </div>
          <div className="files-panel-actions">
            <Button icon={<FolderAddOutlined />} disabled={busy} onClick={() => setDialog({ type: 'create' })}>
              新建文件夹
            </Button>
            <Button
              icon={<ReloadOutlined />}
              onClick={() => void load()}
              loading={loading && Boolean(page)}
              disabled={busy || listingMore || (loading && !page)}
            >
              刷新
            </Button>
          </div>
        </div>
        <div className="files-panel-path">
          <FolderBreadcrumb folders={path} rootName={rootName} disabled={busy} onNavigate={(depth) => navigate(path.slice(0, depth))} />
        </div>
        {listError && <Alert className="list-error" type="error" showIcon title={listError} />}
        {(!listError || page) && (
          <FileTable
            files={page?.files ?? []}
            folders={page?.folders ?? []}
            loading={loading}
            disabled={busy}
            onOpenFolder={(folder) => navigate([...path, folder])}
            onPreview={hasContent ? openPreview : undefined}
            onDownload={hasContent ? (file) => void downloadFile(file) : undefined}
            onCopyPublicLink={publicBaseUrl ? (file) => void copyPublicLink(file) : undefined}
            onCopyShareLink={provider.id === '123pan' ? (file) => void copyShareLink(file) : undefined}
            onRename={(file) => setDialog({ type: 'rename', file })}
            onChooseDestination={(file) => setDialog({ type: 'move', file })}
            onDelete={(entry, kind) => setDialog({ type: 'delete', entry, kind })}
            onUploadTo={dropToFolder}
            onMoveTo={(file, folder) => {
              void move(file, folder.id).catch((error) => setActionResult({ message: errorMessage(error), type: 'error' }));
            }}
          />
        )}
        {page?.cursor && (
          <div className="files-panel-footer">
            <Button disabled={busy || loading} loading={listingMore} onClick={() => void load(page.cursor)}>
              加载更多
            </Button>
          </div>
        )}
      </section>

      {dialog?.type === 'create' && (
        <NewFolderDialog busy={busy} onClose={closeDialog} onSubmit={(name) => (
          write(() => createFolder(provider.id, name, currentFolder?.id), `已创建文件夹「${name}」`)
        )} />
      )}
      {dialog?.type === 'move' && (
        <MoveFileDialog file={dialog.file} sourcePath={path} provider={provider.id} rootName={rootName} busy={busy} onClose={closeDialog} onSubmit={move} />
      )}
      {dialog?.type === 'rename' && (
        <RenameFileDialog
          file={dialog.file}
          hasPublicLink={Boolean(provider.publicBaseUrl)}
          busy={busy}
          onClose={closeDialog}
          onSubmit={(name) => rename(dialog.file, name)}
        />
      )}
      {dialog?.type === 'delete' && (
        <DeleteEntryDialog entry={dialog.entry} kind={dialog.kind} busy={busy} onClose={closeDialog} onSubmit={() => (
          write(() => deleteEntry(provider.id, dialog.entry.id, dialog.kind), `已删除「${dialog.entry.name}」`)
        )} />
      )}
      {preview && (
        <FilePreviewDrawer
          key={preview.file.id}
          file={preview.file}
          contentUrl={preview.url}
          privateProvider={preview.url ? undefined : provider.id}
          onDownload={preview.url ? undefined : () => void downloadFile(preview.file)}
          downloading={downloading}
          onClose={() => setPreview(undefined)}
        />
      )}
      {shareLink && (
        <Modal title="分享直链" open onCancel={() => setShareLink(undefined)} footer={null}>
          <p>链接不会自动过期，可选中下方地址手动复制。</p>
          <Input.TextArea aria-label="分享直链" value={shareLink} readOnly rows={3}
            onFocus={(event) => event.currentTarget.select()} />
        </Modal>
      )}
    </>
  );
}
