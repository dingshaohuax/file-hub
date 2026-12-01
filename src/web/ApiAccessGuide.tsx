import { CopyOutlined } from '@ant-design/icons';
import { Alert, Button, Drawer, message } from 'antd';

export function ApiAccessGuide({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [messageApi, messageHolder] = message.useMessage({ maxCount: 1 });
  const apiOrigin = window.location.origin;
  const example = String.raw`BASE_URL='${apiOrigin.replaceAll("'", "'\\''")}'

TOKEN=$(
  jq -n '{password: env.FILE_HUB_PASSWORD}' |
    curl -fsS "$BASE_URL/api/auth/login" \
      -H 'Content-Type: application/json' --data-binary @- |
    jq -er '.token'
) &&
curl --fail-with-body -sS "$BASE_URL/api/providers/r2/files" \
  --url-query 'name=example.pdf' \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/pdf' \
  --data-binary @example.pdf`;

  async function copyExample() {
    try {
      await navigator.clipboard.writeText(example);
      void messageApi.success('已复制调用示例');
    } catch {
      void messageApi.error('复制失败，请手动选中示例。');
    }
  }

  return (
    <Drawer open={open} onClose={onClose} size="min(100vw, 660px)" title="API 接入说明">
      {messageHolder}
      <div className="api-guide">
        <p>第三方服务可从后端上传文件到 Cloudflare R2。第三方网页跨域上传需由后端转发。</p>
        <div className="api-guide-address">
          <span>API 基础地址</span>
          <code>{apiOrigin}</code>
        </div>

        <section>
          <h2>获取令牌</h2>
          <p>向 <code>POST /api/auth/login</code> 发送含 <code>password</code> 的 JSON。响应返回有效期为 24 小时的 <code>token</code>，以及毫秒时间戳 <code>expiresAt</code>。</p>
        </section>

        <section>
          <h2>上传文件</h2>
          <p>调用 <code>POST /api/providers/r2/files</code>，传入 <code>Authorization: Bearer &lt;token&gt;</code>，请求体使用文件原始字节。</p>
          <p>查询参数 <code>name</code> 为文件名，<code>folder</code> 可填写已有目录的 ID，例如 <code>reports/</code>。两个参数值均需 URL 编码，省略 <code>folder</code> 时上传到根目录。</p>
          <p>单文件上限为 50 MiB。成功返回 <code>201</code> 和 <code>file.id</code>，同名返回 <code>409</code> 并保留原文件。令牌无效或过期时返回 <code>401</code>，超出大小上限时返回 <code>413</code>。</p>
        </section>

        <section>
          <div className="api-guide-example-heading">
            <h2>curl 调用示例</h2>
            <Button size="small" icon={<CopyOutlined />} onClick={copyExample}>复制示例</Button>
          </div>
          <p>使用 curl 7.87+ 和 jq，先在服务端环境中设置 <code>FILE_HUB_PASSWORD</code>，并准备要上传的 <code>example.pdf</code>。</p>
          <pre><code>{example}</code></pre>
        </section>

        <Alert showIcon type="warning" title="管理口令和令牌仅保存在服务端" description="该令牌具备查看、下载和删除文件等管理权限，仅适用于有管理权限的服务。" />
      </div>
    </Drawer>
  );
}
