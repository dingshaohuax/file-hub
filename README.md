# File Hub

一个 Cloudflare Worker 同时运行 Hono API 和 React + Ant Design 管理页。打开首页即可管理 Cloudflare R2 文件和文件夹。左侧「存储空间」列出接入状态，123 网盘已预留入口。

## 本地运行

使用 Node.js 22.12 或更新版本。以下命令使用 pnpm 12，并需要一个已启用 R2 的 Cloudflare 账号。[启用 R2](https://developers.cloudflare.com/r2/get-started/#before-you-begin)

```bash
pnpm install --frozen-lockfile
pnpm exec wrangler login
```

`FILES` 默认连接账号下的真实 R2 桶 `file-hub`。使用其他桶时，在 `wrangler.jsonc` 中把 `bucket_name` 改成实际桶名。如果要用默认桶且尚未创建，运行 `pnpm exec wrangler r2 bucket create file-hub --storage-class Standard`。

在项目根目录创建 `.dev.vars`，设置本地管理口令和独立的会话签名密钥。用 `openssl rand -hex 32` 生成签名密钥。

```dotenv
FILE_HUB_PASSWORD="替换为本地管理口令"
FILE_HUB_SESSION_SECRET="替换为随机签名密钥"
```

```bash
pnpm dev
```

打开 [本地管理页](http://localhost:5173)。查看列表和上传都会直接操作所绑定的云端桶。[Cloudflare R2 远程绑定文档](https://developers.cloudflare.com/r2/local-development/#connect-to-a-remote-bucket)

首次安装开发依赖时，Wrangler 会生成 VS Code 使用的 Worker 类型。如果类型文件缺失，或修改了 `wrangler.jsonc`，可运行 `pnpm types` 重新生成。

```bash
pnpm typecheck
pnpm build
```

## 部署到 Cloudflare

部署使用 `wrangler.jsonc` 中 `FILES` 绑定所指向的 R2 桶。

在 Cloudflare 的 Worker **设置 → 变量和密钥** 中添加 `FILE_HUB_PASSWORD` 和 `FILE_HUB_SESSION_SECRET`，类型都选 **Secret**。签名密钥使用与口令不同的随机值。通过 Wrangler 首次部署时，也可以把这两项写到项目目录外的 JSON 文件。

```json
{
  "FILE_HUB_PASSWORD": "replace-with-a-strong-passcode",
  "FILE_HUB_SESSION_SECRET": "replace-with-an-independent-random-secret"
}
```

首次部署时将该文件的路径传给 Wrangler。之后可直接用 `pnpm run deploy` 更新代码。

```bash
pnpm run deploy --secrets-file /path/to/file-hub-secrets.json
```

本地和线上都通过页面内的口令弹窗登录。登录后浏览器保存 24 小时有效的令牌，并通过 `Authorization: Bearer <token>` 访问管理 API。退出登录会清除当前浏览器保存的会话并关闭管理页。[Cloudflare 部署文档](https://developers.cloudflare.com/workers/vite-plugin/tutorial/) · [Secrets 配置](https://developers.cloudflare.com/workers/configuration/secrets/)

## R2 公开直链

在 `file-hub.config.json` 中设置 `r2PublicBaseUrl`，使用 R2 桶设置里的 HTTPS 公开自定义域名或 `r2.dev` 公共开发 URL。预览、下载和「复制直链」使用同一个公开地址。把该值设为空字符串可关闭这些入口。公开访问覆盖整个桶，已复制的直链可在公开域名和文件路径有效期间继续使用。[配置 R2 公开访问](https://developers.cloudflare.com/r2/buckets/public-buckets/)

PDF、Office 等需要在页面内读取文件内容的预览格式，要求 R2 CORS 允许管理页面的来源发起 `GET`。默认本地来源是 `http://localhost:5173`，线上填写 Worker 的访问来源。下载由 R2 响应的 `Content-Disposition` 决定是直接保存还是在浏览器内打开。[R2 CORS 配置](https://developers.cloudflare.com/r2/buckets/cors/)

## 文件与存储接口

点击文件夹进入下一层，点击面包屑返回上层。选择文件会上传到当前目录，从电脑拖到文件夹也可以直接上传进去。把列表中的文件拖到文件夹可以移动文件，触屏或键盘操作时可从菜单选择「移动到」。

配置 R2 公开地址后，点击文件名可以预览常见图片、文本、音视频、PDF 和现代 Office 文件。需要完整加载的文件最多预览 20 MiB，音视频支持分段读取。文件菜单可下载、重命名和删除。重命名保留当前目录，并更改该文件的 R2 直链。删除前会询问确认，文件夹清空后即可删除。

文件列表支持继续加载。每个文件最多 50 MiB，支持空文件。上传、移动或重命名碰到同名文件时返回 `409`，并保留已有对象。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/api/auth/login` | 提交 `password` 换取 `token` 和过期时间 `expiresAt` |
| `GET` | `/api/auth/session` | 校验当前令牌并返回过期时间 |
| `GET` | `/api/providers` | 查询存储来源、接入状态及已配置的公开直链域名 |
| `GET` | `/api/providers/:provider/files` | 列出目录内容，可传入 `folder` 和 `cursor`，省略 `folder` 时从根目录开始 |
| `POST` | `/api/providers/:provider/files` | 上传文件，查询参数为 `name` 和可选 `folder`，请求体为文件原始字节 |
| `POST` | `/api/providers/:provider/folders` | 创建文件夹，JSON 请求体包含 `name` 和可选 `folder` |
| `POST` | `/api/providers/:provider/files/move` | 移动文件，JSON 请求体包含文件 `id` 和可选的目标 `folder` |
| `POST` | `/api/providers/:provider/files/rename` | 在当前目录重命名文件，JSON 请求体包含文件 `id` 和新名称 `name` |
| `GET` | `/api/providers/:provider/files/content` | 按 `id` 读取文件，可用 `download=1` 下载，支持单段 `Range` 请求 |
| `DELETE` | `/api/providers/:provider/files` | 按 `id` 删除文件 |
| `DELETE` | `/api/providers/:provider/folders` | 按 `id` 删除空文件夹 |

`id`、`folder` 和 `cursor` 使用接口返回的值，通过查询字符串传递时做 URL 编码。R2 通过对象键前缀展示目录，空文件夹用零字节标记保留。

后续接入 123 网盘时，可实现 Worker 的存储适配器并注册到存储来源列表。123 网盘的 WebDAV 地址及凭据留在 Worker 端。管理页根据 API 返回的可用状态启用切换，并在上传和列表请求中使用选中的存储 ID。
