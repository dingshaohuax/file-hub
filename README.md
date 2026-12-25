# File Hub

一个 Cloudflare Worker 同时运行 Hono API 和 React + Ant Design 管理页。顶部导航栏可以切换 Cloudflare R2 和 123 网盘。

## 本地运行

使用 Node.js 22.22.0 或更新版本。以下命令使用 pnpm 12，并需要一个已启用 R2 的 Cloudflare 账号。[启用 R2](https://developers.cloudflare.com/r2/get-started/#before-you-begin)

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

Cloudflare R2 的文件管理页位于 `/r2`，123 网盘位于 `/123pan`。访问 `/` 会跳转到首个可用的存储空间。未登录时会前往 `/login`，登录后返回原页面。浏览器保存 24 小时有效的令牌，并通过 `Authorization: Bearer <token>` 访问管理 API。退出登录会清除当前浏览器保存的会话并返回登录页。[Cloudflare 部署文档](https://developers.cloudflare.com/workers/vite-plugin/tutorial/) · [Secrets 配置](https://developers.cloudflare.com/workers/configuration/secrets/)

登录后可在文件管理页打开对应的「API 接入说明」。R2 使用 `/r2/guide`，123 网盘使用 `/123pan/guide`。

## R2 公开直链

在 `file-hub.config.json` 中设置 `r2PublicBaseUrl`，使用 R2 桶设置里的 HTTPS 公开自定义域名或 `r2.dev` 公共开发 URL。预览、下载和「复制直链」使用同一个公开地址。把该值设为空字符串可关闭这些入口。公开访问覆盖整个桶，已复制的直链可在公开域名和文件路径有效期间继续使用。[配置 R2 公开访问](https://developers.cloudflare.com/r2/buckets/public-buckets/)

PDF、Office 等需要在页面内读取文件内容的预览格式，要求 R2 CORS 允许管理页面的来源发起 `GET`。默认本地来源是 `http://localhost:5173`，线上填写 Worker 的访问来源。下载由 R2 响应的 `Content-Disposition` 决定是直接保存还是在浏览器内打开。[R2 CORS 配置](https://developers.cloudflare.com/r2/buckets/cors/)

## 接入 123 网盘

在 123 云盘根目录下准备 `file-hub` 文件夹。在「工具中心 → 第三方挂载」中添加应用，只给 `file-hub` 文件夹授予「读写」权限，复制用户名和应用密码。Worker 固定访问 `https://webdav.123pan.cn/webdav/file-hub/`，所有文件操作都在该目录内完成。[123 云盘官方配置教程](https://www.weibo.com/ttarticle/p/show?id=2309405214103219339373)

本地在项目根目录的 `.dev.vars` 添加以下配置，重启 `pnpm dev` 后重新加载管理页。部署时在 Cloudflare Worker 的「变量和密钥」中添加同名 Secret。

```dotenv
PAN123_WEBDAV_USERNAME="应用页面显示的用户名"
PAN123_WEBDAV_PASSWORD="生成的应用密码"
```

123 网盘支持浏览目录、上传、预览、下载、新建文件夹、移动和重命名文件，以及删除文件和空文件夹。目录内容一次性加载，单个文件上传上限为 50 MiB。预览和下载使用 File Hub 签发的短时链接，最长有效 15 分钟且受当前登录会话到期时间限制。Worker 验证链接后优先返回 302，让浏览器直接读取 123 网盘的下载地址。若浏览器无法读取跳转后的内容，预览会改由 Worker 转发文件。

在 `/123pan` 的文件菜单选择「创建并复制公开链接」。分享地址保留 `file-hub` 下的相对路径和文件名，例如 `/123pan/reports/report.pdf`。Worker 把主动分享的文件记录保存在 Durable Object 中，链接没有自动到期时间。收件人打开地址后，Worker 核对分享记录和文件状态，再通过 HTTP 302 跳转到 123 网盘当前的下载地址。文件移动、重命名或内容变更后，需要重新分享。`/123pan/guide` 用于显示 API 接入说明，根目录下名为 `guide` 的文件需重命名或移到子目录后再分享。

123 网盘文件页的「设置」可查看直链缓存数量和同步结果，也可以手动同步或切换夜间同步。同步期间保留上次统计，结束后自动更新，也可点击「刷新状态」查看当前数量。

预览、下载和公开分享在通过各自的权限检查后可复用 SQLite 中的文件直链，直链最多缓存 15 分钟。管理页预览加载失败时会重新检查单个文件并取一次新直链。公开分享可在地址后添加 `?refresh=1` 主动刷新。

夜间同步默认每天 02:00（北京时间）运行，通过 WebDAV 分批读取 `file-hub` 的目录和文件元数据。手动和夜间同步也会为缺少有效直链的已扫描文件分批获取跳转地址，无需跟随跳转下载文件。上传确认后，Worker 在后台预热直链，上传响应无需等待预热完成。移动和重命名成功后也会预热直链，删除时会移除直链缓存。浏览目录也会同步该目录的文件状态，通过 123 云盘其他客户端做的改动会在目录同步、直链刷新或夜间扫描时被发现。

「仅增量同步」扫描同一份目录元数据，只新增和更新发生变化的文件，保留本次扫描未找到的记录。「立即同步」和夜间同步在扫描成功后会清理缺失记录。

## 文件与存储接口

点击文件夹进入下一层，点击面包屑返回上层。选择文件会上传到当前目录，从电脑拖到文件夹也可以直接上传进去。把列表中的文件拖到文件夹可以移动文件，触屏或键盘操作时可从菜单选择「移动到」。

配置 R2 公开地址后，点击文件名可以预览常见图片、文本、音视频、PDF 和现代 Office 文件。需要完整加载的文件最多预览 20 MiB，音视频支持分段读取。文件菜单可下载、重命名和删除。重命名保留当前目录，并更改该文件的 R2 直链。删除前会询问确认，文件夹清空后即可删除。

文件列表支持继续加载。每个文件最多 50 MiB，支持空文件。上传、移动或重命名碰到同名文件时返回 `409`，并保留已有对象。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/api/login` | 提交 `password` 换取 `token` 和过期时间 `expiresAt` |
| `GET` | `/api/auth/session` | 校验当前令牌并返回过期时间 |
| `GET` | `/api/:provider/settings/guest-operations` | 查询指定存储空间的免登录操作开关，需要管理令牌 |
| `PUT` | `/api/:provider/settings/guest-operations` | 保存指定存储空间的免登录操作开关，JSON 请求体包含 `enabled`，需要管理令牌 |
| `GET` | `/api/providers` | 查询存储来源、接入状态及已配置的公开直链域名 |
| `GET` | `/api/:provider/files` | 列出目录内容，可传入 `folder` 和 `cursor`，省略 `folder` 时从根目录开始 |
| `POST` | `/api/:provider/files` | 上传文件，查询参数为 `name` 和可选 `folder`，请求体为文件原始字节 |
| `POST` | `/api/:provider/folders` | 创建文件夹，JSON 请求体包含 `name` 和可选 `folder` |
| `POST` | `/api/:provider/files/move` | 移动文件，JSON 请求体包含文件 `id` 和可选的目标 `folder` |
| `POST` | `/api/:provider/files/rename` | 在当前目录重命名文件，JSON 请求体包含文件 `id` 和新名称 `name` |
| `GET` | `/api/:provider/files/content` | 按 `id` 读取文件，可用 `download=1` 下载，支持单段 `Range` 请求 |
| `POST` | `/api/123pan/files/share-link` | 管理员提交文件 `id`，保存分享记录并获取相对分享地址 `url` |
| `GET` | `/123pan/<文件路径>` | 匿名访问已分享的单个文件，返回 302 |
| `DELETE` | `/api/:provider/files` | 按 `id` 删除文件 |
| `DELETE` | `/api/:provider/folders` | 按 `id` 删除空文件夹 |

`id`、`folder` 和 `cursor` 使用接口返回的值，通过查询字符串传递时做 URL 编码。R2 通过对象键前缀展示目录，空文件夹用零字节标记保留。

## 免登录操作

管理员可在 R2 和 123 网盘的文件管理页切换「免登录操作」。两个开关分别持久保存，初始值均为关闭。原有的 `/api/settings/guest-operations` 仍对应 R2。

开启某个存储空间的开关后，调用方可以携带 `Allow-Guest: true` 跨域调用该空间的文件上传和删除接口。

| 存储空间 | 上传文件 | 删除文件 |
| --- | --- | --- |
| Cloudflare R2 | `POST /api/r2/files?name=example.pdf` | `DELETE /api/r2/files?id=example.pdf` |
| 123 网盘 | `POST /api/123pan/files?name=example.pdf` | `DELETE /api/123pan/files?id=example.pdf` |

123 网盘的免登录写入限于 `file-hub` 及其子目录。启用后，任何拿到接口地址的人都可以上传，或凭文件 ID 删除文件。删除 123 网盘的文件会同时取消原分享。列目录、管理文件夹、创建分享和更改设置仍需要管理令牌。
