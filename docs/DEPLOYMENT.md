# ChiorIM v1.2.0 部署与验收

## 选择安装方式

- **单机小团队**：单实例服务端、持久化 SQLite 和上传目录，通过 HTTPS 反向代理访问。不要让多个写实例共用一个数据库文件。
- **远程开发**：将 Bridge 放在项目所在的机器上。默认镜像不提供本机 Agent、交互 Shell 工具链或宿主机目录，勿挂载 Docker Socket、主目录或密钥。
- **升级前**：先看 [BACKUP_RESTORE.md](BACKUP_RESTORE.md)，暂停发送并保留旧程序、原始数据和密钥。不要让新旧实例同时使用同一数据目录。

## Docker Compose

复制 `.env.example` 为 `.env`，限制权限（`chmod 600 .env`）。设置 `BIND_ADDRESS=127.0.0.1` 和 `PORT=3000`，容器内服务端口固定为 3000。已有部署须保留原项目名、数据卷和 `APP_SECRET`。若使用自动密钥，须保留卷中的 `.secret`。

```sh
docker compose config --quiet
docker compose up -d --build --wait
docker compose ps
curl -fsS http://127.0.0.1:3000/api/health
```

健康接口返回 `ok`、`version`、`uptime_s`。确认镜像以非 root 运行、`/data` 卷已挂载。若旧系统首次出现注册页，立即停机核对数据卷，**不要重新注册**。首次安装先在受限网络完成管理员注册，再开放反向代理。日常停机用 `docker compose down`，不要加 `-v`。

Compose 默认 1 CPU、384 MiB 容器内存、256 MiB Node 堆上限。大量附件或并发时监控 `docker stats`、磁盘余量及 OOM，按实际负载调整。在线备份需要额外临时空间。若开启本机能力，必须额外挂载独立项目目录并安装相应工具；Compose 默认允许根为 `/projects`，目录不存在时不开放访问。

## 原生包与源码

解压与平台匹配的可信归档，保留 `web/` 在服务端程序旁。Linux 使用 `sha256sum -c SHA256SUMS.txt`，macOS 使用 `shasum -a 256 -c SHA256SUMS.txt`。校验清单用于检测损坏，不能替代来源验证。macOS 本地签名不是 Apple 公证。

```sh
./chiorim-server --version
DATA_DIR=/absolute/path/to/data HOST=127.0.0.1 PORT=3000 ./chiorim-server
```

原生服务从环境读取配置，不要依赖当前目录自动加载 `.env`。始终指定绝对 `DATA_DIR`，不要放到随版本替换的程序目录。在线导出需要 `tar`。原生包可运行 `./chiorim-server restore ./unpacked ./recovered --secret-file /secure/.secret`，外部密钥方式改用环境 `APP_SECRET` 并省略 `--secret-file`。只恢复至不存在的目标。

源码部署建议 Node.js 22 和仓库声明的 pnpm 版本。`pnpm install --frozen-lockfile && pnpm build` 后执行 `pnpm --filter @chiorim/server start`，或 `node apps/server/dist/index.js`。

## HTTPS 与反向代理

示例公网地址 `https://chat.example.com`（替换为实际域名），代理与服务端同机。使用域名根路径。

```dotenv
CORS_ORIGINS=https://chat.example.com
COOKIE_SECURE=true
BRIDGE_PUBLIC_URL=wss://chat.example.com
TRUST_PROXY=false
PUBLIC_UPLOADS=false
LOCAL_AGENT_ENABLED=false
```

显式设置对外地址时，无需信任转发头。只有后端不能被直连、反代会覆盖而非追加 `X-Forwarded-Host` 和 `X-Forwarded-Proto` 时，才可设 `TRUST_PROXY=true`。不要使用通配 Origin 或把用户凭据写入 URL。登录、注册限流按直连地址计数，同一反代后的用户共享来源限流，应同时在边缘限制流量。

Nginx 示例（`map` 放在 `http` 块内，另配证书、HTTP 到 HTTPS 跳转和拒绝未知 Host 的默认站点）：

```nginx
map $http_upgrade $chior_connection { default upgrade; '' close; }
server {
    listen 443 ssl;
    server_name chat.example.com;
    ssl_certificate /etc/nginx/tls/fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/privkey.pem;
    client_max_body_size 12m;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $chior_connection;
        proxy_read_timeout 660s;
        proxy_buffering off;
    }
}
```

反代应转发 `/api/`、`/uploads/`、`/ws/` 和静态资源，不缓存受保护响应。避免记录 URL 参数、Webhook 路径中的密钥或 Authorization。上传限制需预留 multipart 开销。

## Bridge 安装与升级

1. 先运行 `chior-bridge --version`，通过 Agent 凭据页的命令添加设备；限制 `--allowed-users`、`--cwd`、`--allowed-roots`，默认优先用 `--permission-mode readonly`。用独立低权限账号运行。不要把真实 Token 留在录屏、shell 历史或共享日志。
2. 用 `chior-bridge run` 前台验证，另开终端查看 `chior-bridge status`。在网页确认设备在线、已授权项目可读。前台停止后再运行 `chior-bridge service install`，不要同时启动多个管理程序。
3. macOS 使用用户 LaunchAgent，Linux 推荐 systemd 用户服务。切换二进制路径后需要重新安装服务；保持原配置文件及权限，停止旧进程再替换。重启后核对连接版本和任务状态。无服务管理器时可用 `start` / `stop`，它们不保证系统重启自启。
4. 实际系统重启后检查 `status`、日志和设备连通性。被新连接接管时旧设备会暂停重连，不要让两个进程争抢同一凭据。

## 发布门禁

在源码仓库里执行 `pnpm typecheck`、`pnpm test`、`pnpm test:e2e`。构建后可运行 `pnpm test:release`（Node）、`pnpm test:release --bundle=release/darwin-arm64`（替换为本机包路径）、`pnpm test:release --docker`（需要可用的独立 Docker 和 Compose）。这些测试使用随机端口与临时数据，不连接付费模型或安装系统服务。

上线前另行核对真实域名、TLS 证书、Cookie、跨设备登录、Bridge 自启、长期资源使用及停机回退。回退必须使用原版本和原始数据副本。
