import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import {
  ALL_CHANNEL_PERMISSIONS, channelPermissionOverwritePutSchema, roleCreateSchema, rolePatchSchema, userRolesPutSchema,
} from '@chiorim/shared'
import type { ChannelPermission, ChannelPermissionOverwrite, Role, RoleSummary, User } from '@chiorim/shared'
import type { App, Services } from './app.js'
import { adminOnly } from './auth.js'
import {
  channelMembers, channelPermissionOverwrites, channels, roles, userRoles, users,
} from './db.js'
import type { ChannelRow, Database, RoleRow } from './db.js'
import { body, fail } from './errors.js'

export const EVERYONE_ROLE_ID = 'everyone'

const DEFAULT_BOT_PERMS: ChannelPermission[] = [
  'view_channel', 'send_messages', 'attach_files', 'add_reactions', 'trigger_bots',
]

export function createPermissionService(db: Database) {
  function listRoles(): Role[] {
    const all = db.select().from(roles).orderBy(desc(roles.position), asc(roles.created_at)).all()
    const counts = new Map<string, number>()
    for (const row of db.select({ role_id: userRoles.role_id }).from(userRoles).all()) {
      counts.set(row.role_id, (counts.get(row.role_id) ?? 0) + 1)
    }
    return all.map(r => ({
      id: r.id,
      name: r.name,
      color: r.color,
      position: r.position,
      is_default: r.is_default,
      permissions: r.permissions_json,
      member_count: r.is_default ? 0 : (counts.get(r.id) ?? 0),
      created_at: r.created_at,
    }))
  }

  function userRoleRows(userId: string): RoleRow[] {
    const links = db.select({ role_id: userRoles.role_id }).from(userRoles).where(eq(userRoles.user_id, userId)).all()
    if (!links.length) return []
    return db.select().from(roles)
      .where(inArray(roles.id, links.map(l => l.role_id)))
      .orderBy(desc(roles.position), asc(roles.created_at))
      .all()
  }

  function rolesMapForUsers(userIds: string[]): Map<string, RoleSummary[]> {
    const map = new Map<string, RoleSummary[]>()
    if (!userIds.length) return map
    const links = db.select({ user_id: userRoles.user_id, role: roles })
      .from(userRoles)
      .innerJoin(roles, eq(userRoles.role_id, roles.id))
      .where(inArray(userRoles.user_id, userIds))
      .orderBy(desc(roles.position), asc(roles.created_at))
      .all()
    for (const { user_id, role } of links) {
      const list = map.get(user_id) ?? []
      list.push({ id: role.id, name: role.name, color: role.color, position: role.position })
      map.set(user_id, list)
    }
    return map
  }

  function assignRoles(userId: string, roleIds: string[]) {
    const distinct = [...new Set(roleIds)].filter(id => id !== EVERYONE_ROLE_ID)
    if (distinct.length) {
      const found = db.select({ id: roles.id }).from(roles).where(inArray(roles.id, distinct)).all()
      if (found.length !== distinct.length) fail(400, 'ROLE_NOT_FOUND', 'One or more roles do not exist')
    }
    const now = Date.now()
    db.transaction(() => {
      db.delete(userRoles).where(eq(userRoles.user_id, userId)).run()
      if (distinct.length) {
        db.insert(userRoles).values(distinct.map(role_id => ({ user_id: userId, role_id, assigned_at: now }))).run()
      }
    })
  }

  function listOverwrites(channelId: string): ChannelPermissionOverwrite[] {
    return db.select().from(channelPermissionOverwrites)
      .where(eq(channelPermissionOverwrites.channel_id, channelId))
      .orderBy(asc(channelPermissionOverwrites.target_type), asc(channelPermissionOverwrites.target_id))
      .all()
      .map(o => ({
        channel_id: o.channel_id,
        target_type: o.target_type,
        target_id: o.target_id,
        allow: o.allow_json,
        deny: o.deny_json,
        updated_at: o.updated_at,
      }))
  }

  function resolveChannelPermissions(userId: string, room: ChannelRow): Set<ChannelPermission> {
    const user = db.select().from(users).where(eq(users.id, userId)).get()
    if (!user || user.disabled) return new Set()

    const isMember = Boolean(
      db.select({ user_id: channelMembers.user_id }).from(channelMembers)
        .where(and(eq(channelMembers.channel_id, room.id), eq(channelMembers.user_id, userId))).get(),
    )

    // DMs are strictly between their members
    if (room.type === 'dm') {
      if (!isMember) return new Set()
      const dmPerms = new Set<ChannelPermission>(['view_channel', 'send_messages', 'attach_files', 'add_reactions', 'trigger_bots', 'use_workbench'])
      if (user.is_admin) dmPerms.add('manage_messages')
      return dmPerms
    }

    // Site admins always have all permissions on accessible channels (for private channels they must still be member or creator, or explicitly granted)
    if (user.is_admin) {
      if (room.type === 'private' && !isMember && room.created_by !== userId) {
        // Check if explicitly allowed via overwrite
        const overwrites = db.select().from(channelPermissionOverwrites)
          .where(eq(channelPermissionOverwrites.channel_id, room.id)).all()
        const roleIds = new Set(userRoleRows(userId).map(r => r.id))
        const allowedByOverwrite = overwrites.some(o =>
          ((o.target_type === 'user' && o.target_id === userId) || (o.target_type === 'role' && roleIds.has(o.target_id)))
          && o.allow_json.includes('view_channel'),
        )
        if (!allowedByOverwrite) return new Set()
      }
      const all = new Set<ChannelPermission>(ALL_CHANNEL_PERMISSIONS)
      if (room.archived_at) {
        all.delete('send_messages')
        all.delete('attach_files')
        all.delete('add_reactions')
        all.delete('trigger_bots')
      }
      return all
    }

    const overwrites = db.select().from(channelPermissionOverwrites)
      .where(eq(channelPermissionOverwrites.channel_id, room.id)).all()

    // Bots rely on membership + optional user-level overwrites
    if (user.kind === 'bot') {
      if (!isMember) return new Set()
      const set = new Set<ChannelPermission>(DEFAULT_BOT_PERMS)
      const botOv = overwrites.find(o => o.target_type === 'user' && o.target_id === userId)
      if (botOv) {
        for (const p of botOv.deny_json) set.delete(p)
        for (const p of botOv.allow_json) set.add(p)
      }
      if (room.archived_at) {
        set.delete('send_messages')
        set.delete('attach_files')
        set.delete('add_reactions')
      }
      return set
    }

    const assignedRoles = userRoleRows(userId)
    const assignedRoleIds = new Set(assignedRoles.map(r => r.id))
    const everyoneRole = db.select().from(roles).where(eq(roles.id, EVERYONE_ROLE_ID)).get()

    // Base permissions = @everyone union assigned roles
    const perms = new Set<ChannelPermission>(everyoneRole?.permissions_json ?? ['view_channel', 'send_messages', 'attach_files', 'add_reactions', 'trigger_bots', 'use_workbench'])
    for (const r of assignedRoles) {
      for (const p of r.permissions_json) perms.add(p)
    }
    if (room.created_by === userId) {
      perms.add('manage_channel')
      perms.add('manage_messages')
    }

    // 1. Channel @everyone overwrite
    const everyoneOv = overwrites.find(o => o.target_type === 'role' && o.target_id === EVERYONE_ROLE_ID)
    if (everyoneOv) {
      for (const p of everyoneOv.deny_json) perms.delete(p)
      for (const p of everyoneOv.allow_json) perms.add(p)
    }

    // 2. Channel assigned roles overwrites (union all denies first, then union all allows — Discord spec)
    const roleDeny = new Set<ChannelPermission>()
    const roleAllow = new Set<ChannelPermission>()
    let explicitRoleViewAllow = false
    for (const ov of overwrites) {
      if (ov.target_type === 'role' && ov.target_id !== EVERYONE_ROLE_ID && assignedRoleIds.has(ov.target_id)) {
        for (const p of ov.deny_json) roleDeny.add(p)
        for (const p of ov.allow_json) {
          roleAllow.add(p)
          if (p === 'view_channel') explicitRoleViewAllow = true
        }
      }
    }
    for (const p of roleDeny) perms.delete(p)
    for (const p of roleAllow) perms.add(p)

    // 3. Channel user-specific overwrite (highest priority)
    let explicitUserViewAllow = false
    const userOv = overwrites.find(o => o.target_type === 'user' && o.target_id === userId)
    if (userOv) {
      for (const p of userOv.deny_json) perms.delete(p)
      for (const p of userOv.allow_json) {
        perms.add(p)
        if (p === 'view_channel') explicitUserViewAllow = true
      }
    }

    // Private channels require either channel membership or explicit role/user view_channel allow
    if (room.type === 'private' && !isMember && !explicitRoleViewAllow && !explicitUserViewAllow) {
      return new Set()
    }
    // Public/board channels require either membership or explicit role/user view_channel allow
    if (room.type !== 'private' && !isMember && !explicitRoleViewAllow && !explicitUserViewAllow) {
      return new Set()
    }

    if (!perms.has('view_channel')) return new Set()

    if (room.archived_at) {
      perms.delete('send_messages')
      perms.delete('attach_files')
      perms.delete('add_reactions')
      perms.delete('trigger_bots')
    }
    return perms
  }

  function has(userId: string, room: ChannelRow, perm: ChannelPermission): boolean {
    return resolveChannelPermissions(userId, room).has(perm)
  }

  function requirePerm(userId: string, room: ChannelRow, perm: ChannelPermission, message?: string) {
    if (!has(userId, room, perm)) {
      if (room.archived_at && ['send_messages', 'attach_files', 'add_reactions'].includes(perm)) {
        fail(403, 'CHANNEL_ARCHIVED', '此频道已归档为只读状态')
      }
      fail(403, 'PERMISSION_DENIED', message ?? `缺少频道权限：${perm}`)
    }
  }

  return {
    listRoles,
    userRoleRows,
    rolesMapForUsers,
    assignRoles,
    listOverwrites,
    resolveChannelPermissions,
    has,
    requirePerm,
  }
}

export type PermissionService = ReturnType<typeof createPermissionService>

export function registerPermissions(app: App, { db, chat, realtime, permissions, audit }: Services) {
  function syncChannelVisibility(channelId: string) {
    const room = db.select().from(channels).where(eq(channels.id, channelId)).get()
    if (!room) return
    const allHumanIds = db.select({ id: users.id }).from(users)
      .where(and(eq(users.kind, 'human'), eq(users.disabled, false))).all().map(u => u.id)
    for (const uid of allHumanIds) {
      if (permissions.has(uid, room, 'view_channel')) {
        realtime.direct(uid, { type: 'channel.updated', channel: chat.channelDto(room, uid) })
      } else {
        realtime.direct(uid, { type: 'channel.removed', channel_id: room.id })
      }
    }
  }

  function syncAllVisibilityForUser(userId: string) {
    const allRooms = db.select().from(channels).all()
    for (const room of allRooms) {
      if (room.type === 'dm') continue
      if (permissions.has(userId, room, 'view_channel')) {
        realtime.direct(userId, { type: 'channel.updated', channel: chat.channelDto(room, userId) })
      } else {
        realtime.direct(userId, { type: 'channel.removed', channel_id: room.id })
      }
    }
  }

  // Roles CRUD
  app.get('/api/roles', c => c.json(permissions.listRoles()))

  app.post('/api/roles', async c => {
    adminOnly(c.get('user'))
    const input = await body(c, roleCreateSchema)
    const row = db.insert(roles).values({
      id: randomUUID(),
      name: input.name,
      color: input.color ?? null,
      position: input.position,
      is_default: false,
      permissions_json: [...new Set(input.permissions)],
      created_at: Date.now(),
    }).returning().get()
    realtime.publish({ type: 'roles.updated' })
    audit.record(c.get('user').id, 'role.create', 'role', row.id, `创建角色「${row.name}」`)
    return c.json({
      id: row.id, name: row.name, color: row.color, position: row.position,
      is_default: row.is_default, permissions: row.permissions_json, member_count: 0, created_at: row.created_at,
    } satisfies Role, 201)
  })

  app.patch('/api/roles/:id', async c => {
    adminOnly(c.get('user'))
    const id = c.req.param('id')
    const existing = db.select().from(roles).where(eq(roles.id, id)).get()
    if (!existing) fail(404, 'ROLE_NOT_FOUND', 'Role not found')
    const patch = await body(c, rolePatchSchema)
    const updated = db.update(roles).set({
      ...(patch.name !== undefined && !existing.is_default ? { name: patch.name } : {}),
      ...(patch.color !== undefined ? { color: patch.color } : {}),
      ...(patch.position !== undefined && !existing.is_default ? { position: patch.position } : {}),
      ...(patch.permissions !== undefined ? { permissions_json: [...new Set(patch.permissions)] } : {}),
    }).where(eq(roles.id, id)).returning().get()
    realtime.publish({ type: 'roles.updated' })
    audit.record(c.get('user').id, 'role.update', 'role', updated.id, `更新角色「${updated.name}」权限`)
    for (const room of db.select().from(channels).all()) {
      if (room.type !== 'dm') syncChannelVisibility(room.id)
    }
    return c.json({
      id: updated.id, name: updated.name, color: updated.color, position: updated.position,
      is_default: updated.is_default, permissions: updated.permissions_json, member_count: 0, created_at: updated.created_at,
    } satisfies Role)
  })

  app.delete('/api/roles/:id', c => {
    adminOnly(c.get('user'))
    const id = c.req.param('id')
    const existing = db.select().from(roles).where(eq(roles.id, id)).get()
    if (!existing) fail(404, 'ROLE_NOT_FOUND', 'Role not found')
    if (existing.is_default) fail(400, 'CANNOT_DELETE_DEFAULT_ROLE', 'Cannot delete @everyone role')
    const affectedUsers = db.select({ user_id: userRoles.user_id }).from(userRoles).where(eq(userRoles.role_id, id)).all()
    db.transaction(() => {
      db.delete(channelPermissionOverwrites).where(and(eq(channelPermissionOverwrites.target_type, 'role'), eq(channelPermissionOverwrites.target_id, id))).run()
      db.delete(roles).where(eq(roles.id, id)).run()
    })
    realtime.publish({ type: 'roles.updated' })
    for (const u of affectedUsers) {
      realtime.memberUpdated(u.user_id)
      syncAllVisibilityForUser(u.user_id)
    }
    return c.json({ ok: true as const })
  })

  app.put('/api/users/:id/roles', async c => {
    adminOnly(c.get('user'))
    const targetId = c.req.param('id')
    const target = db.select().from(users).where(eq(users.id, targetId)).get()
    if (!target) fail(404, 'USER_NOT_FOUND', 'User not found')
    const { role_ids } = await body(c, userRolesPutSchema)
    permissions.assignRoles(targetId, role_ids)
    realtime.memberUpdated(targetId)
    realtime.publish({ type: 'roles.updated' })
    syncAllVisibilityForUser(targetId)
    audit.record(c.get('user').id, 'user.roles', 'user', targetId, `调整成员 @${target.username} 的角色 (${role_ids.length} 项)`)
    return c.json({ ok: true as const, roles: permissions.rolesMapForUsers([targetId]).get(targetId) ?? [] })
  })

  // Channel Permission Overwrites (Discord 3-state allow / inherit / deny)
  function requireChannelManage(channelId: string, user: User) {
    const room = chat.channelRow(channelId)
    if (room.type === 'dm') fail(400, 'INVALID_DM', 'DM channels do not support permission overwrites')
    if (!user.is_admin && room.created_by !== user.id && !permissions.has(user.id, room, 'manage_channel')) {
      fail(403, 'FORBIDDEN', 'Channel management permission required')
    }
    return room
  }

  app.get('/api/channels/:id/permissions', c => {
    const room = chat.access(c.req.param('id'), c.get('user').id)
    return c.json(permissions.listOverwrites(room.id))
  })

  app.put('/api/channels/:id/permissions/:targetType/:targetId', async c => {
    const room = requireChannelManage(c.req.param('id'), c.get('user'))
    const targetType = c.req.param('targetType')
    const targetId = c.req.param('targetId')
    if (targetType !== 'role' && targetType !== 'user') fail(400, 'INVALID_TARGET', 'targetType must be role or user')
    if (targetType === 'role' && !db.select({ id: roles.id }).from(roles).where(eq(roles.id, targetId)).get()) {
      fail(404, 'ROLE_NOT_FOUND', 'Role not found')
    }
    if (targetType === 'user' && !db.select({ id: users.id }).from(users).where(eq(users.id, targetId)).get()) {
      fail(404, 'USER_NOT_FOUND', 'User not found')
    }
    const input = await body(c, channelPermissionOverwritePutSchema)
    const denySet = new Set(input.deny)
    const allow = [...new Set(input.allow)].filter(p => !denySet.has(p))
    const deny = [...denySet]
    const now = Date.now()
    if (!allow.length && !deny.length) {
      db.delete(channelPermissionOverwrites).where(and(
        eq(channelPermissionOverwrites.channel_id, room.id),
        eq(channelPermissionOverwrites.target_type, targetType),
        eq(channelPermissionOverwrites.target_id, targetId),
      )).run()
    } else {
      db.insert(channelPermissionOverwrites).values({
        channel_id: room.id, target_type: targetType, target_id: targetId,
        allow_json: allow, deny_json: deny, updated_at: now,
      }).onConflictDoUpdate({
        target: [channelPermissionOverwrites.channel_id, channelPermissionOverwrites.target_type, channelPermissionOverwrites.target_id],
        set: { allow_json: allow, deny_json: deny, updated_at: now },
      }).run()
    }
    syncChannelVisibility(room.id)
    audit.record(c.get('user').id, 'channel.permissions', 'channel', room.id, `修改 #${room.name} 频道权限覆写 (${targetType}:${targetId})`)
    return c.json(permissions.listOverwrites(room.id))
  })

  app.delete('/api/channels/:id/permissions/:targetType/:targetId', c => {
    const room = requireChannelManage(c.req.param('id'), c.get('user'))
    const targetType = c.req.param('targetType')
    const targetId = c.req.param('targetId')
    if (targetType !== 'role' && targetType !== 'user') fail(400, 'INVALID_TARGET', 'targetType must be role or user')
    db.delete(channelPermissionOverwrites).where(and(
      eq(channelPermissionOverwrites.channel_id, room.id),
      eq(channelPermissionOverwrites.target_type, targetType),
      eq(channelPermissionOverwrites.target_id, targetId),
    )).run()
    syncChannelVisibility(room.id)
    return c.json({ ok: true as const })
  })
}
