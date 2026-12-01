import {
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  EllipsisOutlined,
  EyeOutlined,
  FileOutlined,
  FolderOpenOutlined,
  FolderOutlined,
  GlobalOutlined,
} from '@ant-design/icons';
import { Button, Dropdown, Spin } from 'antd';
import type { MenuProps } from 'antd';
import { useRef, useState } from 'react';
import type { DragEvent } from 'react';
import type { StorageFolder, StoredFile } from '../shared/storage';
import { fileContentUrl } from './api';

const sizeUnits = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
const sizeFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const fileDragType = 'application/x-file-hub-file';

export function formatSize(bytes: number) {
  const unit = Math.min(Math.floor(Math.log2(Math.max(1, bytes)) / 10), sizeUnits.length - 1);
  return `${sizeFormat.format(bytes / 1024 ** unit)} ${sizeUnits[unit]}`;
}

function EntryMenu({ name, items, disabled }: {
  name: string;
  items: MenuProps['items'];
  disabled: boolean;
}) {
  return (
    <Dropdown menu={{ items }} trigger={['click']} placement="bottomRight">
      <Button type="text" icon={<EllipsisOutlined />} aria-label={`${name}的操作`} disabled={disabled} />
    </Dropdown>
  );
}

function downloadFile(provider: string, file: StoredFile) {
  const link = document.createElement('a');
  link.href = fileContentUrl(provider, file.id, true);
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
}

interface FileTableProps {
  provider: string;
  files: StoredFile[];
  folders: StorageFolder[];
  loading: boolean;
  disabled: boolean;
  onOpenFolder: (folder: StorageFolder) => void;
  onPreview: (file: StoredFile) => void;
  onCopyPublicLink?: (file: StoredFile) => void;
  onRename: (file: StoredFile) => void;
  onChooseDestination: (file: StoredFile) => void;
  onDelete: (entry: StorageFolder | StoredFile, kind: 'file' | 'folder') => void;
  onUploadTo: (transfer: DataTransfer, folder: StorageFolder) => void;
  onMoveTo: (file: StoredFile, folder: StorageFolder) => void;
}

export function FileTable({
  provider, files, folders, loading, disabled,
  onOpenFolder, onPreview, onCopyPublicLink, onRename, onChooseDestination, onDelete, onUploadTo, onMoveTo,
}: FileTableProps) {
  const draggedFile = useRef<StoredFile | null>(null);
  const [dropTarget, setDropTarget] = useState<string>();

  function endDrag() {
    draggedFile.current = null;
    setDropTarget(undefined);
  }

  function dragOverFolder(event: DragEvent, folder: StorageFolder) {
    const types = event.dataTransfer.types;
    const external = types.includes('Files');
    if (!external && (!draggedFile.current || !types.includes(fileDragType))) return;

    event.preventDefault();
    event.dataTransfer.dropEffect = disabled ? 'none' : external ? 'copy' : 'move';
    if (!disabled) setDropTarget(folder.id);
  }

  function dropOnFolder(event: DragEvent, folder: StorageFolder) {
    event.preventDefault();
    const file = draggedFile.current;
    endDrag();
    if (disabled) return;

    if (event.dataTransfer.types.includes('Files')) {
      onUploadTo(event.dataTransfer, folder);
    } else if (file && event.dataTransfer.getData(fileDragType) === file.id) {
      onMoveTo(file, folder);
    }
  }

  return (
    <div className="files-table">
      <table aria-labelledby="file-list-heading">
        <thead>
          <tr>
            <th scope="col">文件名</th>
            <th scope="col" className="file-size-column">大小</th>
            <th scope="col" className="file-time-column">上传时间</th>
            <th scope="col" className="file-actions-column">操作</th>
          </tr>
        </thead>
        <tbody>
          {folders.map((folder) => (
            <tr
              key={`folder:${folder.id}`}
              className={dropTarget === folder.id ? 'folder-drop-target' : undefined}
              onDragEnter={(event) => dragOverFolder(event, folder)}
              onDragOver={(event) => dragOverFolder(event, folder)}
              onDragLeave={(event) => {
                if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                  setDropTarget((current) => current === folder.id ? undefined : current);
                }
              }}
              onDrop={(event) => dropOnFolder(event, folder)}
            >
              <td>
                <button type="button" className="entry-name" title={folder.name} disabled={disabled} onClick={() => onOpenFolder(folder)}>
                  <span className="file-glyph folder-glyph" aria-hidden="true"><FolderOutlined /></span>
                  <span className="file-name">{folder.name}</span>
                </button>
              </td>
              <td className="file-size-column" aria-label="不适用">—</td>
              <td className="file-time-column" aria-label="不适用">—</td>
              <td className="file-actions-column">
                <EntryMenu name={folder.name} disabled={disabled} items={[
                  { key: 'delete', label: '删除', icon: <DeleteOutlined />, danger: true, onClick: () => onDelete(folder, 'folder') },
                ]} />
              </td>
            </tr>
          ))}
          {files.map((file) => {
            const uploadedAt = dateFormat.format(new Date(file.uploadedAt));
            const items: MenuProps['items'] = [
              { key: 'preview', label: '预览', icon: <EyeOutlined />, onClick: () => onPreview(file) },
              ...(onCopyPublicLink ? [
                { key: 'copy-public-link', label: '复制直链', icon: <GlobalOutlined />, onClick: () => onCopyPublicLink(file) },
              ] : []),
              { key: 'download', label: '下载', icon: <DownloadOutlined />, onClick: () => downloadFile(provider, file) },
              { key: 'rename', label: '重命名', icon: <EditOutlined />, onClick: () => onRename(file) },
              { key: 'move', label: '移动到', icon: <FolderOpenOutlined />, onClick: () => onChooseDestination(file) },
              { key: 'delete', label: '删除', icon: <DeleteOutlined />, danger: true, onClick: () => onDelete(file, 'file') },
            ];

            return (
              <tr
                key={`file:${file.id}`}
                className="file-row"
                draggable={!disabled}
                onDragStart={(event) => {
                  if (disabled) return;
                  draggedFile.current = file;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData(fileDragType, file.id);
                }}
                onDragEnd={endDrag}
              >
                <td>
                  <button type="button" className="entry-name" title={file.name} aria-label={file.name} disabled={disabled} onClick={() => onPreview(file)}>
                    <span className="file-glyph" aria-hidden="true"><FileOutlined /></span>
                    <span className="file-name-details">
                      <span className="file-name">{file.name}</span>
                      <time className="file-mobile-time" dateTime={file.uploadedAt}>{uploadedAt}</time>
                    </span>
                  </button>
                </td>
                <td className="file-size-column">{formatSize(file.size)}</td>
                <td className="file-time-column"><time dateTime={file.uploadedAt}>{uploadedAt}</time></td>
                <td className="file-actions-column"><EntryMenu name={file.name} disabled={disabled} items={items} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {files.length === 0 && folders.length === 0 && (
        <div className="file-empty" role={loading ? 'status' : undefined}>
          {loading ? <><Spin /> <span>正在加载文件…</span></> : (
            <>
              <span className="empty-icon" aria-hidden="true"><FolderOpenOutlined /></span>
              <strong>此处暂无内容</strong>
              <span>上传文件或新建文件夹。</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
