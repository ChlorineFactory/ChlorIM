import { expect, test } from 'vitest'
import type {
  Attachment, Channel, CreatedWebhook, InboxItem, Message, MessageEdit, PollBlock, Sticker,
} from '@chiorim/shared'
import { extractOpenGraph, isPrivateIp } from '../apps/server/src/im-rich.js'
import { harness } from './support.js'

test('supports audio/video uploads with HTTP Range 206 streaming, SSRF-safe link previews, polls & custom stickers', async () => {
  const h = await harness()
  const admin = await h.person('rich_admin')
  const member = await h.person('rich_member', await h.invite(admin.token))
  const general = await h.general(admin.token)

  // 1. Upload audio voice note with duration_ms & verify HTTP Range 206 + 416
  const payload = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ')
  const form = new FormData()
  form.append('file', new File([payload], 'voice-note.webm', { type: 'audio/webm;codecs=opus' }))
  form.append('duration_ms', '4200')
  const uploadRes = await fetch(`${h.url}/api/uploads`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${admin.token}` },
    body: form,
  })
  expect(uploadRes.status).toBe(201)
  const att = await uploadRes.json() as Attachment
  expect(att.mime).toBe('audio/webm')
  expect(att.duration_ms).toBe(4200)

  const rangeRes = await fetch(`${h.url}${att.url}`, {
    headers: { Authorization: `Bearer ${admin.token}`, Range: 'bytes=10-19' },
  })
  expect(rangeRes.status).toBe(206)
  expect(rangeRes.headers.get('Accept-Ranges')).toBe('bytes')
  expect(rangeRes.headers.get('Content-Range')).toBe(`bytes 10-19/${payload.length}`)
  expect(rangeRes.headers.get('Content-Disposition')).toBeNull()
  expect(await rangeRes.text()).toBe('ABCDEFGHIJ')

  const badRange = await fetch(`${h.url}${att.url}`, {
    headers: { Authorization: `Bearer ${admin.token}`, Range: 'bytes=999-1200' },
  })
  expect(badRange.status).toBe(416)

  // 2. SSRF protection on link previews + OpenGraph parser
  expect(isPrivateIp('127.0.0.1')).toBe(true)
  expect(isPrivateIp('10.0.0.5')).toBe(true)
  expect(isPrivateIp('192.168.1.2')).toBe(true)
  expect(isPrivateIp('169.254.169.254')).toBe(true)
  expect(isPrivateIp('::1')).toBe(true)
  expect(isPrivateIp('8.8.8.8')).toBe(false)

  await h.api('GET', `/api/link-preview?url=${encodeURIComponent('http://127.0.0.1:8080/secret')}`, admin.token, undefined, 400)
  await h.api('GET', `/api/link-preview?url=${encodeURIComponent('http://localhost/admin')}`, admin.token, undefined, 400)
  await h.api('GET', `/api/link-preview?url=${encodeURIComponent('http://192.168.0.1/')}`, admin.token, undefined, 400)

  const og = extractOpenGraph(
    '<html><head><meta property="og:title" content="ChlorIM &amp; Docs"><meta property="og:description" content="Team IM"><meta property="og:site_name" content="Chlorine"><meta property="og:image" content="/og.png"></head></html>',
    new URL('https://example.com/post'),
  )
  expect(og).toMatchObject({
    title: 'ChlorIM & Docs',
    description: 'Team IM',
    site_name: 'Chlorine',
    image_url: 'https://example.com/og.png',
  })

  // 3. Real-time Polls (single-select replacement, close & reject vote after close)
  const pollMsg = await h.api<Message>('POST', `/api/channels/${general.id}/polls`, admin.token, {
    question: 'Pick database',
    options: ['SQLite', 'Postgres'],
    multi_select: false,
    anonymous: false,
  }, 201)
  const pollBlock = pollMsg.blocks.find((b): b is PollBlock => b.type === 'poll')!
  expect(pollBlock.question).toBe('Pick database')

  const voted0 = await h.api<Message>('POST', `/api/polls/${pollBlock.poll_id}/vote`, member.token, { option_index: 0 })
  expect((voted0.blocks[0] as PollBlock).options[0].votes).toBe(1)
  const switched1 = await h.api<Message>('POST', `/api/polls/${pollBlock.poll_id}/vote`, member.token, { option_index: 1 })
  const pb1 = switched1.blocks[0] as PollBlock
  expect(pb1.options[0].votes).toBe(0)
  expect(pb1.options[1].votes).toBe(1)
  expect(pb1.options[1].user_ids).toEqual([member.user.id])

  const closedMsg = await h.api<Message>('POST', `/api/polls/${pollBlock.poll_id}/close`, admin.token)
  expect((closedMsg.blocks[0] as PollBlock).closed_at).not.toBeNull()
  await h.api('POST', `/api/polls/${pollBlock.poll_id}/vote`, admin.token, { option_index: 0 }, 400)

  // 4. Custom Stickers CRUD & sending a sticker message
  const imgForm = new FormData()
  imgForm.append('file', new File([Buffer.from('PNGDATA')], 'party.png', { type: 'image/png' }))
  const imgAtt = await (await fetch(`${h.url}/api/uploads`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${admin.token}` },
    body: imgForm,
  })).json() as Attachment

  const sticker = await h.api<Sticker>('POST', '/api/stickers', admin.token, {
    name: 'Party Parrot',
    pack: 'Team Pack',
    url: imgAtt.url,
    mime: 'image/png',
  }, 201)
  const stickerList = await h.api<Sticker[]>('GET', '/api/stickers', member.token)
  expect(stickerList.some(s => s.id === sticker.id)).toBe(true)

  const stickerMsg = await h.api<Message>('POST', `/api/channels/${general.id}/messages`, member.token, {
    content: '',
    sticker_id: sticker.id,
  }, 201)
  expect(stickerMsg.blocks.some(b => b.type === 'sticker' && b.sticker_id === sticker.id)).toBe(true)

  await h.api('DELETE', `/api/stickers/${sticker.id}`, admin.token)
})

test('supports 4-column Kanban with human tasks, GitHub/GitLab webhook beautifier, code review quotes & edit history', async () => {
  const h = await harness()
  const admin = await h.person('dev_lead')
  const dev = await h.person('dev_alice', await h.invite(admin.token))

  // 1. 4-column Kanban board + human assignee + priority + tags + My Tasks
  const board = await h.api<Channel>('POST', '/api/channels', admin.token, {
    type: 'board', name: 'sprint-1', topic: 'Sprint 1',
  }, 201)
  const card = await h.api<Message>('POST', `/api/channels/${board.id}/messages`, admin.token, {
    content: 'Fix login redirect loop',
    board_stage: 'todo',
    board_priority: 'p0',
    board_tags: ['auth', 'bug'],
    assignee_user_id: dev.user.id,
  }, 201)
  expect(card.board_stage).toBe('todo')
  expect(card.board_priority).toBe('p0')
  expect(card.board_tags).toEqual(['auth', 'bug'])
  expect(card.assignee_user_id).toBe(dev.user.id)

  const devInbox = await h.api<InboxItem[]>('GET', '/api/inbox?kind=task', dev.token)
  expect(devInbox.some(item => item.message_id === card.id)).toBe(true)

  const myTasks = await h.api<(Message & { channel_name: string })[]>('GET', '/api/tasks/mine', dev.token)
  expect(myTasks.some(t => t.id === card.id && t.channel_name === 'sprint-1')).toBe(true)

  const moved = await h.api<Message>('PATCH', `/api/messages/${card.id}`, dev.token, { board_stage: 'review' })
  expect(moved.board_stage).toBe('review')
  expect(moved.board_status).toBe('open')

  const finished = await h.api<Message>('PATCH', `/api/messages/${card.id}`, dev.token, { board_stage: 'done' })
  expect(finished.board_stage).toBe('done')
  expect(finished.board_status).toBe('done')

  // 2. GitHub & GitLab native webhook formatting
  const general = await h.general(admin.token)
  const wh = await h.api<CreatedWebhook>('POST', `/api/channels/${general.id}/webhooks`, admin.token, { name: 'CI Hook' }, 201)
  const ghRes = await fetch(`${h.url}${wh.url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': 'pull_request' },
    body: JSON.stringify({
      action: 'opened',
      repository: { full_name: 'ChlorineFactory/ChlorIM' },
      sender: { login: 'tenon' },
      pull_request: {
        number: 42,
        title: 'Release v1.0.0',
        html_url: 'https://github.com/ChlorineFactory/ChlorIM/pull/42',
        head: { ref: 'feat/v1' },
        base: { ref: 'main' },
      },
    }),
  })
  expect(ghRes.status).toBe(201)
  const ghMsg = await ghRes.json() as Message
  expect(ghMsg.webhook_name).toBe('GitHub · ChlorineFactory/ChlorIM')
  expect(ghMsg.content).toContain('PR #42 opened')
  expect(ghMsg.content).toContain('Release v1.0.0')

  const glRes = await fetch(`${h.url}${wh.url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Gitlab-Event': 'Pipeline Hook' },
    body: JSON.stringify({
      object_kind: 'pipeline',
      project: { path_with_namespace: 'team/backend' },
      user: { name: 'Alice' },
      object_attributes: { id: 99, status: 'success', ref: 'main' },
    }),
  })
  expect(glRes.status).toBe(201)
  const glMsg = await glRes.json() as Message
  expect(glMsg.content).toContain('Pipeline #99 success')

  // 3. Code review quote block + Message Edit History
  const reviewMsg = await h.api<Message>('POST', `/api/channels/${general.id}/messages`, dev.token, {
    content: 'Please check this guard clause',
    code_quotes: [{
      type: 'code_quote',
      rel_path: 'apps/server/src/auth.ts',
      start_line: 10,
      end_line: 15,
      language: 'typescript',
      snippet: 'if (!user) fail(401, "UNAUTHENTICATED", "Sign in required")',
    }],
  }, 201)
  expect(reviewMsg.blocks.some(b => b.type === 'code_quote' && b.rel_path === 'apps/server/src/auth.ts')).toBe(true)

  const edited = await h.api<Message>('PATCH', `/api/messages/${reviewMsg.id}`, dev.token, {
    content: 'Updated: guard clause looks good now',
  })
  expect(edited.edit_count).toBe(1)
  const edits = await h.api<MessageEdit[]>('GET', `/api/messages/${reviewMsg.id}/edits`, admin.token)
  expect(edits).toHaveLength(1)
  expect(edits[0].previous_content).toBe('Please check this guard clause')
})
