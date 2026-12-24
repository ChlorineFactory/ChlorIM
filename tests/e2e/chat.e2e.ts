import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test as base, expect, type Page } from '@playwright/test'
import { WebSocket } from 'ws'
import { createChiorServer } from '../../apps/server/src/server.js'
import type { BridgeDown, BridgeUp, Channel } from '@chiorim/shared'

type Chat = {
  url: string
  general: string
  post: (path: string, data: object) => Promise<Record<string, string>>
}

const test = base.extend<{ chat: Chat }>({
  chat: async ({ page }, use) => {
    const dataDir = mkdtempSync(join(tmpdir(), 'chiorim-browser-'))
    const app = createChiorServer({
      dataDir, rateLimit: false, localAgent: { enabled: false }, webDistDir: resolve('apps/web/dist'),
    })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    try {
      app.server.listen(0, '127.0.0.1')
      await once(app.server, 'listening')
      const url = 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port
      const post = async (path: string, data: object) => {
        const response = await page.request.post(url + '/api' + path, { data })
        await expect(response).toBeOK()
        return response.json()
      }
      await post('/auth/register', { username: 'alice', display_name: 'Alice', password: 'fixture-password' })
      const channels: Channel[] = await (await page.request.get(url + '/api/channels')).json()
      const general = channels.find(row => row.name === 'general')!.id
      await use({ url, post, general })
      expect(errors).toEqual([])
    } finally {
      await page.close()
      await app.close()
      rmSync(dataDir, { recursive: true, force: true })
    }
  },
})

async function openChannel(page: Page, url: string, id: string) {
  await page.goto(url + '/?channel=' + id)
  await expect(page.locator('.chat-header')).toBeVisible()
  await expect(page).toHaveURL(url + '/')
  return page.locator('.chat-main .composer textarea')
}

async function device(chat: Chat) {
  const bot = await chat.post('/bots', { mode: 'bridge', username: 'remote_pi', display_name: 'Remote Pi', driver_hint: 'pi' })
  const connect = async () => {
    const ws = new WebSocket(chat.url.replace('http:', 'ws:') + '/ws/bridge', {
      headers: { Authorization: 'Bearer ' + bot.bot_token },
    })
    const frames: BridgeDown[] = []
    const send = (event: BridgeUp) => ws.send(JSON.stringify(event))
    ws.on('message', raw => {
      const frame: BridgeDown = JSON.parse(raw.toString())
      frames.push(frame)
      if (frame.type === 'ping') send({ type: 'pong' })
      if (frame.type === 'models.list') send({
        type: 'models.list.result', request_id: frame.request_id,
        catalog: { default_model: 'vendor/m0', models: Array.from({ length: 12 }, (_, i) => ({
          id: 'vendor/m' + i, label: 'Model ' + i, reasoning_efforts: ['low', 'high'],
        })) },
      })
      if (frame.type === 'fs.list') send({
        type: 'fs.list.result', request_id: frame.request_id, path: '', parent: null,
        entries: [{ name: 'demo', path: '/demo', kind: 'dir' }],
      })
      if (frame.type === 'fs.tree') {
        const sub = frame.path === '/demo/src'
        send({
          type: 'fs.tree.result', request_id: frame.request_id, path: frame.path ?? '/demo', parent: sub ? '/demo' : null,
          entries: sub ? [{ name: 'main.ts', path: '/demo/src/main.ts', kind: 'file', size: 8200 }] : [
            { name: 'src', path: '/demo/src', kind: 'dir' },
            { name: '界面.ts', path: '/demo/界面.ts', kind: 'file', size: 3 },
          ],
        })
      }
      if (frame.type === 'fs.read') {
        const content = frame.path.endsWith('/main.ts')
          ? Array.from({ length: 500 }, (_, i) => 'const value' + (i + 1) + ' = ' + (i + 1)).join('\n')
          : 'export const label = "界面"'
        send({ type: 'fs.read.result', request_id: frame.request_id, path: frame.path, content,
          size: Buffer.byteLength(content), binary: false, truncated: false })
      }
      if (frame.type === 'git.exec') {
        const status = '# branch.head main\n1 MM N... 100644 100644 100644 abc def web/src/main.ts\n? web/界面.ts\n'
        const diff = '--- a/src/main.ts\n+++ b/src/main.ts\n@@ -410 +410 @@\n-const value410 = 0\n+' +
          (frame.staged ? 'const change = 1' : 'const value410 = 410') + '\n@@ -490 +490 @@\n-old\n+new\n'
        send({ type: 'git.exec.result', request_id: frame.request_id, ok: true, channel_prefix: 'web/', stderr: '',
          stdout: frame.op === 'status' ? status : frame.path?.endsWith('界面.ts') ? '' : diff })
      }
    })
    await once(ws, 'message')
    send({ type: 'bridge.hello', driver: 'pi', session_model_options: true, pi_steering: true, hostname: 'fixture', cwd: '/demo', allowed_roots: ['/demo'] })
    return { ws, frames, send }
  }
  return { bot, connect }
}

test('手机端草稿刷新后保留，可以从快捷操作引用回复', async ({ page, chat }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  const input = await openChannel(page, chat.url, chat.general)
  await input.fill('第一条消息')
  await page.reload()
  await expect(input).toHaveValue('第一条消息')
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  const first = page.locator('[data-message-id]').filter({ hasText: '第一条消息' })
  await first.getByRole('button', { name: '更多消息操作' }).click()
  const sheet = page.getByRole('dialog', { name: '消息操作' })
  await expect(sheet.getByRole('button', { name: '在讨论串中回复' })).toBeInViewport()
  await sheet.getByRole('button', { name: '引用回复' }).click()
  await expect(page.locator('.composer-reply')).toContainText('第一条消息')
  await input.fill('收到')
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect(page.locator('.quote-banner')).toContainText('第一条消息')
  await expect(input).toHaveValue('')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('查看执行记录时保留阅读位置，工具完成后可停止下一轮', async ({ page, chat }) => {
  const { bot, connect } = await device(chat)
  await page.setViewportSize({ width: 390, height: 640 })
  const { frames, send } = await connect()
  const room = await chat.post('/channels/dm', { target_user_id: bot.user_id })
  const input = await openChannel(page, chat.url, room.id)
  const runs = () => frames.filter(frame => frame.type === 'run.start')
  await input.fill('检查项目')
  await input.press('Enter')
  await expect.poll(() => runs().length).toBe(1)
  const run_id = runs()[0].run_id
  const tool = { id: 'read-1', name: 'read', input: { path: 'README.md' } }
  send({ type: 'run.delta', run_id, part: 'thinking', delta: '查看项目说明' })
  send({ type: 'run.delta', run_id, part: 'tool_start', tool: { ...tool, status: 'running' } })
  const panel = page.getByRole('region', { name: 'Agent 执行状态' }).first()
  await expect(panel).toContainText('正在调用 read')
  send({ type: 'run.delta', run_id, part: 'tool_end', tool: { ...tool, status: 'done', output: '文件内容'.repeat(160) } })
  send({ type: 'run.delta', run_id, part: 'text', delta: '检查完成' })
  send({ type: 'run.done', run_id })
  await expect(panel).toContainText('执行记录')
  await expect(panel.locator('pre')).toHaveCount(0)
  await panel.getByRole('button', { name: /执行记录/ }).click()
  await panel.locator('summary').filter({ hasText: 'read' }).click()
  await expect(panel.getByText(/文件内容/)).toBeVisible()
  await expect(panel.getByRole('button', { name: /执行记录/ })).toBeInViewport()
  await expect(panel.getByText(/README.md/)).toBeVisible()
  await panel.getByRole('button', { name: /执行记录/ }).click()
  await input.fill('继续')
  await input.press('Enter')
  await expect.poll(() => runs().length).toBe(2)
  send({ type: 'run.delta', run_id: runs()[1].run_id, part: 'text', delta: '长消息内容。'.repeat(240) })
  await expect(page.getByText(/长消息内容/)).toBeVisible()
  const stop = page.getByRole('button', { name: '停止', exact: true })
  await expect(stop).toBeInViewport()
  await stop.click()
  await expect.poll(() => frames.some(f => f.type === 'run.abort' && f.run_id === runs()[1].run_id)).toBe(true)
  await expect(page.getByText('已停止', { exact: true })).toBeVisible()
})

test('远程项目重连后恢复文件树，不提供终端', async ({ page, chat }) => {
  const { bot, connect } = await device(chat)
  const { ws } = await connect()
  await expect.poll(async () => {
    const list = await (await page.request.get(chat.url + '/api/bridges')).json()
    return list[0]?.hostname
  }).toBe('fixture')
  const folder = await chat.post('/workspaces', {
    name: 'Demo', host_bot_id: bot.user_id, work_dir: '/demo', create_default_channel: false,
  })
  const room = await chat.post('/channels', { name: 'web', type: 'public', workspace_id: folder.id })
  await openChannel(page, chat.url, room.id)
  const bar = page.getByRole('group', { name: '项目工作台' })
  await expect(bar).toContainText('在线')
  await expect(bar.getByRole('button', { name: '终端' })).toHaveCount(0)
  await bar.getByRole('button', { name: '代码' }).click()
  const file = page.getByText('界面.ts', { exact: true })
  await expect(file).toBeVisible()
  ws.close()
  await expect(bar).toContainText('离线')
  await expect(file).not.toBeVisible()
  await connect()
  await expect(bar).toContainText('在线')
  await expect(file).toBeVisible()
})

test('加载历史不计入新消息，阅读中只统计后续到达的消息', async ({ page, chat }) => {
  const path = '/channels/' + chat.general + '/messages'
  for (let i = 0; i < 54; i++) await chat.post(path, { content: '记录 ' + i })
  await openChannel(page, chat.url, chat.general)
  const viewport = page.getByRole('region', { name: '频道消息' })
  await expect(viewport.locator('[data-message-id]')).toHaveCount(50)
  await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBeGreaterThan(100)
  await viewport.evaluate(el => { el.scrollTop = 0 })
  await expect(viewport.locator('[data-message-id]')).toHaveCount(54)
  await expect(page.locator('.jump-bottom')).toHaveText('跳到最新')
  await chat.post(path, { content: '最新一条' })
  await expect(page.locator('.jump-bottom')).toHaveText('1 条新消息')
  await page.locator('.jump-bottom').click()
  await expect(page.getByText('最新一条', { exact: true })).toBeInViewport()
  await expect(page.locator('.jump-bottom')).not.toBeVisible()
})

test('设置中心阻止误关未保存表单，放弃后清理地址', async ({ page, chat }) => {
  await page.goto(chat.url + '/#settings/profile')
  const profile = page.getByRole('dialog', { name: '设置中心' })
  const name = profile.getByLabel('显示名称')
  await name.fill('尚未保存')
  await page.keyboard.press('Escape')
  const confirm = page.getByRole('dialog', { name: '放弃未保存的修改？' })
  await confirm.getByRole('button', { name: '取消' }).click()
  await expect(name).toHaveValue('尚未保存')
  await page.keyboard.press('Escape')
  await confirm.getByRole('button', { name: '放弃修改' }).click()
  await expect(profile).not.toBeVisible()
  await expect(page).toHaveURL(chat.url + '/')
})

test('发送未确认时断线，重连不会自动重复发送', async ({ page, chat }) => {
  let interrupted = false
  await page.routeWebSocket('**/ws/client', socket => {
    const server = socket.connectToServer()
    socket.onMessage(frame => {
      if (!interrupted && JSON.parse(frame.toString()).type === 'message.send') {
        interrupted = true
        void socket.close()
        void server.close()
      } else server.send(frame)
    })
  })
  const input = await openChannel(page, chat.url, chat.general)
  await expect(page.locator('[title="实时连接中"]')).toHaveCount(1)
  await input.fill('中断的消息')
  await input.press('Enter')
  const pending = page.locator('.optimistic')
  await expect(pending).toContainText('发送结果尚未确认')
  await expect(page.locator('[title="实时连接中"]')).toHaveCount(1)
  await expect(page.locator('[data-message-id]')).toHaveCount(0)
  await pending.getByRole('button', { name: '重试' }).click()
  await page.getByRole('button', { name: '仍要重发' }).click()
  await expect(page.locator('[data-message-id]')).toHaveCount(1)
  await expect(pending).toHaveCount(0)
})

test('设备中心预选远程目录、绑定项目，重连后不显示旧指标', async ({ page, chat }) => {
  const { bot, connect } = await device(chat)
  const { send, ws } = await connect()
  send({ type: 'bridge.metrics', cpu_load: 1.2, mem_used_pct: 57.5, disk_free_mb: 3072, active_tasks: 0, uptime_s: 120 })
  await openChannel(page, chat.url, chat.general)
  await page.getByRole('button', { name: /远程设备/ }).click()
  const center = page.getByRole('dialog', { name: '远程设备' })
  await expect(center).toContainText('内存 57.5%')
  await expect(center).toContainText('磁盘可用 3.0 GB')
  await center.getByRole('button', { name: '添加项目' }).click()
  const editor = page.getByRole('dialog', { name: '添加项目' })
  await expect(editor.getByRole('combobox')).toHaveValue(bot.user_id)
  await expect(editor.getByText('Clone GitHub 仓库')).toHaveCount(0)
  await editor.locator('.remote-dir-pick').click()
  await editor.getByLabel('分组名称').fill('前端项目')
  await editor.getByRole('button', { name: '添加文件夹' }).click()
  const bar = page.getByRole('group', { name: '项目工作台' })
  await expect(bar.getByTitle('复制执行目录：/demo', { exact: true })).toBeVisible()
  await page.setViewportSize({ width: 320, height: 680 })
  await bar.getByRole('button', { name: /查看设备/ }).click()
  await center.getByRole('searchbox').fill('前端项目')
  await expect(center.getByRole('button', { name: '# general' })).toBeVisible()
  expect(await center.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  ws.close()
  await expect(center.getByRole('button', { name: '添加项目' })).toBeDisabled()
  await expect(center).not.toContainText('57.5%')
  await connect()
  await expect(center.getByRole('button', { name: '添加项目' })).toBeEnabled()
  await expect(center).toContainText('等待 Bridge 上报资源数据')
  await center.getByRole('button', { name: '# general' }).click()
  await expect(center).not.toBeVisible()
})

test('普通成员可查看设备，但不请求管理员资源和任务', async ({ page, chat }) => {
  const { connect } = await device(chat)
  await connect()
  const { code } = await chat.post('/invites', { max_uses: 1 })
  await chat.post('/auth/logout', {})
  await chat.post('/auth/register', { username: 'bob', display_name: 'Bob', password: 'fixture-password', invite_code: code })
  const adminRequests: string[] = []
  page.on('request', request => {
    if (request.url().includes('/api/admin/ops')) adminRequests.push(request.url())
  })
  await openChannel(page, chat.url, chat.general)
  await page.getByRole('button', { name: /远程设备/ }).click()
  const center = page.getByRole('dialog', { name: '远程设备' })
  await expect(center).toContainText('fixture')
  await expect(center.getByRole('button', { name: '添加项目' })).toHaveCount(0)
  await expect(center.getByRole('button', { name: '刷新资源和任务' })).toHaveCount(0)
  expect(adminRequests).toEqual([])
})

test('管理员从设备中心确认中止运行，并在设备离线时取消排队', async ({ page, chat }) => {
  const { bot, connect } = await device(chat)
  const { frames, ws } = await connect()
  const room = await chat.post('/channels/dm', { target_user_id: bot.user_id })
  const input = await openChannel(page, chat.url, room.id)
  const center = page.getByRole('dialog', { name: '远程设备' })
  for (const label of ['中止任务', '取消排队']) {
    await input.fill('测试' + label)
    await input.press('Enter')
    await expect(page.locator('.agent-run.active')).toBeVisible()
    await page.getByRole('button', { name: /远程设备/ }).click()
    await center.getByRole('button', { name: label, exact: true }).click()
    await page.getByRole('dialog', { name: label + '？' }).getByRole('button', { name: label, exact: true }).click()
    await expect(center.getByRole('button', { name: label, exact: true })).toHaveCount(0)
    await center.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(page.locator('.agent-run.active')).toHaveCount(0)
    if (label === '中止任务') {
      await expect.poll(() => frames.some(frame => frame.type === 'run.abort')).toBe(true)
      ws.close()
      await expect(page.getByRole('button', { name: /远程设备/ })).toContainText('0/1 在线')
    }
  }
})

test('从设备直达对应 Agent，按主机和在线状态筛选', async ({ page, chat }) => {
  const { connect } = await device(chat)
  const { ws } = await connect()
  await chat.post('/bots', { mode: 'bridge', username: 'office_pc', display_name: '办公室', driver_hint: 'codex' })
  await openChannel(page, chat.url, chat.general)
  await page.getByRole('button', { name: /远程设备/ }).click()
  const center = page.getByRole('dialog', { name: '远程设备' })
  await center.getByRole('button', { name: '查看 Agent' }).click()
  const settings = page.getByRole('dialog', { name: '设置中心' })
  const cards = settings.locator('.manage-list .manage-card')
  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText('@remote_pi')
  await settings.getByRole('button', { name: '查看全部 Agent' }).click()
  await expect(cards).toHaveCount(2)
  const search = settings.getByRole('searchbox', { name: '搜索 Agent' })
  await search.fill('fixture')
  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText('@remote_pi')
  await search.clear()
  await settings.getByLabel('Agent 状态').selectOption('offline')
  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText('@office_pc')
  ws.close()
  await expect(cards).toHaveCount(2)
})

async function project(page: Page, chat: Chat) {
  const { bot, connect } = await device(chat)
  const bridge = await connect()
  const folder = await chat.post('/workspaces', {
    name: 'Web', host_bot_id: bot.user_id, work_dir: '/demo', create_default_channel: false,
  })
  const room = await chat.post('/channels', { name: 'review', type: 'public', workspace_id: folder.id, member_ids: [bot.user_id] })
  const input = await openChannel(page, chat.url, room.id)
  const bar = page.getByRole('group', { name: '项目工作台' })
  await expect(bar).toContainText('在线')
  return { ...bridge, input, bar }
}

test('工作台搜索子目录、多文件切换、引用选中行，并传入 Agent 实际请求', async ({ page, chat }) => {
  const { bar, input, frames } = await project(page, chat)
  await input.fill('已有草稿')
  await bar.getByRole('button', { name: '代码' }).click()
  const panel = page.locator('.right-panel')
  const normal = await panel.evaluate(el => el.clientWidth)
  await page.getByRole('button', { name: '加宽工作台' }).click()
  await expect.poll(() => panel.evaluate(el => el.clientWidth)).toBeGreaterThan(normal)
  await page.getByRole('button', { name: '恢复工作台宽度' }).click()
  const search = page.getByRole('searchbox', { name: '搜索项目文件' })
  await search.fill('MAIN.ts')
  await search.press('Enter')
  await page.getByText('src/main.ts', { exact: true }).click()
  const locate = page.getByLabel('定位行或查找文本')
  await locate.fill('L410-412')
  await locate.press('Enter')
  const source = page.getByRole('region', { name: '源码预览' })
  await expect(source.getByText('const value410 = 410')).toBeInViewport()
  await expect(source.locator('[aria-pressed=true]')).toHaveCount(3)
  expect(await source.locator('.line').count()).toBeLessThan(100)
  await page.getByRole('button', { name: '文件', exact: true }).click()
  await search.clear()
  await page.getByText('界面.ts', { exact: true }).click()
  await expect(source).toContainText('export const label')
  const tabs = page.getByRole('group', { name: '已打开文件' })
  await tabs.getByRole('button', { name: 'src/main.ts', exact: true }).click()
  await expect(source.getByText('const value411 = 411')).toBeInViewport()
  await page.getByRole('button', { name: '评审草稿' }).click()
  await expect(page.getByLabel('评审 Agent')).toHaveValue('remote_pi')
  await page.getByRole('button', { name: '加入草稿' }).click()
  await expect(input).toHaveValue(/^@remote_pi 已有草稿/)
  await expect(page.locator('.draft-code-pill')).toContainText('src/main.ts#L410-L412')
  expect(frames.some(f => f.type === 'run.start')).toBe(false)
  await input.press('Enter')
  const run = () => frames.find(frame => frame.type === 'run.start')
  await expect.poll(() => run()?.prompt).toContain('const value410 = 410\nconst value411 = 411\nconst value412 = 412')
  expect(run()?.prompt).not.toContain('const value413')
  expect(run()?.context.at(-1)?.content).toEqual(run()?.prompt)
  await tabs.getByRole('button', { name: '关闭 src/main.ts' }).click()
  await page.getByRole('button', { name: '跳转源码' }).click()
  await expect(source.getByText('const value412 = 412')).toBeInViewport()
})

test('移动端远程 Git 只读，切换暂存区与工作区、跳转源码、准备 Diff 评审', async ({ page, chat }) => {
  await page.setViewportSize({ width: 390, height: 740 })
  const { bar, input, frames } = await project(page, chat)
  await bar.getByRole('button', { name: 'Git' }).click()
  const diff = page.getByRole('region', { name: 'Git 差异' })
  await expect(page.getByText('远程只读')).toBeVisible()
  await expect(page.getByRole('button', { name: '全部暂存' })).toHaveCount(0)
  await expect(diff).toContainText('+const value410 = 410')
  const pick = page.locator('.wb-git-pick').filter({ hasText: 'web/src/main.ts' })
  await pick.first().click()
  await expect(diff).toContainText('+const change = 1')
  await page.getByRole('button', { name: '查看代码', exact: true }).click()
  await page.getByRole('button', { name: '查看 Git 改动', exact: true }).click()
  await expect(diff).toContainText('+const change = 1')
  await expect(diff.getByRole('button', { name: /跳转源码/ })).toHaveCount(0)
  await pick.last().click()
  await page.getByRole('button', { name: '下一处改动' }).click()
  await page.getByRole('button', { name: '下一处改动' }).click()
  await expect(page.getByText('2/2', { exact: true })).toBeVisible()
  await diff.getByRole('button', { name: '跳转源码第 410 行' }).click()
  await expect(page.getByText('const value410 = 410', { exact: true })).toBeInViewport()
  await page.getByRole('button', { name: '返回频道' }).click()
  await bar.getByRole('button', { name: 'Git' }).click()
  await page.locator('.wb-git-pick').filter({ hasText: '界面.ts' }).click()
  await expect(diff).toContainText('+export const label')
  await page.getByRole('button', { name: '评审草稿' }).click()
  await page.getByRole('button', { name: '加入草稿' }).click()
  await expect(input).toBeInViewport()
  await expect(input).toHaveValue(/web\/界面.ts[\s\S]*export const label/)
  expect(frames.some(f => f.type === 'run.start')).toBe(false)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('本机项目切换面板保留提交说明，提交过程中编辑的新说明不会被清空', async ({ page, chat }) => {
  const folder = await chat.post('/workspaces', { name: 'Local', work_dir: '/demo', create_default_channel: false })
  const room = await chat.post('/channels', { name: 'local', type: 'public', workspace_id: folder.id })
  const base = '**/api/channels/' + room.id
  const file = { path: 'main.ts', index_status: 'M', worktree_status: '.', staged: true, unstaged: false, untracked: false }
  await page.route(base + '/git/status', route => route.fulfill({ json: {
    is_repo: true, root: '/demo', channel_prefix: '', branch: 'main', upstream: null, branches: ['main'],
    ahead: 0, behind: 0, clean: false, files: [file],
  } }))
  await page.route(base + '/git/diff?*', route => route.fulfill({ json: {
    path: 'main.ts', staged: true, diff: '@@ -1 +1 @@\n-old\n+new', truncated: false,
  } }))
  await page.route(base + '/code/tree*', route => route.fulfill({ json: {
    root: '/demo', path: '/demo', rel_path: '', parent_rel: null, remote_bot_id: null, entries: [],
  } }))
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route(base + '/git/commit', async route => {
    await pending
    await route.fulfill({ json: { ok: true, hash: '12ab34', summary: 'test' } })
  })
  await openChannel(page, chat.url, room.id)
  await page.getByRole('group', { name: '项目工作台' }).getByRole('button', { name: 'Git' }).click()
  const message = page.getByPlaceholder('输入 Commit Message…')
  await message.fill('第一条说明')
  await page.getByRole('button', { name: '查看代码', exact: true }).click()
  await page.getByRole('button', { name: '查看 Git 改动', exact: true }).click()
  await expect(message).toHaveValue('第一条说明')
  const submit = page.getByRole('button', { name: '提交已暂存 (1)' })
  const request = page.waitForRequest(base + '/git/commit')
  await submit.click()
  try {
    expect((await request).postDataJSON()).toMatchObject({ message: '第一条说明', stage_all: false })
    await expect(submit).toBeDisabled()
    await message.fill('下一条说明')
  } finally { release() }
  await expect(submit).toBeEnabled()
  await expect(message).toHaveValue('下一条说明')
})

test('工作台分隔条支持拖动、键盘调整、记住宽度和小屏恢复', async ({ page, chat }) => {
  await page.setViewportSize({ width: 1440, height: 850 })
  const { bar } = await project(page, chat)
  const toggle = bar.getByRole('button', { name: '代码' })
  await toggle.click()
  const divider = page.getByRole('separator', { name: '工作台宽度' })
  const width = () => page.locator('.right-panel').evaluate(el => Math.round(el.getBoundingClientRect().width))
  await expect(divider).toBeVisible()
  const initial = await width()
  const box = (await divider.boundingBox())!
  await page.mouse.move(box.x + 4, box.y + 80)
  await page.mouse.down()
  await page.mouse.move(box.x - 96, box.y + 80, { steps: 5 })
  await page.mouse.up()
  await expect.poll(width).toBe(initial + 100)
  await divider.press('ArrowRight')
  await expect.poll(width).toBe(initial + 84)
  await toggle.click()
  await toggle.click()
  await expect.poll(width).toBe(initial + 84)
  await page.setViewportSize({ width: 940, height: 720 })
  await expect.poll(() => page.locator('.chat-main').evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(340)
  await page.setViewportSize({ width: 390, height: 740 })
  await expect(divider).toBeHidden()
  await expect(page.getByRole('button', { name: '返回频道' })).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 850 })
  await expect.poll(width).toBe(initial + 84)
  await divider.dblclick()
  await expect.poll(width).toBe(initial)
})

test('设置中心切换手机布局时保留表单，返回分类前确认并支持搜索 Pi', async ({ page, chat }) => {
  await openChannel(page, chat.url, chat.general)
  await page.getByRole('button', { name: '设置中心' }).click()
  const settings = page.getByRole('dialog', { name: '设置中心' })
  const name = settings.getByLabel('显示名称')
  await name.fill('保留这个昵称')
  await page.setViewportSize({ width: 320, height: 690 })
  const back = settings.getByRole('button', { name: '设置', exact: true })
  await expect(back).toBeVisible()
  await expect(name).toHaveValue('保留这个昵称')
  await page.keyboard.press('Escape')
  const confirm = page.getByRole('dialog', { name: '放弃未保存的修改？' })
  await confirm.getByRole('button', { name: '取消' }).click()
  await expect(name).toHaveValue('保留这个昵称')
  await back.click()
  await confirm.getByRole('button', { name: '放弃修改' }).click()
  const search = settings.getByRole('searchbox', { name: '搜索设置' })
  await search.fill('Pi')
  await search.press('Enter')
  await expect(settings.getByRole('button', { name: /Pi Agent/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(search).toBeVisible()
})

test('手机创建远程 Pi，切换接入方式保留驱动并防止误关一次性凭据', async ({ page, chat }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto(chat.url + '/#settings/bots')
  const settings = page.getByRole('dialog', { name: '设置中心' })
  await settings.getByRole('button', { name: /Pi Agent/ }).click()
  await settings.getByRole('button', { name: '改用远程设备' }).click()
  await settings.getByRole('button', { name: 'Hermes', exact: true }).click()
  await settings.getByRole('button', { name: '远程设备', exact: true }).click()
  await expect(settings.getByLabel('远程设备驱动类型')).toHaveValue('pi')
  const pane = settings.locator('.settings-pane')
  expect(await pane.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
  const created = page.waitForRequest(req => req.url().endsWith('/api/bots') && req.method() === 'POST')
  await settings.getByRole('button', { name: '创建 Agent', exact: true }).click()
  expect((await created).postDataJSON()).toMatchObject({ username: 'pi', driver_hint: 'pi', mode: 'bridge' })
  await expect(settings.getByText('一次性 Bridge 凭据')).toBeVisible()
  expect(await pane.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
  await settings.getByRole('button', { name: '关闭设置中心' }).click()
  await page.getByRole('dialog', { name: '还没有保存一次性凭据' }).getByRole('button', { name: '取消' }).click()
  await settings.getByRole('button', { name: '我已保存凭据' }).click()
  await expect(settings.locator('.manage-list')).toContainText('@pi')
  await settings.getByRole('button', { name: '关闭设置中心' }).click()
  await expect(settings).toBeHidden()
})

test('会话模型定位草稿提及的 Pi，搜索模型并保护未保存的选择', async ({ page, chat }) => {
  const other = await chat.post('/bots', { mode: 'bridge', username: 'another', display_name: 'Another', driver_hint: 'codex' })
  const { bot, connect } = await device(chat)
  const { frames } = await connect()
  const input = await openChannel(page, chat.url, chat.general)
  await input.fill('~~~diff\n+ @another\n~~~\n@remote_pi 请评审')
  await page.getByRole('button', { name: '会话模型与思考' }).click()
  const dialog = page.getByRole('dialog', { name: '会话模型与思考' })
  const agent = dialog.getByLabel('Bot 或 Agent')
  await expect(agent).toHaveValue(bot.user_id)
  const search = dialog.getByRole('searchbox', { name: '搜索模型' })
  await search.fill('vendor/m11')
  await expect(dialog.getByRole('status')).toContainText('匹配 1 个模型')
  const model = dialog.getByRole('combobox', { name: /^模型/ })
  await model.selectOption('vendor/m11')
  await dialog.getByLabel('思考等级').selectOption('high')
  await search.fill('no match')
  await expect(model).toHaveValue('vendor/m11')
  await agent.selectOption(other.user_id)
  await page.getByRole('dialog', { name: '放弃模型设置？' }).getByRole('button', { name: '取消' }).click()
  await expect(agent).toHaveValue(bot.user_id)
  await expect(model).toHaveValue('vendor/m11')
  const save = dialog.getByRole('button', { name: '保存会话设置' })
  await save.click()
  await expect(save).toBeDisabled()
  await expect(dialog.getByRole('button', { name: '恢复默认' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  expect(frames.some(frame => frame.type === 'run.start')).toBe(false)
  await input.press('Enter')
  await expect.poll(() => frames.find(frame => frame.type === 'run.start')).toMatchObject({
    model: 'vendor/m11', reasoning_effort: 'high',
  })
})

test('Agent 按项目筛选并选择初始频道，不改变隐藏项或加入未选频道', async ({ page, chat }) => {
  const folder = await chat.post('/workspaces', { name: 'Project Zebra', work_dir: '/demo/zebra', create_default_channel: false })
  const first = await chat.post('/channels', { name: 'first', type: 'public', workspace_id: folder.id })
  const second = await chat.post('/channels', { name: 'second', type: 'private', workspace_id: folder.id })
  const loose = await chat.post('/channels', { name: 'unassigned', type: 'public' })
  await expect(await page.request.patch(chat.url + '/api/channels/' + loose.id, { data: { workspace_id: null } })).toBeOK()
  await openChannel(page, chat.url, chat.general)
  await expect(page.locator('.nav-group').filter({ hasText: '未分组' })).toContainText('unassigned')
  await page.getByRole('button', { name: /Agent 管理/ }).click()
  const settings = page.getByRole('dialog', { name: '设置中心' })
  await settings.getByRole('button', { name: /Pi Agent/ }).click()
  await settings.getByRole('button', { name: '远程设备', exact: true }).click()
  const selected = (name: string) => settings.getByRole('checkbox', { name: new RegExp(name) })
  await expect(selected('general')).toBeChecked()
  await expect(selected('first')).not.toBeChecked()
  await expect(settings.locator('.choice-folder-group').filter({ hasText: '未分组' })).toContainText('unassigned')
  const filter = settings.getByRole('searchbox', { name: '筛选初始频道' })
  await filter.fill('/demo/zebra')
  await settings.getByRole('button', { name: '选中匹配项' }).click()
  await filter.fill('#second')
  await selected('Project Zebra').uncheck()
  await filter.clear()
  await expect(selected('first')).toBeChecked()
  await expect(selected('second')).not.toBeChecked()
  await expect(selected('general')).toBeChecked()
  await settings.getByRole('button', { name: '仅当前频道' }).click()
  await expect(selected('first')).not.toBeChecked()
  await selected('first').check()
  const created = page.waitForResponse(res => res.url().endsWith('/api/bots') && res.request().method() === 'POST')
  await settings.getByRole('button', { name: '创建 Agent', exact: true }).click()
  const response = await created
  expect(response.status()).toBe(201)
  const { user_id } = await response.json()
  for (const id of [chat.general, first.id, second.id, loose.id]) {
    const members = await (await page.request.get(chat.url + '/api/channels/' + id + '/members')).json()
    expect(members.some((member: { id: string }) => member.id === user_id)).toBe(id === chat.general || id === first.id)
  }
})

test('Pi 追加指令等待运行端确认，断线标记未确认且重连不重发', async ({ page, chat }) => {
  await page.setViewportSize({ width: 390, height: 740 })
  const { bot, connect } = await device(chat)
  const { frames, send, ws } = await connect()
  const room = await chat.post('/channels/dm', { target_user_id: bot.user_id })
  const input = await openChannel(page, chat.url, room.id)
  await input.fill('检查项目')
  await input.press('Enter')
  const run = () => frames.find(frame => frame.type === 'run.start')
  await expect.poll(run).toMatchObject({ pi_steering: true })
  const button = page.getByRole('button', { name: '追加指令', exact: true })
  await expect(button).toHaveCount(0)
  send({ type: 'run.steer.ready', run_id: run()!.run_id })
  await button.click()
  const field = page.getByLabel('给 Pi 追加指令')
  await field.fill('只做分析')
  await page.getByRole('button', { name: '发送给 Pi' }).click()
  const requests = () => frames.filter(frame => frame.type === 'run.steer')
  await expect.poll(requests).toHaveLength(1)
  await expect(page.getByText(/追加指令 · 1 · 等待确认/)).toBeVisible()
  const first = requests()[0]
  expect(first.run_id).toBe(run()!.run_id)
  expect(first.instruction.text).toBe('只做分析')
  send({ type: 'run.steer.result', request_id: first.request_id, status: 'queued' })
  await expect(page.getByText(/追加指令 · 1 · Pi 已接收/)).toBeVisible()
  await button.click()
  await field.fill('关注移动端')
  await page.getByRole('button', { name: '发送给 Pi' }).click()
  await expect.poll(requests).toHaveLength(2)
  ws.close()
  const record = page.getByText(/追加指令 · 2 · 未确认/)
  await expect(record).toBeVisible()
  await expect(button).toHaveCount(0)
  const next = await connect()
  await page.reload()
  await record.click()
  await expect(page.getByText(/未确认.*关注移动端/)).toBeVisible()
  expect(next.frames.some(frame => frame.type === 'run.start' || frame.type === 'run.steer')).toBe(false)
  expect(frames.filter(frame => frame.type === 'run.start')).toHaveLength(1)
})

test('同一会话显示排队，任务中断保留未发指令，重试必须确认', async ({ page, chat }) => {
  const { bot, connect } = await device(chat)
  const { frames, send } = await connect()
  const dm = await chat.post('/channels/dm', { target_user_id: bot.user_id })
  const input = await openChannel(page, chat.url, dm.id)
  const starts = () => frames.filter(frame => frame.type === 'run.start')
  await input.fill('第一项')
  await input.press('Enter')
  await expect.poll(starts).toHaveLength(1)
  const first = starts()[0]
  send({ type: 'run.steer.ready', run_id: first.run_id })
  await page.getByRole('button', { name: '追加指令', exact: true }).click()
  await page.getByLabel('给 Pi 追加指令').fill('尚未确认的补充')
  await input.fill('第二项')
  await input.press('Enter')
  await expect(page.getByText('排队中，等待上一项任务结束')).toBeVisible()
  expect(starts()).toHaveLength(1)
  send({ type: 'run.error', run_id: first.run_id, error: 'fixture interrupted' })
  await expect.poll(() => starts().map(frame => frame.prompt)).toEqual(['第一项', '第二项'])
  await page.getByText('未发送的指令草稿').click()
  await expect(page.getByText('尚未确认的补充')).toBeVisible()
  send({ type: 'run.done', run_id: starts()[1].run_id })
  const retry = page.getByRole('button', { name: '重试', exact: true })
  await retry.click()
  const dialog = page.getByRole('dialog', { name: '重新执行这条消息？' })
  await dialog.getByRole('button', { name: '取消' }).click()
  expect(starts()).toHaveLength(2)
  await retry.click()
  await dialog.getByRole('button', { name: '重新执行', exact: true }).click()
  await expect.poll(starts).toHaveLength(3)
  expect(starts()[2].run_id).not.toBe(first.run_id)
  send({ type: 'run.steer.ready', run_id: starts()[2].run_id })
  await page.getByRole('button', { name: '清除草稿' }).click()
  await expect(page.getByRole('button', { name: '追加指令' })).toBeVisible()
  expect(frames.some(frame => frame.type === 'run.steer')).toBe(false)
})
