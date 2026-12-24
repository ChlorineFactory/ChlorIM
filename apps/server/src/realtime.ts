import { randomUUID } from 'node:crypto'
import { and, eq, inArray, isNotNull, or } from 'drizzle-orm'
import { WebSocket } from 'ws'
import type { BridgeDevice, BridgeDown, BridgeFsList, BridgeMetrics, BridgeRuntime, ClientDown, Member, RuntimeModelCatalog, SteerRequest } from '@chiorim/shared'
import { createBridgeRpc, type BridgeReply } from './bridge-rpc.js'
import { publicUser } from './chat.js'
import { bots, channelMembers, channels, users } from './db.js'
import type { Database } from './db.js'
import { ApiFailure } from './errors.js'
import type { LocalRunner } from './local-runner.js'
import type { PermissionService } from './permissions.js'

export type BridgeConnection = { ws: WebSocket; runtime?: BridgeRuntime }
export type ClientConnection = { ws: WebSocket; userId: string; sessionId: string }
type ModelCatalogCacheEntry = { expires: number; result: Promise<RuntimeModelCatalog | null> }

export function writeSocket(ws: WebSocket, data: ClientDown | BridgeDown) {
  return writeFrame(ws, JSON.stringify(data))
}

function writeFrame(ws: WebSocket, data: string) {
  if (ws.readyState !== WebSocket.OPEN) return false
  if (ws.bufferedAmount > 4_000_000) { ws.terminate(); return false }
  ws.send(data, error => { if (error) ws.terminate() })
  return true
}

export function createRealtime(db: Database, localRunner?: LocalRunner, permissions?: PermissionService) {
  const clients = new Set<ClientConnection>()
  const bridges = new Map<string, BridgeConnection>()
  const metricsMap = new Map<string, BridgeMetrics>()
  const modelCatalogs = new WeakMap<BridgeConnection, Map<string, ModelCatalogCacheEntry>>()
  const rpc = new WeakMap<BridgeConnection, ReturnType<typeof createBridgeRpc>>()

  function device(botId: string) {
    const bridge = bridges.get(botId)
    if (!bridge?.runtime || bridge.ws.readyState !== WebSocket.OPEN) {
      throw new ApiFailure(503, 'DEVICE_OFFLINE', 'Selected device is currently offline')
    }
    let client = rpc.get(bridge)
    if (!client) {
      client = createBridgeRpc(query => writeSocket(bridge.ws, query))
      rpc.set(bridge, client)
    }
    return client
  }

  function publish(event: ClientDown, channelId?: string, nonceOwner?: string) {
    if (!clients.size) return
    const room = channelId ? db.select().from(channels).where(eq(channels.id, channelId)).get() : undefined
    if (channelId && !room) return
    // Share serialization and authorization across this user's tabs only for
    // the lifetime of this event. The next frame always rechecks permission.
    const visibility = new Map<string, boolean>()
    let frame: string | undefined
    let withoutNonce: string | undefined
    const audience = channelId && !permissions
      ? new Set(db.select({ id: channelMembers.user_id }).from(channelMembers)
        .where(eq(channelMembers.channel_id, channelId)).all().map(row => row.id))
      : undefined
    for (const client of clients) {
      if (room && permissions) {
        const allowed = visibility.get(client.userId) ?? permissions.has(client.userId, room, 'view_channel')
        visibility.set(client.userId, allowed)
        if (!allowed) continue
      } else if (audience && !audience.has(client.userId)) {
        continue
      }
      if (event.type === 'message.created' && event.client_nonce && client.userId !== nonceOwner) {
        writeFrame(client.ws, withoutNonce ??= JSON.stringify({ type: event.type, message: event.message }))
      } else {
        writeFrame(client.ws, frame ??= JSON.stringify(event))
      }
    }
  }

  function direct(userId: string, event: ClientDown) {
    for (const client of clients) if (client.userId === userId) writeSocket(client.ws, event)
  }

  const clientIds = () => new Set([...clients].filter(client => client.ws.readyState === WebSocket.OPEN).map(client => client.userId))
  const runtime = (id: string) => {
    const bridge = bridges.get(id)
    if (bridge?.ws.readyState === WebSocket.OPEN && bridge.runtime) return bridge.runtime
    if (localRunner?.enabled) {
      const row = db.select({ user: users, bot: bots }).from(bots)
        .innerJoin(users, eq(bots.user_id, users.id))
        .where(eq(bots.user_id, id)).get()
      if (row && !row.user.disabled && row.bot.mode === 'local') return localRunner.runtimeMeta(row.bot)
    }
    return undefined
  }
  const allRuntimes = (): Record<string, BridgeRuntime> => {
    const map: Record<string, BridgeRuntime> = {}
    for (const [id, bridge] of bridges) {
      if (bridge.ws.readyState === WebSocket.OPEN && bridge.runtime) map[id] = bridge.runtime
    }
    if (localRunner?.enabled) {
      const locals = db.select({ user: users, bot: bots }).from(bots)
        .innerJoin(users, eq(bots.user_id, users.id))
        .where(eq(bots.mode, 'local')).all()
      for (const { user, bot } of locals) {
        if (user.disabled) continue
        const meta = localRunner.runtimeMeta(bot)
        if (meta) map[user.id] = meta
      }
    }
    return map
  }
  // Project pickers and admin snapshots use the same inventory. Keep metrics
  // outside this DTO: they are only returned from the admin route.
  function executionDevices() {
    const live = allRuntimes()
    const rows = db.select({
      id: users.id, username: users.username, displayName: users.display_name,
      driver: bots.driver_hint, cwd: bots.local_cwd, meta: bots.runtime_meta_json,
    }).from(bots).innerJoin(users, eq(bots.user_id, users.id))
      .where(and(eq(users.disabled, false), inArray(bots.mode, localRunner?.enabled ? ['bridge', 'local'] : ['bridge'])))
      .orderBy(bots.created_at).all()
    return rows.map(row => {
      const runtime = live[row.id]
      const device: BridgeDevice = {
        bot_id: row.id, username: row.username, display_name: row.displayName,
        online: Boolean(runtime),
        hostname: runtime?.hostname ?? row.meta?.hostname ?? null,
        driver: runtime?.driver ?? row.driver ?? null,
        cwd: runtime?.cwd ?? row.meta?.cwd ?? row.cwd ?? null,
        allowed_roots: runtime?.allowed_roots ?? (runtime?.cwd ? [runtime.cwd] : []),
      }
      return { device, version: runtime?.version ?? row.meta?.version ?? null }
    })
  }

  const online = (id: string) => members([id])[0]?.online ?? false

  function members(ids?: string[]): Member[] {
    const connected = clientIds()
    const rows = db.select({ user: users, bot: bots }).from(users).leftJoin(bots, eq(users.id, bots.user_id))
      .where(and(ids === undefined ? undefined : inArray(users.id, ids),
        or(eq(users.kind, 'human'), isNotNull(bots.user_id)))).orderBy(users.username).all()
    const roleMap = permissions ? permissions.rolesMapForUsers(rows.map(r => r.user.id)) : new Map()
    return rows.map(({ user, bot }) => {
      const meta = user.disabled
        ? undefined
        : bot?.mode === 'local'
          ? localRunner?.runtimeMeta(bot)
          : (bridges.get(user.id)?.ws.readyState === WebSocket.OPEN ? bridges.get(user.id)?.runtime : undefined)
      return {
        ...publicUser(user),
        online: !user.disabled && (Boolean(meta) || connected.has(user.id) || Boolean(bot?.mode === 'provider' && bot.provider_id && bot.model)),
        bot: bot ? { owner_id: bot.owner_id, mode: bot.mode, model: bot.model, driver_hint: bot.driver_hint, runtime_meta: meta ?? null } : null,
        roles: roleMap.get(user.id) ?? [],
      }
    })
  }

  function memberUpdated(id: string) {
    const [member] = members([id])
    if (member) publish({ type: 'member.updated', member })
  }

  function hello(id: string, bridge: BridgeConnection, meta: BridgeRuntime) {
    if (bridges.get(id) !== bridge) return
    bridge.runtime = meta
    db.update(bots).set({ runtime_meta_json: meta }).where(eq(bots.user_id, id)).run()
    publish({ type: 'presence.update', user_id: id, online: true, runtime_meta: meta })
  }

  function detach(id: string, bridge: BridgeConnection) {
    if (bridges.get(id) !== bridge) return
    bridges.delete(id)
    metricsMap.delete(id)
    rpc.get(bridge)?.disconnect()
    rpc.delete(bridge)
    db.update(bots).set({ runtime_meta_json: null }).where(eq(bots.user_id, id)).run()
    if (bridge.runtime) publish({ type: 'presence.update', user_id: id, online: false })
  }

  async function listBridgeFs(botId: string, path?: string): Promise<BridgeFsList> {
    const bot = db.select({ bot: bots, user: users }).from(bots)
      .innerJoin(users, eq(bots.user_id, users.id))
      .where(eq(bots.user_id, botId)).get()
    if (bot && !bot.user.disabled && bot.bot.mode === 'local') {
      if (!localRunner?.enabled) throw new ApiFailure(403, 'LOCAL_AGENT_DISABLED', 'Local agent execution is disabled on this server')
      return localRunner.listFs(path, bot.bot.local_cwd)
    }
    const reply = await device(botId).request({ type: 'fs.list', request_id: randomUUID(), path })
    return { path: reply.path, parent: reply.parent, entries: reply.entries }
  }

  async function listBridgeTree(botId: string, path?: string) {
    return device(botId).request({ type: 'fs.tree', request_id: randomUUID(), path })
  }

  async function readBridgeFile(botId: string, path: string, maxBytes?: number) {
    return device(botId).request({ type: 'fs.read', request_id: randomUUID(), path, max_bytes: maxBytes })
  }

  async function execBridgeGit(botId: string, cwd: string, op: 'status' | 'diff', path?: string, staged?: boolean) {
    return device(botId).request({ type: 'git.exec', request_id: randomUUID(), cwd, op, path, staged })
  }

  function setMetrics(id: string, metrics: Omit<BridgeMetrics, 'reported_at'>) {
    metricsMap.set(id, { ...metrics, reported_at: Date.now() })
  }

  function listBridgeModels(botId: string, workDir?: string | null) {
    const bridge = bridges.get(botId)
    if (!bridge?.runtime?.session_model_options || bridge.ws.readyState !== WebSocket.OPEN) return Promise.resolve(null)
    const entries = modelCatalogs.get(bridge) ?? new Map<string, ModelCatalogCacheEntry>()
    modelCatalogs.set(bridge, entries)
    const key = workDir ?? ''
    const now = Date.now()
    const cached = entries.get(key)
    if (cached && cached.expires > now) return cached.result
    const result = device(botId).request({ type: 'models.list', request_id: randomUUID(), work_dir: workDir ?? undefined })
      .then(reply => reply.catalog, () => null)
    entries.set(key, { expires: now + 30_000, result })
    if (entries.size > 64) entries.delete(entries.keys().next().value!)
    void result.then(value => { if (!value && entries.get(key)?.result === result) entries.delete(key) })
    return result
  }

  function getMetrics(id: string): BridgeMetrics | undefined {
    return metricsMap.get(id)
  }

  function closeBridge(id: string, reason: string) {
    const bridge = bridges.get(id)
    if (!bridge) return
    detach(id, bridge)
    bridge.ws.close(4001, reason)
  }

  return {
    clients, bridges, closeBridge, publish, direct, clientIds, runtime, allRuntimes, executionDevices, online, members,
    memberUpdated, hello, detach, listBridgeFs, listBridgeTree, readBridgeFile, execBridgeGit,
    setMetrics, getMetrics, listBridgeModels,
    async steerBridge(botId: string, connection: BridgeConnection, run_id: string, instruction: SteerRequest) {
      if (bridges.get(botId) !== connection || !connection.runtime?.pi_steering) return 'rejected' as const
      const reply = await device(botId).request({ type: 'run.steer', run_id, request_id: randomUUID(), instruction })
      return reply.status
    },
    receiveReply: (bridge: BridgeConnection, reply: BridgeReply) => rpc.get(bridge)?.receive(reply),
  }
}
