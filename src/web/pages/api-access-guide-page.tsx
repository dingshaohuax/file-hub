import { ArrowLeftOutlined, CopyOutlined } from '@ant-design/icons';
import { Alert, Button, message } from 'antd';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { guestOperationHeader } from '../../shared/guest-operations';
import { GuestOperationsSwitch } from '../components/guest-operations-switch';
import type { StorageRoute } from '../routes/storage-paths';
import './api-access-guide-page.css';

export function ApiAccessGuidePage({ provider }: { provider: StorageRoute }) {
  const [messageApi, messageHolder] = message.useMessage({ maxCount: 1 });
  const heading = useRef<HTMLHeadingElement>(null);
  const apiOrigin = window.location.origin;
  const filesPath = `/api/${provider.providerId}/files`;
  const settingsPath = `/api/${provider.providerId}/settings/guest-operations`;
  const baseUrl = `BASE_URL='${apiOrigin.replaceAll("'", "'\\''")}'`;
  const authenticatedExample = String.raw`${baseUrl}

TOKEN=$(
  jq -n '{password: env.FILE_HUB_PASSWORD}' |
    curl -fsS "$BASE_URL/api/login" \
      -H 'Content-Type: application/json' --data-binary @- |
    jq -er '.token'
) &&
curl --fail-with-body -sS "$BASE_URL${filesPath}" \
  --url-query 'name=example.pdf' \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/pdf' \
  --data-binary @example.pdf`;
  const guestUploadExample = String.raw`${baseUrl}

curl --fail-with-body -sS "$BASE_URL${filesPath}" \
  --url-query 'name=example.pdf' \
  -H '${guestOperationHeader}: true' \
  -H 'Content-Type: application/pdf' \
  --data-binary @example.pdf`;

  const guestDeleteExample = String.raw`${baseUrl}

curl --fail-with-body -sS -X DELETE "$BASE_URL${filesPath}" \
  --url-query 'id=example.pdf' \
  -H '${guestOperationHeader}: true'`;

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  async function copyExample(example: string) {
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
        <h1 ref={heading} id="api-guide-title" tabIndex={-1}>{provider.name} API 接入说明</h1>
        <Link to={provider.path} className="api-guide-back">
          <ArrowLeftOutlined aria-hidden="true" />
          返回文件管理
        </Link>
      </header>

      <div className="api-guide-content">
        {provider.providerId === '123pan' && <p>文件操作范围为 123 网盘中已授权的 <code>file-hub</code> 目录及其子目录。</p>}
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
          <p>调用 <code>POST {filesPath}</code>，传入 <code>Authorization: Bearer &lt;token&gt;</code>，请求体使用文件原始字节。</p>
          <p>查询参数 <code>name</code> 为文件名，<code>folder</code> 可填写已有目录的 ID，例如 <code>reports/</code>。两个参数值均需 URL 编码，省略 <code>folder</code> 时上传到根目录。</p>
          <p>单文件上限为 50 MiB。成功返回 <code>201</code> 和 <code>file.id</code>，同名返回 <code>409</code> 并保留原文件。令牌无效或过期时返回 <code>401</code>，超出大小上限时返回 <code>413</code>。</p>
        </section>

        {provider.providerId === '123pan' && (
          <section aria-labelledby="api-guide-share">
            <h2 id="api-guide-share">创建分享直链</h2>
            <p>携带管理令牌调用 <code>POST {filesPath}/share-link</code>，JSON 请求体提交文件 <code>id</code>。成功返回 <code>201</code> 和站内相对路径 <code>url</code>。分享直链可免登录访问，链接不会自动过期。</p>
          </section>
        )}

        <section aria-labelledby="api-guide-guest">
          <div className="api-guide-section-heading">
            <h2 id="api-guide-guest">免登录操作</h2>
            <GuestOperationsSwitch providerId={provider.providerId} labelId="api-guide-guest" descriptionId="api-guide-guest-description" />
          </div>
          <p id="api-guide-guest-description">
            开启后，任何调用方都可带 <code>{guestOperationHeader}: true</code> 在当前存储空间上传或删除文件。
          </p>
          <p>使用管理令牌可通过 <code>GET {settingsPath}</code> 查询此开关，通过 <code>PUT {settingsPath}</code> 提交带 <code>enabled</code> 的 JSON 对象更新设置。</p>
          <pre><code>{guestUploadExample}</code></pre>
          <Button size="small" icon={<CopyOutlined />} onClick={() => void copyExample(guestUploadExample)}>复制免登录上传示例</Button>
          <pre><code>{guestDeleteExample}</code></pre>
          <Button size="small" icon={<CopyOutlined />} onClick={() => void copyExample(guestDeleteExample)}>复制免登录删除示例</Button>
        </section>

        <section aria-labelledby="api-guide-example">
          <div className="api-guide-section-heading">
            <h2 id="api-guide-example">携带管理令牌的 curl 示例</h2>
            <Button size="small" icon={<CopyOutlined />} onClick={() => void copyExample(authenticatedExample)}>复制示例</Button>
          </div>
          <p>使用 curl 7.87+ 和 jq，先在服务端环境中设置 <code>FILE_HUB_PASSWORD</code>，并准备要上传的 <code>example.pdf</code>。</p>
          <pre><code>{authenticatedExample}</code></pre>
        </section>

        <Alert showIcon type="warning" title="管理口令和令牌仅保存在服务端" description="该令牌具备查看、下载和删除文件等管理权限，仅适用于有管理权限的服务。" />
      </div>
    </main>
  );
}
