import {
  createCipheriv, createECDH, createPrivateKey, createSign, generateKeyPairSync,
  hkdfSync, randomBytes, randomUUID,
} from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { pushSubscribeSchema } from '@chiorim/shared'
import type { PushSubscriptionInfo } from '@chiorim/shared'
import type { App, Services } from './app.js'
import { pushSubscriptions, users } from './db.js'
import type { Database, PushSubscriptionRow } from './db.js'
import { body, fail } from './errors.js'
import type { OpsLog } from './ops.js'
import type { createRealtime } from './realtime.js'

type VapidKeys = { publicKey: string; privateKeyPem: string }

function b64url(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function fromB64url(str: string): Buffer {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4)
  return Buffer.from(padded, 'base64')
}

function loadOrCreateVapid(dataDir: string): VapidKeys {
  const file = join(dataDir, '.vapid.json')
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as VapidKeys
      if (parsed.publicKey && parsed.privateKeyPem) return parsed
    } catch { /* regenerate */ }
  }
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string }
  const uncompressed = Buffer.concat([Buffer.from([0x04]), fromB64url(jwk.x), fromB64url(jwk.y)])
  const keys: VapidKeys = {
    publicKey: b64url(uncompressed),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  }
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    writeFileSync(file, JSON.stringify(keys, null, 2), { mode: 0o600 })
  } catch { /* in-memory fallback */ }
  return keys
}

export function buildVapidHeader(endpoint: string, keys: VapidKeys, subject = 'mailto:admin@chlorim.local'): string {
  const aud = new URL(endpoint).origin
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600
  const head = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const claims = b64url(Buffer.from(JSON.stringify({ aud, exp, sub: subject })))
  const signingInput = `${head}.${claims}`
  const signer = createSign('SHA256')
  signer.update(signingInput)
  const sig = signer.sign({ key: createPrivateKey(keys.privateKeyPem), dsaEncoding: 'ieee-p1363' })
  return `vapid t=${signingInput}.${b64url(sig)}, k=${keys.publicKey}`
}

/**
 * RFC 8291 (aes128gcm) Web Push payload encryption using pure node:crypto.
 */
export function encryptWebPushPayload(plaintext: string, p256dhB64: string, authB64: string): Buffer {
  const uaPublic = fromB64url(p256dhB64)
  const authSecret = fromB64url(authB64)
  const asEcdh = createECDH('prime256v1')
  const asPublic = asEcdh.generateKeys()
  const sharedSecret = asEcdh.computeSecret(uaPublic)

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic])
  const ikm = Buffer.from(hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32))

  const salt = randomBytes(16)
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16))
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12))

  const cipher = createCipheriv('aes-128-gcm', cek, nonce)
  const padded = Buffer.concat([Buffer.from(plaintext, 'utf8'), Buffer.from([0x02])])
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()])

  const rs = Buffer.alloc(4)
  rs.writeUInt32BE(4096, 0)
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, encrypted])
}

export type PushPayload = {
  title: string
  body: string
  url?: string
  tag?: string
  urgent?: boolean
}

export function createPushService(
  db: Database,
  dataDir: string,
  realtime: ReturnType<typeof createRealtime>,
  opsLog: OpsLog,
) {
  const keys = loadOrCreateVapid(dataDir)

  async function sendToSubscription(sub: PushSubscriptionRow, payload: PushPayload) {
    try {
      const bodyBuf = encryptWebPushPayload(JSON.stringify(payload), sub.p256dh, sub.auth)
      const authHeader = buildVapidHeader(sub.endpoint, keys)
      const res = await fetch(sub.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          TTL: '86400',
          Urgency: payload.urgent ? 'high' : 'normal',
          Authorization: authHeader,
        },
        body: new Uint8Array(bodyBuf),
        signal: AbortSignal.timeout(10_000),
      })
      if (res.status === 404 || res.status === 410) {
        db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id)).run()
      }
    } catch (err) {
      opsLog.log('warn', 'system', `Web Push delivery failed: ${err instanceof Error ? err.message : 'network error'}`)
    }
  }

  function notifyUsers(userIds: Iterable<string>, payload: PushPayload) {
    const now = Date.now()
    const rawTargets = [...new Set(userIds)].filter(id => payload.urgent || !realtime.online(id))
    if (!rawTargets.length) return
    const allowed = payload.urgent
      ? rawTargets
      : db.select({ id: users.id, dnd_until: users.dnd_until }).from(users)
          .where(inArray(users.id, rawTargets)).all()
          .filter(u => !u.dnd_until || u.dnd_until <= now)
          .map(u => u.id)
    if (!allowed.length) return
    const subs = db.select().from(pushSubscriptions).where(inArray(pushSubscriptions.user_id, allowed)).all()
    for (const sub of subs) void sendToSubscription(sub, payload)
  }

  return {
    publicKey: keys.publicKey,
    notifyUsers,
  }
}

export type PushService = ReturnType<typeof createPushService>

export function registerPush(app: App, { db, push }: Services) {
  app.get('/api/push/vapid-key', c => c.json({ public_key: push.publicKey, enabled: true }))

  app.get('/api/push/subscriptions', c => {
    const userId = c.get('user').id
    const rows = db.select().from(pushSubscriptions)
      .where(eq(pushSubscriptions.user_id, userId))
      .orderBy(desc(pushSubscriptions.created_at))
      .all()
      .map(({ id, endpoint, user_agent, created_at }): PushSubscriptionInfo => ({ id, endpoint, user_agent, created_at }))
    return c.json(rows)
  })

  app.post('/api/push/subscribe', async c => {
    const userId = c.get('user').id
    const input = await body(c, pushSubscribeSchema)
    const userAgent = (c.req.header('User-Agent') ?? '').slice(0, 250)
    const now = Date.now()
    const existing = db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, input.endpoint)).get()
    if (existing) {
      const updated = db.update(pushSubscriptions).set({
        user_id: userId, p256dh: input.keys.p256dh, auth: input.keys.auth, user_agent: userAgent,
      }).where(eq(pushSubscriptions.id, existing.id)).returning().get()
      return c.json({
        id: updated.id, endpoint: updated.endpoint, user_agent: updated.user_agent, created_at: updated.created_at,
      } satisfies PushSubscriptionInfo)
    }
    const row = db.insert(pushSubscriptions).values({
      id: randomUUID(), user_id: userId, endpoint: input.endpoint,
      p256dh: input.keys.p256dh, auth: input.keys.auth, user_agent: userAgent, created_at: now,
    }).returning().get()
    return c.json({
      id: row.id, endpoint: row.endpoint, user_agent: row.user_agent, created_at: row.created_at,
    } satisfies PushSubscriptionInfo, 201)
  })

  app.delete('/api/push/subscriptions/:id', c => {
    const userId = c.get('user').id
    const deleted = db.delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.id, c.req.param('id')), eq(pushSubscriptions.user_id, userId))).run()
    if (!deleted.changes) fail(404, 'SUBSCRIPTION_NOT_FOUND', 'Push subscription not found')
    return c.json({ ok: true as const })
  })
}
