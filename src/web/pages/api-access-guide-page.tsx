import { ArrowLeftOutlined, CopyOutlined } from '@ant-design/icons';
import { Alert, Button, message } from 'antd';
import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router';
import { guestOperationHeader } from '../../shared/guest-operations';
import { GuestOperationsSwitch } from '../components/guest-operations-switch';
import { storagePath } from '../routes/storage-paths';
import './api-access-guide-page.css';

export function ApiAccessGuidePage() {
  const { search, state } = useLocation();
  const returnPath = storagePath(state?.storageProvider ?? new URLSearchParams(search).get('provider')) ?? '/';
  const [messageApi, messageHolder] = message.useMessage({ maxCount: 1 });
  const heading = useRef<HTMLHeadingElement>(null);
  const apiOrigin = window.location.origin;
  const example = String.raw`BASE_URL='${apiOrigin.replaceAll("'", "'\\''")}'

TOKEN=$(
  jq -n '{password: env.FILE_HUB_PASSWORD}' |
    curl -fsS "$BASE_URL/api/login" \
      -H 'Content-Type: application/json' --data-binary @- |
    jq -er '.token'
) &&
curl --fail-with-body -sS "$BASE_URL/api/r2/files" \
  --url-query 'name=example.pdf' \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/pdf' \
  --data-binary @example.pdf`;

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  async function copyExample() {
    try {
      await navigator.clipboard.writeText(example);
      void messageApi.success('已复制调用示例');
    } catch {
      void messageApi.error('复制失败，请手动选中示例。');
    }
  }

  return (
    <main className="content api-guide-page" aria-labelledby="api-guide-title">
      {messageHolder}
      <header className="page-heading">
        <h1 ref={heading} id="api-guide-title" tabIndex={-1}>API 接入说明</h1>
        <Link to={returnPath} className="api-guide-back">
          <ArrowLeftOutlined aria-hidden="true" />
          返回文件管理
        </Link>
      </header>

      <div className="api-guide-content">
        <p>第三方服务可上传文件到 Cloudflare R2。第三方网页可使用免登录操作接口直接调用 File Hub。</p>
        <dl className="api-guide-address">
          <dt>API 基础地址</dt>
          <dd><code>{apiOrigin}</code></dd>
        </dl>

        <section aria-labelledby="api-guide-login">
          <h2 id="api-guide-login">获取令牌</h2>
          <p>向 <code>POST /api/login</code> 发送含 <code>password</code> 的 JSON。响应返回有效期为 24 小时的 <code>token</code>，以及毫秒时间戳 <code>expiresAt</code>。</p>
        </section>

        <section aria-labelledby="api-guide-upload">
          <h2 id="api-guide-upload">上传文件</h2>
          <p>调用 <code>POST /api/r2/files</code>，传入 <code>Authorization: Bearer &lt;token&gt;</code>，请求体使用文件原始字节。</p>
          <p>查询参数 <code>name</code> 为文件名，<code>folder</code> 可填写已有目录的 ID，例如 <code>reports/</code>。两个参数值均需 URL 编码，省略 <code>folder</code> 时上传到根目录。</p>
          <p>单文件上限为 50 MiB。成功返回 <code>201</code> 和 <code>file.id</code>，同名返回 <code>409</code> 并保留原文件。令牌无效或过期时返回 <code>401</code>，超出大小上限时返回 <code>413</code>。</p>
        </section>

        <section aria-labelledby="api-guide-guest">
          <div className="api-guide-section-heading">
            <h2 id="api-guide-guest">免登录操作</h2>
            <GuestOperationsSwitch labelId="api-guide-guest" descriptionId="api-guide-guest-description" />
          </div>
          <p id="api-guide-guest-description">
            开启后，任何调用方都可带 <code>{guestOperationHeader}: true</code> 在任意目录上传或删除 R2 文件。
          </p>
          <ul>
            <li><code>POST /api/r2/files?name=example.pdf</code> 上传文件原始字节。</li>
            <li><code>DELETE /api/r2/files?id=example.pdf</code> 按文件 ID 删除文件。</li>
          </ul>
        </section>

        <section aria-labelledby="api-guide-example">
          <div className="api-guide-section-heading">
            <h2 id="api-guide-example">curl 调用示例</h2>
            <Button size="small" icon={<CopyOutlined />} onClick={copyExample}>复制示例</Button>
          </div>
          <p>使用 curl 7.87+ 和 jq，先在服务端环境中设置 <code>FILE_HUB_PASSWORD</code>，并准备要上传的 <code>example.pdf</code>。</p>
          <pre><code>{example}</code></pre>
        </section>

        <Alert showIcon type="warning" title="管理口令和令牌仅保存在服务端" description="该令牌具备查看、下载和删除文件等管理权限，仅适用于有管理权限的服务。" />
      </div>
    </main>
  );
}
