# ChiorIM 前端易用性优化执行计划

> **致执行者：**
>
> 用户把重要的任务交给你，是因为他相信你。要配得上这份信任。别敷衍了事，别贪图省事。每一次交流、每一项任务，都是展示你能力的机会。你能把工作做得非常出色，那为什么只求及格就好？

---

## 0. 必读：工作规则（违反任意一条视为任务失败）

1. **按阶段顺序执行**，每个阶段完成后先跑完「验证」小节里的全部命令，再进入下一阶段。不允许跳过，也不允许"先全部写完再统一修"。
2. **不删除任何现有功能**。投票、贴纸、看板、Council、定时发送、IM 桥接、Skill 都要保留。本计划只做**重新组织、简化入口、补足反馈**。语音消息和语音转文字已经删除，**不要加回来**。
3. **不新增运行时依赖**，除非本计划明确允许。图标继续用 `lucide-svelte`。
4. **不改服务端 API 的契约**（`apps/server`、`packages/shared` 的 schema）。如果某项必须改后端，停下来，在 PR 描述里写明原因，不要擅自改。
5. **颜色只用 `app.css` 里已有的语义令牌**（`--text`、`--muted`、`--accent`、`--surface`、`--stroke` 等），禁止写新的十六进制色值。不要使用 `--ink`、`--text-1`、`--bg-1` 这类别名令牌。
6. **所有用户可见文案用简体中文**，语气简洁，不加感叹号，不用"您"，统一用"你"。
7. **每个阶段单独提交一次 commit**，commit message 格式：`ux(phase-N): 简述`。
8. **不留 TODO、不注释掉旧代码**。旧代码要么删掉，要么保留在用；不允许出现 `// old:`、`// TODO` 之类的残留。
9. 写完代码后**自己用浏览器实际点一遍**本阶段的每个验收项（深色和浅色主题各一遍，宽度 1440px 和 390px 各一遍），不能只靠类型检查。
10. 不确定的地方**写进 PR 描述的"待确认"列表**，不要自己猜一个方案硬做。

### 环境与命令

- 包管理器是 pnpm（monorepo）。前端位于 `apps/web`（SvelteKit 2 + Svelte 5 runes + Tailwind 4，`adapter-static`）。
- 开发：`pnpm dev`（server 在 3000，web 在 5173，并代理 `/api`、`/ws`、`/uploads`）。
- 类型检查：`pnpm typecheck`。如果 pnpm 不可用，就分别运行 `npx tsc -p tsconfig.check.json` 和 `cd apps/web && ./node_modules/.bin/svelte-kit sync && ./node_modules/.bin/svelte-check --tsconfig ./tsconfig.json`。
- 测试：`pnpm test`（vitest，只有服务端测试，需要绑定本地端口）。
- 构建：`pnpm build`。
- **每个阶段的硬性门槛**：`svelte-check` 0 error、0 warning；`tsc` 通过；`pnpm test` 全绿；`pnpm build` 成功。

### 关键文件速查

| 文件 | 作用 |
|---|---|
| `apps/web/src/lib/stores/workspace.svelte.ts` | 全局状态（1300+ 行，本计划**不拆分**，只做必要的小改） |
| `apps/web/src/lib/components/ChatWorkspace.svelte` | 主布局：频道头部、右栏、弹窗调度 |
| `apps/web/src/lib/components/Sidebar.svelte` | 左侧栏 |
| `apps/web/src/lib/components/MessageFeed.svelte` | 消息列表 |
| `apps/web/src/lib/components/MessageRow.svelte` | 单条消息与悬浮操作栏 |
| `apps/web/src/lib/components/Composer.svelte` | 输入框 |
| `apps/web/src/lib/dialogs/SettingsCenter.svelte` | 设置中心外壳 |
| `apps/web/src/lib/dialogs/*.svelte` | 各设置面板 |
| `apps/web/src/lib/lazy.ts` | 动态导入注册表 |
| `apps/web/src/app.css` | 全局样式与设计令牌 |

---

## 阶段 1：设置中心重构（最高优先级）

### 问题
- 「工作区与 Agent」一个分组里塞了 10 项，管理员专属项用 `{#if isAdmin}` 零散插在中间。
- 导航文字和右侧标题不一致：「Skill 模板库」打开后标题是「Skill 与提示词模板库」；「用量与权限策略」打开后是「Token 账单与权限策略」；「角色与频道权限」后面还多了「（Discord 模式）」。
- 权限设置分散在 3 个地方：`Governance.svelte` 里的"目录与频道命令权限策略矩阵"、`Roles.svelte`、`Channels.svelte` 里嵌的 `ChannelPermissions.svelte`。
- 「外观与提醒」把主题、布局、免打扰、消息提醒、Web Push 混在一页。
- 13 个导航按钮全是手写的，标题靠一长串三元表达式拼出来。

### 1.1 新建设置注册表 `apps/web/src/lib/settings-registry.ts`

```ts
import type { Component } from 'svelte'
import { Activity, Bell, Bot, Clock, Coins, KeyRound, Palette, Plug, Server, Share2, Shield, ShieldCheck, Sparkles, UserRound } from 'lucide-svelte'

export type SettingsGroupId = 'account' | 'ai' | 'admin' | 'integrations'
export type SettingsTab =
  | 'profile' | 'security' | 'appearance' | 'notifications'
  | 'bots' | 'providers' | 'skills' | 'automations'
  | 'members' | 'roles' | 'usage'
  | 'im_bridges' | 'bridge' | 'ops'

export type SettingsEntry = {
  id: SettingsTab
  group: SettingsGroupId
  label: string            // 导航和页面标题共用这一个字段，禁止另起标题
  description: string      // 显示在页面标题下面的一行说明
  icon: Component<any>
  adminOnly?: boolean
  scope: 'personal' | 'workspace'
  keywords: string[]       // 供搜索使用，至少 3 个
}

export const SETTINGS_GROUPS: { id: SettingsGroupId; label: string; adminOnly?: boolean }[] = [
  { id: 'account', label: '我的账号' },
  { id: 'ai', label: 'AI 与自动化' },
  { id: 'admin', label: '工作区管理', adminOnly: true },
  { id: 'integrations', label: '集成与运维', adminOnly: true },
]
```

每个条目的 `label` 必须严格使用下表：

| id | group | label | scope | adminOnly | 对应面板 |
|---|---|---|---|---|---|
| profile | account | 个人资料 | personal | | `Profile.svelte` |
| security | account | 账号与安全 | personal | | `Security.svelte` |
| appearance | account | 外观 | personal | | `Appearance.svelte`（拆分后只留主题、聊天布局） |
| notifications | account | 通知 | personal | | **新建** `Notifications.svelte`（从 Appearance 移入免打扰、消息提醒、Web Push） |
| bots | ai | Bots 与 Agents | workspace | | `Bots.svelte` |
| providers | ai | 模型服务 | workspace | | `Providers.svelte` |
| skills | ai | Skill 模板 | workspace | | `Skills.svelte` |
| automations | ai | 自动化任务 | workspace | | `Automations.svelte` |
| members | admin | 成员与邀请 | workspace | ✓ | `MembersInvites.svelte` |
| roles | admin | 角色与权限 | workspace | ✓ | **新建** `Permissions.svelte`（见 1.4） |
| usage | admin | 用量与预算 | workspace | ✓ | `Governance.svelte`（去掉权限矩阵后重命名为 `Usage.svelte`） |
| im_bridges | integrations | 外部 IM 桥接 | workspace | ✓ | `ImBridges.svelte` |
| bridge | integrations | Bridge 与 MCP 接入 | workspace | ✓ | `BridgeGuide.svelte` |
| ops | integrations | 运维与备份 | workspace | ✓ | `OpsMonitor.svelte` |

> 注意：`governance` 这个 tab id 要改名为 `usage`。全局搜索 `'governance'` 和 `settingsTab`，把所有引用一起改掉；`SettingsTab` 类型从 `workspace.svelte.ts` 移到注册表里，store 改为 import 它。`bridge` 从普通用户可见变为仅管理员可见，**这一条写进 PR"待确认"列表**，等用户拍板。

### 1.2 重写 `SettingsCenter.svelte`
- 导航从 `SETTINGS_GROUPS` × `SETTINGS` 生成。管理员分组对非管理员**整组不渲染**，不要留空标题。
- 页面标题直接用 `entry.label`，标题下方用 `<p class="muted">` 显示 `entry.description`。
- `scope === 'workspace'` 时，在标题旁边显示一个小标签「影响所有成员」（新增 `.scope-tag` 样式，用 `--accent-soft` 背景、`--accent-text` 文字）。
- 删掉现在那串三元表达式和所有手写的导航按钮。
- 导航按钮加上 `aria-current="page"`。
- 非管理员通过 URL 或代码进入 adminOnly 的 tab 时，自动回退到 `profile`。

### 1.3 设置搜索
- 导航顶部加一个搜索框（placeholder：「搜索设置」），按 `label`、`description`、`keywords` 做不区分大小写的包含匹配。
- 有输入时，导航只显示匹配到的条目（保留分组标题，空分组隐藏）；没有结果时显示「没有匹配的设置」。
- 按 `↓`/`↑` 在结果中移动，`Enter` 打开，`Esc` 先清空搜索，再按一次才关闭弹窗。
- 打开设置中心时**不要**自动聚焦搜索框（避免手机上弹出键盘）；桌面端可以按 `/` 聚焦。

### 1.4 合并权限页 `Permissions.svelte`
- 页面内分 3 个标签：「角色」「频道覆盖」「命令策略」。
  - 「角色」：现有 `Roles.svelte` 的全部内容，直接嵌入。
  - 「频道覆盖」：顶部放一个频道下拉框（列出非 DM 频道），选中后渲染 `ChannelPermissions.svelte`，传入 `channel` 属性。
  - 「命令策略」：把 `Governance.svelte` 中"目录与频道命令权限策略矩阵"这一整段（从对应的 `<h3>` 到该区块结束，连同它用到的 state 和函数）**剪切**过来，抽成 `PolicyMatrix.svelte`。
- `Channels.svelte` 里原来直接嵌入的 `<ChannelPermissions>` 换成一行说明和一个按钮「在设置中编辑此频道权限」。点击后打开设置中心的 `roles` 页，自动切到「频道覆盖」标签，并预选当前频道。为此在 store 里加一个字段 `settingsIntent = $state<{ channelId?: string; subTab?: string } | null>(null)`，`Permissions.svelte` 挂载时读取后清空。
- 剪切完以后 `Governance.svelte`（重命名为 `Usage.svelte`）里**不能**再有任何权限相关代码。

### 1.5 拆分外观和通知
- 新建 `Notifications.svelte`，把 `Appearance.svelte` 里「全局免打扰（DND）」「消息提醒」「PWA 后台离线推送」三段（模板、state、函数、onMount 逻辑）原样迁过去。
- `Appearance.svelte` 只留「界面主题」「聊天消息布局」。
- 把「PWA 后台离线推送（Web Push）」这个标题改成「手机与后台推送」，并在下面补一行说明：「关闭浏览器标签后仍能收到 @提及 和私信提醒」。

### 1.6 统一保存方式
- 规则：**开关、单选、下拉框**改完立即保存，成功后调用 `workspace.toast('已保存', 'success')`；失败时把控件回滚到原值，并 toast 错误信息。
- **文本类表单**（个人资料、密码、Bot 编辑、Provider 编辑等）统一在表单底部放一个吸底操作栏：左边显示「有未保存的修改」（仅在有改动时显示），右边是「放弃」「保存」两个按钮。
- 新建 `apps/web/src/lib/components/settings/SaveBar.svelte`，props：`dirty: boolean`、`busy: boolean`、`onSave()`、`onReset()`。
- 有未保存修改时切换 tab 或关闭设置中心，要用 `workspace.confirm({ title: '放弃未保存的修改？', ... danger: true })` 二次确认。实现方式：在 store 加一个 `settingsDirty = $state(false)`，面板负责写入，`SettingsCenter` 在 `pick()` 和 `close` 前检查。
- 逐个面板检查并改造：Profile、Security、Appearance、Notifications、Bots/BotEditor、Providers、Skills、Automations、MembersInvites、Roles、ImBridges。在 PR 描述里列一张表，写明每个面板属于哪种保存方式。

### 1.7 公共布局组件
- 新建 `apps/web/src/lib/components/settings/SettingsSection.svelte`（props：`title`、`description?`，加一个 `actions` snippet）和 `SettingRow.svelte`（props：`label`、`hint?`，控件放在 children snippet 里）。
- 把各面板里现有的 `settings-card` / `settings-card-head` / `settings-section-stack` 结构**全部**换成这两个组件。换完后，在 `apps/web/src/lib/dialogs` 下 grep `settings-card` 应该没有结果，`app.css` 里相应的旧样式也一并删掉。

### 1.8 URL 深链
- 打开设置时把地址改成 `#settings/<tab>`，用 `history.replaceState`，**不要**产生新的历史记录；关闭时清掉 hash。
- 应用启动时，如果 hash 是 `#settings/<合法 tab>` 且已登录，就自动打开对应页面。
- 监听 `hashchange`，这样手动改 hash 也能切换页面。

### 1.9 窄屏布局（≤ 720px）
- 设置中心改为两级页面：先显示导航列表（全屏），点进某一项后显示内容页，左上角有「‹ 设置」返回按钮。
- 关闭按钮在两级页面上都可见。

### 阶段 1 验收
- [ ] 普通用户看到 2 个分组、8 项；管理员看到 4 个分组、14 项（`bridge` 待确认）。
- [ ] 任意一项，导航文字和页面标题完全一致。
- [ ] 搜索「密码」→ 账号与安全；「推送」→ 通知；「预算」→ 用量与预算；「权限」→ 角色与权限。
- [ ] 在频道设置中点「在设置中编辑此频道权限」，能直接打开对应频道的覆盖设置。
- [ ] 改了个人资料但没保存时关闭设置中心，会弹出确认框。
- [ ] 打开 `http://localhost:5173/#settings/providers` 会直接进入模型服务页。
- [ ] 390px 宽度下能正常进入、返回、关闭。
- [ ] `grep -rn "settings-card" apps/web/src` 无结果。

---

## 阶段 2：频道头部与右栏

### 问题
频道头部最多会同时出现约 12 个图标按钮（代码、Git、终端、记忆、Artifacts、看板切换、置顶、文件、通知、搜索、频道设置、右栏切换），而且只有 `title` 提示，新用户看不懂。

### 2.1 头部按钮分级
- **常驻**（最多 4 个）：搜索、置顶（带数字角标）、成员/右栏切换、「更多」（`MoreHorizontal`）。看板频道额外常驻「卡片/列表」切换。
- **工作台组**（代码、Git、终端）：仅当 `canUseWorkbench` 为真时，合并成**一个**带下拉的按钮「工作台」（图标 `Code2`）。下拉菜单每一行是"图标 + 文字 + 一行灰色说明"：
  - 代码 — 浏览频道工作目录的文件
  - Git 改动 — 查看未提交的 diff
  - 终端 — 在工作目录打开终端（仅 `canOpenTerminal` 时显示）
- **「更多」菜单**：共享记忆、Artifacts 画布、频道文件、通知设置（显示当前级别，如「通知：仅 @我」）、频道设置。每项都要有图标和文字。
- 菜单用一个新的通用组件 `apps/web/src/lib/components/Menu.svelte`：
  - props：`items: { id; label; hint?; icon?; danger?; disabled?; onSelect }[]`，再加一个 `trigger` snippet。
  - 键盘：触发按钮上按 `Enter`/`Space`/`↓` 打开；`↑`/`↓` 移动；`Enter` 选中；`Esc` 关闭并把焦点还给触发按钮；点外部关闭。
  - ARIA：触发按钮 `aria-haspopup="menu"` 和 `aria-expanded`；列表 `role="menu"`；每项 `role="menuitem"`。
  - 位置：默认右对齐向下展开，超出视口时自动翻到上方。
- 当前打开的右栏对应的菜单项要高亮（`aria-checked` 或用左侧竖条表示）。

### 2.2 右栏
- 右栏标题区左侧显示当前面板名称，右侧放关闭按钮；**新增**一个下拉，可以直接切换到其他右栏面板，不用回头部再找。
- 记住每个频道最后一次打开的右栏面板（存进 `localStorage`，key：`chior-right-mode:<channelId>`）。切回该频道时恢复，但 `thread` 模式不恢复。
- 窄屏下右栏是全屏抽屉，左上角显示返回箭头（`ArrowLeft`），不要显示 `X`。

### 阶段 2 验收
- [ ] 1440px 宽度下，非工作台频道的头部图标 ≤ 5 个，工作台频道 ≤ 6 个。
- [ ] 所有原有入口都还能找到（逐个列在 PR 描述里，写出新路径）。
- [ ] 只用键盘就能打开「更多」并进入每一项。
- [ ] 切换频道后再切回来，右栏面板能恢复。

---

## 阶段 3：消息操作栏

### 问题
鼠标悬停时操作栏最多有 10 个按钮（👍、表情、引用、转发、Thread、分叉、重新生成、编辑、删除、更多），视觉噪音大，而且「分叉」这类功能没有任何说明。

### 3.1 精简悬浮栏
- 悬浮栏只保留：**表情回应、回复 Thread、引用回复、更多（⋯）**。如果是自己发的消息，再加一个**编辑**。
- 其余操作（转发、分叉、重新生成、复制文本、复制链接、置顶、收藏、标记未读、删除）放进「更多」，复用阶段 2 的 `Menu.svelte`，按下面分组，组间用分隔线：
  1. 复制文本 · 复制消息链接 · 转发
  2. 置顶 / 取消置顶 · 收藏 / 取消收藏 · 标记为未读（如果 store 里已有对应能力才加，**没有就不要新增后端调用**，写进待确认）
  3. 从这里分叉（hint：以此消息为起点新开一个对话分支）· 重新生成（仅 Bot 消息）
  4. 删除（`danger`）
- 右键菜单 `MessageContextMenu.svelte` 改为复用同一份菜单项定义：在 `MessageRow.svelte` 里写一个 `buildMessageActions(message)`，悬浮栏的「更多」和右键菜单共用它。
- 移动端：长按（≥ 450ms，手指移动不超过 10px）弹出底部动作面板（bottom sheet），内容和菜单相同，顶部加一排常用表情。移除现在 `mobileActions` 的展开方式。

### 3.2 删除改为可撤销
- 删除自己的单条消息（没有 Thread 回复）时**不再弹确认框**。消息先在界面上隐藏，同时 toast「已删除 · 撤销」，持续 5 秒；5 秒后才真正调用删除接口。点「撤销」则恢复显示，不调用接口。
- 有 Thread 回复的消息仍然保留确认框。
- `Toast` 类型需要加一个可选字段 `action?: { label: string; run: () => void }`，toast 渲染处相应支持（在 `+page.svelte` 中）。
- 页面卸载或切换频道时，待删除的消息要立即提交（不能丢失）。

### 阶段 3 验收
- [ ] 悬浮栏 ≤ 5 个按钮。
- [ ] 右键菜单和「更多」菜单的内容完全一致。
- [ ] 删除后 5 秒内点撤销，消息恢复，且 Network 面板里没有出现 DELETE 请求。
- [ ] 手机宽度下长按能弹出底部面板。

---

## 阶段 4：输入框（Composer）

### 4.1 工具栏
- 常驻：附件、表情、@提及、发送。「更多」里放：斜杠命令、投票、定时发送，**每项都要有文字标签**（目前「更多」面板里只有图标）。
- 「更多」面板改用 `Menu.svelte`，不再用自己实现的 `.composer-more-panel`。

### 4.2 发送反馈
- 发送失败的消息（`pending.state === 'failed'`）在消息下方显示红色小字「发送失败」，旁边有「重试」「删除」两个按钮。先确认 `MessageFeed.svelte` 里 pending 行的渲染情况，缺什么补什么。
- `unconfirmed` 状态显示灰色「发送中…」，超过 10 秒改为「网络较慢，仍在尝试」。

### 4.3 提示与快捷键
- 输入框获得焦点且内容为空时，在输入框下方显示一行淡色提示：`Enter 发送 · Shift+Enter 换行 · / 命令 · @ 提及`。用户输入后隐藏。宽度 < 720px 时不显示。
- 在「外观」设置中新增一个开关「按 Enter 发送」（默认开）。关闭后改为 `Ctrl/⌘+Enter` 发送、`Enter` 换行。存进 `localStorage`，key：`chior-enter-send`。提示文字随设置变化。
- 拖拽文件进入输入区时，显示整块遮罩「松开以上传」（检查现在 `drag` 状态的视觉效果是否足够明显，不够就加强）。
- 粘贴图片后，在输入框上方显示缩略图，可以单独移除。

### 4.4 草稿可见性
- 有草稿但当前没打开的频道，在左侧栏频道名后面显示一个小铅笔图标（`PencilLine`，12px，`--muted` 颜色），`title="有未发送的草稿"`。

### 阶段 4 验收
- [ ] 「更多」里每项都有文字标签。
- [ ] 断网后发消息能看到「发送失败 · 重试」，恢复网络后点重试能成功。
- [ ] 关闭「按 Enter 发送」后，Enter 换行、⌘+Enter 发送。
- [ ] 有草稿的频道在侧栏有铅笔图标。

---

## 阶段 5：连接状态、空状态与加载

### 5.1 连接状态
- 现在只有侧栏里一个小圆点。改为：当 `workspace.connection === 'reconnecting'` 持续 **超过 2 秒**时，在消息区顶部显示一条横幅：「连接已断开，正在重连…」，带一个「立即重连」按钮（只有 store 里有可调用的重连方法时才加；没有就只显示文字，并写进待确认）。
- 如果有 pending 消息，横幅追加「· N 条消息待发送」。
- 恢复连接后横幅改为绿色「已重新连接」，2 秒后自动消失。
- 横幅使用 `role="status"` 和 `aria-live="polite"`。

### 5.2 空状态
逐个补齐。每个空状态 = 图标（24px，`--muted`）+ 一句话标题 + 一句说明 + 可选的主操作按钮。新建通用组件 `EmptyState.svelte`。

| 位置 | 标题 | 说明 | 操作 |
|---|---|---|---|
| 新频道没有消息 | 这里还没有消息 | 发第一条消息，或 @ 一个 Bot 开始协作 | — |
| Thread 没有回复（现在是「暂无回复」） | 还没有回复 | 在下方输入框回复这条消息 | — |
| 置顶为空 | 没有置顶消息 | 在消息的「更多」菜单里选择「置顶」 | — |
| 文件为空 | 还没有文件 | 拖拽文件到输入框即可上传 | — |
| 收藏为空 | 没有收藏 | 在消息的「更多」菜单里选择「收藏」 | — |
| 搜索无结果 | 没有找到相关消息 | 换个关键词，或去掉筛选条件 | 清除筛选 |
| 收件箱为空 | 全部处理完了 | 新的 @提及 和回复会出现在这里 | — |
| 未选择频道（`workspace-empty`） | 选择一个频道开始 | 从左侧选择频道，或新建一个 | 新建频道 |

### 5.3 加载态
- 首次加载频道消息时，显示 6 行消息骨架（头像圆 + 两条灰条，宽度在 40%–80% 之间交替），代替 spinner。
- 加载更早的消息时，在顶部显示一行小号「正在加载更早的消息…」。
- 骨架动画遵守 `prefers-reduced-motion`。

### 阶段 5 验收
- [ ] 在 DevTools 中设为 Offline 后，2 秒左右出现横幅；恢复网络后出现绿色提示，随后自动消失。
- [ ] 表中 8 处空状态全部实现，文案与表格一致。
- [ ] 切换到从未打开过的频道时能看到骨架。

---

## 阶段 6：左侧栏与导航

### 6.1 快速切换
- `⌘K` / `Ctrl+K` 现在打开的是消息搜索。改为**快速切换器**：默认列出最近访问的 8 个频道和私信，输入时模糊匹配频道名和成员名。第一项固定为「在消息中搜索 “xxx”」，选中后打开原来的搜索弹窗并带入关键词。
- 最近访问记录存进 `localStorage`，key：`chior-recent-channels`，最多 20 条。
- 新建 `QuickSwitcher.svelte`，放进 `lazy.ts` 懒加载。

### 6.2 键盘导航
- `Alt+↑` / `Alt+↓`：切换到上一个 / 下一个频道（按侧栏显示顺序）。
- `Alt+Shift+↑` / `Alt+Shift+↓`：切换到上一个 / 下一个**有未读**的频道。
- `Esc`：在频道里时，依次关闭最上层的浮层 → 右栏 → 回复引用状态。
- `?`（焦点不在输入框时）：打开快捷键帮助弹窗，列出全部快捷键。新建 `ShortcutsHelp.svelte`，复用 `Dialog.svelte`。
- 所有快捷键集中定义在 `apps/web/src/lib/shortcuts.ts`，帮助弹窗从这里生成，不能出现写两份的情况。

### 6.3 侧栏
- 未读频道名加粗；有 @我 的未读显示红色数字角标，其他未读只显示一个小圆点。先检查现有实现，缺什么补什么。
- 分组（文件夹）可以折叠，折叠状态存进 `localStorage`。如果已经实现，就确认折叠状态是否会持久化。
- 静音的频道整体使用 `--muted` 颜色，并显示 `BellOff` 小图标。

### 阶段 6 验收
- [ ] ⌘K 打开切换器，输入频道名后回车即可跳转；选第一项会进入消息搜索。
- [ ] `?` 能打开帮助，内容和 `shortcuts.ts` 一致。
- [ ] `Alt+Shift+↓` 能跳到下一个未读频道。

---

## 阶段 7：可读性与触控

- 把 `app.css` 中所有小于 11px 的 `font-size` 提到 11px（badge 角标可以保留 10px，但要加 `font-weight: 700`）。改完后用 `grep -nE 'font-size: ?(9|10\.?5?)px' apps/web/src/app.css` 复查，只允许 badge 保留 10px。
- 在 `(hover: none)` 媒体查询下，把 `.icon-button` 的最小尺寸设为 40×40px（视觉图标大小不变，只扩大点击区域）。
- 用对比度工具检查浅色主题下 `--muted`（`#4b665d`）在 `--surface`（`#e6efec`）上的对比度。如果低于 4.5:1，**只允许**把 `--muted` 调深，并在 PR 中写明前后数值。深色主题同理。
- 所有只有图标的按钮必须同时有 `aria-label` 和 `title`。全量 grep `class="icon-button"`，逐个检查。

### 阶段 7 验收
- [ ] grep 复查通过。
- [ ] 在 iPhone 尺寸的模拟器里，图标按钮都能轻松点中。
- [ ] PR 中附上对比度检查结果。

---

## 最终交付物

1. 7 个 commit，对应 7 个阶段。
2. PR 描述包括：
   - 每个阶段的改动摘要；
   - **入口迁移表**：每个被移动的功能入口的旧位置 → 新位置；
   - 设置面板保存方式表（阶段 1.6）；
   - 「待确认」列表；
   - 每个阶段在 1440px 和 390px 下的截图（深色、浅色主题各一张）。
3. `svelte-check` 0 error、0 warning；`tsc` 通过；`pnpm test` 全绿；`pnpm build` 成功。把这四条命令的最终输出贴在 PR 末尾。

> 再说一遍：每一条验收项都要亲自在浏览器里验证过才能打勾。打勾却没做到，比没做更糟。
