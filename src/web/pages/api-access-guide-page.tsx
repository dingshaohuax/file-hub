import {
  ArrowLeftOutlined, CloudOutlined, CloudUploadOutlined, CodeOutlined, CopyOutlined, DatabaseOutlined,
  DeleteOutlined, RightOutlined, SafetyOutlined, ShareAltOutlined, UnlockOutlined,
} from '@ant-design/icons';
import { Button, Tabs, message } from 'antd';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { guestOperationHeader } from '../../shared/guest-operations';
import logo from '../assets/file-hub.svg';
import type { StorageRoute } from '../routes/storage-paths';
import './api-access-guide-page.css';

const login = String.raw`TOKEN=$(
  jq -n '{password: env.FILE_HUB_PASSWORD}' |
    curl -fsS "$BASE_URL/api/login" \
      -H 'Content-Type: application/json' --data-binary @- |
    jq -er '.token'
) &&`;

function ShellExample({ text, needsJq, onCopy }: { text: string; needsJq: boolean; onCopy: () => void }) {
  const parts = text.split(/("[^"]*"|'[^']*'|\b(?:curl|jq)\b)/g);
  return (
    <section className="guide-code" aria-label="调用示例">
      <details open={!window.matchMedia('(max-width: 620px)').matches}>
        <summary className="guide-code-bar">
          <CodeOutlined aria-hidden="true" />
          <strong>curl</strong>
          <span>7.87+{needsJq && ' · jq'}</span>
          <RightOutlined aria-hidden="true" />
        </summary>
        <pre tabIndex={0} aria-label="curl 命令"><code>{parts.map((part, index) => {
          if (part === 'curl' || part === 'jq') return <b key={index}>{part}</b>;
          if (part.startsWith('"') || part.startsWith("'")) return <span key={index}>{part}</span>;
          return part;
        })}</code></pre>
      </details>
      <Button type="text" icon={<CopyOutlined />} onClick={onCopy}>复制示例</Button>
    </section>
  );
}

export function ApiAccessGuidePage({ provider }: { provider: StorageRoute }) {
  const [messageApi, messageHolder] = message.useMessage({ maxCount: 1 });
  const heading = useRef<HTMLHeadingElement>(null);
  const pan123 = provider.providerId === '123pan';
  const apiOrigin = window.location.origin;
  const filesPath = `/api/${provider.providerId}/files`;
  const settingsPath = `/api/${provider.providerId}/settings/guest-operations`;
  const baseUrl = `BASE_URL='${apiOrigin.replaceAll("'", "'\\''")}'`;
  const guestHeader = `${guestOperationHeader}: true`;
  const upload = (header: string) => String.raw`curl --fail-with-body -sS "$BASE_URL${filesPath}" \
  --url-query 'name=example.pdf' \
  -H ${header} \
  -H 'Content-Type: application/pdf' \
  --data-binary @example.pdf`;
  const examples = {
    upload: `${login}\n${upload('"Authorization: Bearer $TOKEN"')}`,
    guestUpload: upload(`'${guestHeader}'`),
    guestDelete: String.raw`curl --fail-with-body -sS -X DELETE "$BASE_URL${filesPath}" \
  --url-query 'id=example.pdf' \
  -H '${guestHeader}'`,
    share: String.raw`${login}
curl --fail-with-body -sS "$BASE_URL${filesPath}/share-link" \
  -H "Authorization: Bearer $TOKEN" \
  --json '{"id":"example.pdf"}'`,
  };

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  async function copy(text: string, confirmation: string) {
    try {
      await navigator.clipboard.writeText(text);
      void messageApi.success(confirmation);
    } catch {
      void messageApi.error('复制失败，请手动选中内容复制。');
    }
  }

  function guide(action: keyof typeof examples) {
    const guest = action === 'guestUpload' || action === 'guestDelete';
    const deleting = action === 'guestDelete';
    const sharing = action === 'share';
    const uploading = !deleting && !sharing;
    const example = `${baseUrl}\n\n${examples[action]}`;
    return (
      <>
        <div className="guide-body">
          <div className="guide-instructions">
            <ol className="guide-steps">
              {guest ? <>
                <li>
                  <h2>开启免登录操作</h2>
                  <p>在{pan123 ? '「123 网盘 → 设置」' : ' R2 文件管理页'}打开「免登录操作」。</p>
                </li>
                <li>
                  <h2>添加请求头</h2>
                  <p><code>{guestHeader}</code>，无需管理令牌。</p>
                </li>
              </> : <>
                <li>
                  <h2>准备管理口令</h2>
                  <p>在服务端设置环境变量 <code>FILE_HUB_PASSWORD</code>。</p>
                </li>
                <li>
                  <h2>获取管理令牌</h2>
                  <code className="guide-endpoint"><b>POST</b>/api/login</code>
                  <p>示例自动获取令牌，有效期 24 小时。</p>
                </li>
              </>}
              <li>
                <h2>{deleting ? '删除指定文件' : sharing ? '创建分享直链' : '上传到根目录'}</h2>
                <code className="guide-endpoint">
                  {deleting ? <b className="delete-method">DELETE</b> : <b>POST</b>}
                  {sharing ? `${filesPath}/share-link` : filesPath}
                </code>
                {uploading && <p>在当前目录准备 <code>example.pdf</code>，最大 50 MiB。</p>}
                {deleting && <p>把 <code>example.pdf</code> 换成要删除的文件 ID，执行前请核对路径。</p>}
                {sharing && <p>把 <code>example.pdf</code> 换成文件 ID。将返回的 <code>url</code> 拼到基础地址后即可分享。</p>}
              </li>
            </ol>
            <p className="guide-note">
              <SafetyOutlined aria-hidden="true" />
              {guest ? '开启后，任何人都能上传文件，或凭文件 ID 删除文件。'
                : sharing ? '链接公开可访问，不会自动过期。'
                : '管理令牌可以读取和删除文件。请在服务端保管口令和令牌。'}
            </p>
          </div>
          <ShellExample text={example} needsJq={!guest} onCopy={() => void copy(example, '已复制调用示例')} />
        </div>
        <details className="guide-details">
          <summary><RightOutlined aria-hidden="true" />请求参数与返回值</summary>
          <dl>
            {!guest && <>
              <dt>登录</dt><dd>用 JSON 提交 <code>password</code>，返回 <code>token</code> 和过期时间 <code>expiresAt</code>（毫秒时间戳）。</dd>
              <dt>请求头</dt><dd><code>Authorization: Bearer &lt;token&gt;</code></dd>
            </>}
            {guest && <><dt>请求头</dt><dd>仅用 <code>{guestHeader}</code> 授权，省略 <code>Authorization</code>。</dd></>}
            {uploading && <>
              <dt>查询参数</dt><dd><code>name</code> 是文件名，必填。<code>folder</code> 填已有目录 ID，如 <code>reports/</code>，省略时上传至根目录。两者均需 URL 编码。</dd>
              <dt>请求体</dt><dd>直接发送文件的原始字节。</dd>
              <dt>201</dt><dd>上传成功，<code>file.id</code> 是文件 ID。</dd>
              <dt>409</dt><dd>已有同名文件，原文件保留。</dd>
              <dt>413</dt><dd>文件超过 50 MiB。</dd>
            </>}
            {deleting && <>
              <dt>查询参数</dt><dd><code>id</code> 必填，使用上传返回的 <code>file.id</code>，需 URL 编码。</dd>
              <dt>204</dt><dd>删除成功，无响应体。{pan123 && '原分享同时取消。'}</dd>
            </>}
            {sharing && <>
              <dt>请求体</dt><dd>用 JSON 提交 <code>id</code>，值为上传返回的 <code>file.id</code>。</dd>
              <dt>201</dt><dd>返回站内相对路径 <code>url</code>。文件被移动、重命名或修改后需重新分享。</dd>
              <dt>409</dt><dd>根目录的 <code>guide</code> 是保留路径，请先重命名文件。</dd>
            </>}
            {guest ? <><dt>403</dt><dd>请检查当前存储空间是否已开启免登录操作。</dd></>
              : <><dt>401</dt><dd>口令错误或令牌已失效，请重新登录。</dd></>}
          </dl>
        </details>
        {guest && (
          <details className="guide-details">
            <summary><RightOutlined aria-hidden="true" />通过 API 管理免登录开关</summary>
            <dl>
              <dt>管理权限</dt><dd>使用管理令牌调用 <code>{settingsPath}</code>。</dd>
              <dt>GET</dt><dd>读取开关状态 <code>enabled</code>。</dd>
              <dt>PUT</dt><dd>提交 JSON，例如 <code>{'{"enabled":false}'}</code> 关闭，改为 <code>true</code> 开启。</dd>
            </dl>
          </details>
        )}
      </>
    );
  }

  return (
    <>
      {messageHolder}
      <header className="topbar">
        <div className="topbar-inner">
          <Link className="brand" to="/"><img src={logo} width="36" height="36" alt="" />File Hub</Link>
          <Link to={provider.path} className="guide-back"><ArrowLeftOutlined aria-hidden="true" />返回文件管理</Link>
        </div>
      </header>
      <main className="content api-guide-page" aria-labelledby="api-guide-title">
        <header className="page-heading">
          <h1 ref={heading} id="api-guide-title" tabIndex={-1} aria-label={`${provider.name} API 接入说明`}>
            API 接入说明
            <span>{pan123 ? <CloudOutlined /> : <DatabaseOutlined />}{provider.name}</span>
          </h1>
          <div className="guide-address">
            基础地址
            <button type="button" aria-label="复制基础地址" aria-describedby="guide-origin" onClick={() => void copy(apiOrigin, '已复制基础地址')}>
              <code id="guide-origin">{apiOrigin}</code><CopyOutlined />
            </button>
          </div>
        </header>
        {pan123 && <p className="guide-scope">仅可操作已授权的 <code>file-hub</code> 目录及其子目录。</p>}
        <Tabs className="guide-tabs" items={[
          { key: 'upload', label: '上传文件', icon: <CloudUploadOutlined />, children: guide('upload') },
          { key: 'guestUpload', label: '免登录上传', icon: <UnlockOutlined />, children: guide('guestUpload') },
          { key: 'guestDelete', label: '免登录删除', icon: <DeleteOutlined />, children: guide('guestDelete') },
          ...(pan123 ? [{ key: 'share', label: '分享直链', icon: <ShareAltOutlined />, children: guide('share') }] : []),
        ]} />
      </main>
    </>
  );
}
