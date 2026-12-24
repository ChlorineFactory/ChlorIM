# ChiorIM

自托管的小群协作与多 Agent 工作台。频道可以绑定本机或远程项目目录，支持云端模型、Codex、Claude Code、Pi Agent、Antigravity、Hermes 和 MCP Server。

[部署与验收](docs/DEPLOYMENT.md) · [备份与恢复](docs/BACKUP_RESTORE.md) · [v1.2.0 更新日志](CHANGELOG.md)

## 核心特性

- **单域文件夹频道路由**：在左侧栏按本地项目文件夹分组管理频道（如 `ChiorIM` → `#frontend [apps/web]`、`#backend [apps/server]`），在频道中 `@Agent` 时自动切到对应目录执行，并由 `chior-bridge` 通过 `allowed_roots` 白名单校验边界。
- **低内存与高密度存储**：
  - 浏览器侧：LRU 频道消息缓存（最多保留 8 个活跃视图、非活跃频道自动裁剪至最近 80 条并保留分页游标）、单条消息详情上限、Markdown/代码高亮 LRU 渲染缓存与 vendor 分包。
  - 服务端：SQLite WAL 限流（8 MiB 页缓存、8 MiB WAL 上限、`INCREMENTAL` 自动回收、定时过期会话清理与优雅停机 `TRUNCATE`）、上传临时文件写入完成后发布、下载流式传输、静态资源 `.br`/`.gz` 预压缩直出、Agent 上下文派发后即时释放。
- **单端口部署与多形态交付**：支持 Docker Compose（`node:22-alpine` 多阶段构建 + 非 root 用户 + `/api/health` 探活）以及 Bun 编译的独立原生二进制（`chiorim-server`、`chior-bridge`、`chior-mcp`）。

## 方式一：Docker Compose 一键部署（推荐）

```bash
test -f .env || cp .env.example .env
# 按需修改 .env 中的 CORS_ORIGINS / COOKIE_SECURE / BRIDGE_PUBLIC_URL
docker compose config --quiet
docker compose up -d --build --wait
```

首先限制访问并完成首位管理员注册。默认仅在宿主机 `http://127.0.0.1:3000` 发布端口，SQLite 数据库与上传文件持久化在 Compose 项目下的命名卷 `chiorim_data`（`/data`），容器内存上限默认 `384m`（`NODE_OPTIONS=--max-old-space-size=256`）。

## 方式二：打包与运行原生二进制

需要本机已安装 [Bun](https://bun.sh) 与 pnpm：

```bash
pnpm install
pnpm build:binaries
```

产物输出在 `release/<platform>-<arch>/`：

- `chiorim-server` + `web/`：服务端主程序与预压缩前端静态目录，直接运行 `./chiorim-server` 即可启动（支持 `PORT`、`HOST`、`DATA_DIR`、`WEB_DIST_DIR` 等环境变量）。
- `chior-bridge`：零依赖本机 Agent 守护进程二进制，支持 `add`、`run`、`service install`（自动识别独立二进制，无需系统安装 Node.js）。
- `chior-mcp`：零依赖 stdio MCP Server 二进制。
- `SHA256SUMS.txt`：包含可执行程序、前端与随包文档的校验和。`chiorim-server --version` 查看版本，`chiorim-server restore` 离线恢复可信备份。

## 方式三：源码开发与生产运行

```bash
pnpm install
pnpm dev            # 同时启动后端 (3000) 与前端 (5173)
pnpm typecheck      # 全仓库 TypeScript + Svelte 检查
pnpm test           # 全量 Vitest 测试
pnpm exec playwright install chromium --only-shell  # 首次运行浏览器测试前安装
pnpm test:e2e       # 构建并运行 Chromium 端到端测试
pnpm build          # 构建后端、CLI、前端并生成 .br / .gz 预压缩资源
pnpm test:release   # 用临时目录检查生产入口、重启、Bridge 和恢复
pnpm --filter @chiorim/server start
```

浏览器测试使用随机本地端口、临时数据库和模拟 Bridge，不读取已有工作区，不调用外部模型。复用最新构建可运行 `pnpm exec playwright test`。

## 升级前必读：权限与备份

- **本机执行默认关闭。** 需要本机 Agent、文件工作台或终端时显式设置 `LOCAL_AGENT_ENABLED=true`，并用 `LOCAL_ALLOWED_ROOTS` 限制到独立项目目录。不要把数据目录、主目录或密钥目录作为项目根。目录检查和子进程环境清理不等于系统沙箱。共享环境优先选择独立低权限账号运行的 Bridge。
- 服务器本机目录由管理员绑定，远程目录由管理员或该设备所有者绑定。其他成员仍可按频道授权使用已绑定的工作台。HTTP 入站 IM 回调必须设置独立的 `verify_token`。
- **保持 `PUBLIC_UPLOADS=false`。** 未分享的文件仅上传者可读；分享后依据当前频道权限、头像或共享贴纸引用授权。改为公开模式会使知道链接的人无需登录即可下载，包括私密频道及未发布文件。
- 从 v1.1.0 升级前，请停机保留原数据和密钥。管理员可在运维监控导出数据库与附件，备份包不含原 `APP_SECRET` 或 `.secret`。详见[升级、备份、恢复与回退](docs/BACKUP_RESTORE.md)。

## 从频道开始工作

- 点击频道标题或按 Ctrl/⌘ + K，在项目、频道和成员之间切换。侧栏可以折叠，右侧工具按需打开。刷新时优先打开链接指定的频道，否则恢复当前账号在这个标签页上次访问且仍有权限的频道。
- 在「Agent 管理」添加 Agent 并选择加入的频道。在输入框选择 Agent 会把 @ 提及加到草稿开头，不会直接发送。新建 Agent 时默认只勾选当前未归档的公开频道；从其他会话进入时默认不勾选。可按项目或路径搜索，勾选分组只影响当前匹配项。此处只设置初始成员关系，不改变后续新建公开频道的自动加入规则。
- 「模型与思考」优先定位草稿中提到的 Agent，忽略围栏代码块中的提及。模型超过 8 个时可按名称或 ID 筛选。模型和思考等级按用户、Agent 和频道或讨论串保存。
- 在「添加项目」选设备和目录。项目栏显示执行路径和远程连接状态，可直接打开代码、Git。远程 Git 只读，终端仅限有权限的本机项目。设备离线后，已打开的远程面板会在重连时自动加载。

## 从代码到评审

- 从频道项目栏进入「代码」或「Git」。桌面端拖动分隔条或聚焦后按方向键调整宽度，双击或回车恢复默认。普通和加宽模式按账号分别记住宽度，手机可在面板顶部直接切换。切换面板保留当前频道内最近打开的 10 个文件标签、选区、滚动位置、所选改动和未提交的 Git 说明；离开频道或更换执行目录后清空这些状态。
- 文件树搜索框默认筛选已加载文件，按回车才搜索子目录。每次最多扫描 60 个目录、显示 200 个匹配文件，遇到上限或不可读目录会提示。查找只读目录，不批量下载源码。
- 打开文件后输入行号、范围（如 `410-412`、`#L410-L412`）或文本定位。点击行号选择起点，再按 Shift 点击或使用「选范围」指定结束行。未选择时默认引用前 15 行。
- Git 按已暂存、未暂存、未跟踪分组。可筛选路径、上下切换改动块，点击工作区差异右侧行号打开对应源码。暂存区版本可能与磁盘不同，不提供逐行跳转。
- 「引用」和「评审」只追加到频道草稿，不自动发送。代码引用发送的是所选快照；Diff 评审以文本附上最多 6000 个字符。发送前请检查敏感内容和已有提及。草稿正文会保存在当前浏览器，未发送的代码引用卡片仅保存在内存中。

## 远程设备中心

- 从侧栏「远程设备」或项目栏的设备状态进入。每个远程 Agent 是一个独立连接，即使主机名相同也不会混合项目或任务。
- 搜索主机名、Agent、驱动或项目，展开设备后可添加项目、进入已有频道或打开 Agent 对话。「查看 Agent」直接定位对应配置；Agent 管理支持按在线、离线、已停用筛选。
- 管理员还可查看资源、运行和排队任务。设备状态通过 WebSocket 更新；管理数据只在设备中心打开且页面可见时每 10 秒刷新，也可手动刷新。资源时间以 Bridge 最近一次上报为准，负载不是 CPU 使用率，磁盘可用空间指 Bridge 工作目录所在卷。
- 中止或取消任务前需要确认，仍受原频道访问权限约束。已执行的文件修改不会回滚。使用旧版 Bridge 时部分资源指标可能缺失。

### 断线、排队与重试

- 设备离线或同一 Agent 在当前频道/讨论串忙碌时，尚未派发的远程任务保留在 SQLite 队列。设备恢复或上一项结束后，服务端重新检查频道和发起人权限，再按顺序派发。清除会话也会取消对应排队任务。
- **已派发的任务不自动重跑**。连接替换、断线或服务意外重启后，先检查项目文件、Git 状态和外部操作，再决定是否「重试」。重试会覆盖原回复和执行记录，重新使用原消息，不会重发追加指令。
- 同一 Token 只应在一处运行。新连接完成握手后才接管；被替换的新版 Node Bridge 暂停重连，避免两台设备反复抢占。用 `chior-bridge status` 查看原因，确认已停掉多余实例后，在需要接管的机器上运行 `chior-bridge restart`。普通断线会自动退避重连。

## Pi Agent 接入

先在执行任务的机器上安装并配置 Pi CLI（实测 1.10.0，需支持 RPC 模式、prompt / steer、agent_settled 和 --session-id）。确保运行服务的用户可以在终端调用 pi，并已完成模型登录。

- **本机直连**：先按上文开启服务器本机执行。管理员在「Agent 管理 → 从模板快速创建 → Pi Agent」选择本机直连。模型可留空，或填写 provider/model。建议用 LOCAL_ALLOWED_ROOTS 限制工作目录。
- **远程或 Docker**：创建时选择「远程设备」和 pi 驱动，在运行 Pi 的电脑上执行以下命令，替换地址、一次性 Token、目录和允许触发的用户名。服务端和 Bridge 都需更新。

~~~bash
chior-bridge add --url 'wss://im.example.org' --token 'chior_bot_<Token>' \
  --driver pi --name pi --cwd '~/Projects' --allowed-roots '~/Projects' \
  --allowed-users alice --permission-mode readonly
chior-bridge run
~~~

**运行中追加**：本机和新版 Bridge 上的 Pi 就绪后，任务发起人可以在执行状态栏选择「追加指令」。追加内容在当前会话中可见；「Pi 已接收」只表示已入队，不代表执行完毕，也不会撤销已开始的工具操作。确认丢失会显示「未确认」，断线后不会自动重发。普通新消息仍独立排队。每次任务最多追加 16 条，每条最多 4000 字符。任务结束时，未发出的追加草稿可在原回复下找回，仅保存在页面内存中。

每个任务独占一个 RPC 子进程，直到 Pi 发出 `agent_settled` 后关闭。跨任务按 Agent 和频道或讨论串恢复独立会话，不复用旧的工作目录、权限或进程环境。Pi 通过标准输入接收消息，不会续接终端里最近的交互会话。默认和 readonly 只启用 read、grep、find、ls；auto 使用 Pi 的默认工具，可能执行命令或写入文件。所有模式均禁用扩展、MCP 与项目配置自动信任。目录白名单限定工作目录，**不是系统沙箱**，请只向可信成员开放，必要时使用独立系统账号或容器隔离。

## 本机多文件夹 Agent 接入

```bash
chior-bridge add \
  --url 'ws://127.0.0.1:3000' \
  --token 'chior_bot_<Token>' \
  --driver 'codex' \
  --name 'codex' \
  --cwd '~/Documents/Codes' \
  --allowed-roots '~/Documents/Codes'

chior-bridge service install
chior-bridge status
```

## 作为 Hermes Agent 原生聊天平台接入

如果你使用 [Hermes Agent](https://github.com/NousResearch/hermes-agent)，可以直接把 ChlorIM 安装为 `hermes gateway` 的原生平台适配器（与 Telegram / Discord / Slack 平级）：

```bash
bash packages/hermes-adapter/install.sh
export CHLORIM_URL='http://127.0.0.1:3000'
export CHLORIM_BOT_TOKEN='chior_bot_<Token>'
export CHLORIM_ALLOWED_ROOTS='~/Documents/Codes'
hermes plugins enable chlorim
hermes gateway status
```

详见 [packages/hermes-adapter/README.md](./packages/hermes-adapter/README.md)。

更多接口、WebSocket 协议与环境变量说明见 [docs/BACKEND_API.md](./docs/BACKEND_API.md)。
