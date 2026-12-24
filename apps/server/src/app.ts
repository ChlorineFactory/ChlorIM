import { resolve } from 'node:path'
import { externalOrigin, originPolicy, publicUrl } from './origin.js'
import { fileURLToPath } from 'node:url'
import { getCookie, setCookie } from 'hono/cookie'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import type { Context } from 'hono'
import { CHIORIM_VERSION } from '@chiorim/shared'
import type { User } from '@chiorim/shared'
import { createAutomationService } from './automation.js'
import type { AutomationService } from './automation.js'
import { createAuditService, registerAudit } from './audit.js'
import type { AuditService } from './audit.js'
import { COOKIE, bearer, registerAuth, requestToken } from './auth.js'
import { createChat } from './chat.js'
import { registerChat } from './chat-routes.js'
import { openDatabase } from './db.js'
import type { OpenDatabase } from './db.js'
import { createEngine } from './engine.js'
import { ApiFailure, fail } from './errors.js'
import { createGovernance, registerGovernance } from './governance.js'
import type { GovernanceService } from './governance.js'
import { createImBridgeService, registerImBridges } from './im-bridge.js'
import type { ImBridgeService } from './im-bridge.js'
import { createRichImService, registerRichIm } from './im-rich.js'
import type { RichImService } from './im-rich.js'
import { createInboxService, registerInbox } from './inbox.js'
import type { InboxService } from './inbox.js'
import { createLocalRunner } from './local-runner.js'
import type { LocalAgentOptions, LocalRunner } from './local-runner.js'
import { registerManagement } from './management.js'
import { registerMemories } from './memory.js'
import { createOpsLog, registerOps } from './ops.js'
import type { OpsLog } from './ops.js'
import { createPermissionService, registerPermissions } from './permissions.js'
import type { PermissionService } from './permissions.js'
import { createPushService, registerPush } from './push.js'
import type { PushService } from './push.js'
import { createRealtime } from './realtime.js'
import { createScheduledService, registerScheduled } from './scheduled.js'
import type { ScheduledService } from './scheduled.js'
import { createSecretBox, loadSecret } from './security.js'
import { registerUploads } from './uploads.js'
import { botTokenPattern, createIdentity } from './identity.js'
import { createRateLimits } from './rate-limit.js'
import { registerStatic } from './static.js'
import { registerWebhooks } from './webhooks.js'
import { registerWorkbench } from './workbench.js'

export type App = Hono<{ Variables: { user: User; sessionId: string; recheckAuth?: () => void } }>
export type ServerOptions = {
  dataDir?: string
  database?: string
  appSecret?: string
  corsOrigins?: string[]
  trustProxy?: boolean
  secureCookies?: boolean
  uploadLimit?: number
  bridgePublicUrl?: string
  rateLimit?: boolean
  publicUploads?: boolean
  webDistDir?: string
  localAgent?: LocalAgentOptions
}

export type Services = OpenDatabase & {
  realtime: ReturnType<typeof createRealtime>
  chat: ReturnType<typeof createChat>
  engine: ReturnType<typeof createEngine>
  localRunner: LocalRunner
  opsLog: OpsLog
  automation: AutomationService
  governance: GovernanceService
  push: PushService
  imBridge: ImBridgeService
  permissions: PermissionService
  inbox: InboxService
  audit: AuditService
  richIm: RichImService
  scheduled: ScheduledService
  secret: ReturnType<typeof createSecretBox>
  dataDir: string
  secureCookies: boolean
  publicOrigin(self: string, host?: string, proto?: string): string
  limits: ReturnType<typeof createRateLimits>
  bridgePublicUrl?: string
}

type ChiorApp = Services & ReturnType<typeof createIdentity> & {
  app: App
  allowedOrigin(origin: string | undefined, self: string, forwardedHost?: string, forwardedProto?: string): boolean
}

function createServices(options: ServerOptions): Services {
  const dataDir = resolve(options.dataDir ?? 'data')
  const secret = createSecretBox(loadSecret(dataDir, options.appSecret))
  const { db, sqlite } = openDatabase(options.database ?? resolve(dataDir, 'chiorim.db'), secret)
  const localRunner = createLocalRunner(options.localAgent)
  const opsLog = createOpsLog()
  const audit = createAuditService(db)
  const permissions = createPermissionService(db)
  const realtime = createRealtime(db, localRunner, permissions)
  const inbox = createInboxService(db, realtime, permissions)
  const governance = createGovernance(db)
  const push = createPushService(db, dataDir, realtime, opsLog)
  const chat = createChat(db, realtime.publish, realtime.direct, permissions, inbox)
  const richIm = createRichImService(db, row => {
    realtime.publish({ type: 'message.updated', message: chat.dto(row) }, row.channel_id)
  })
  chat.setOnMessageCreated(row => richIm.unfurlMessageLinks(row))
  const engine = createEngine(db, chat, realtime, secret, dataDir, localRunner, opsLog, governance, push, permissions, inbox)
  const automation = createAutomationService({ db, chat, engine, opsLog })
  const imBridge = createImBridgeService({ db, chat, engine, secret, opsLog, permissions })
  const scheduled = createScheduledService({ db, chat, engine, imBridge, inbox, push })
  engine.setExternalNotifier(msg => imBridge.onMessage(msg))
  return {
    db, sqlite, realtime, chat, engine, localRunner, opsLog, automation, governance, push, imBridge, permissions, inbox, audit, richIm, scheduled,
    secret, dataDir, limits: createRateLimits(options.rateLimit ?? true), secureCookies: options.secureCookies ?? false,
    publicOrigin: (self, host, proto) => externalOrigin(self, options.trustProxy ?? false, host, proto),
    bridgePublicUrl: options.bridgePublicUrl,
  }
}

export function createApp(options: ServerOptions = {}): ChiorApp {
  const defaults = ['development', 'test'].includes(process.env.NODE_ENV ?? '') ? ['http://localhost:5173'] : []
  const origins = (options.corsOrigins ?? defaults).map(value => publicUrl(value, 'CORS_ORIGINS'))
  const bridgePublicUrl = options.bridgePublicUrl ? publicUrl(options.bridgePublicUrl, 'BRIDGE_PUBLIC_URL') : undefined
  if (options.secureCookies && bridgePublicUrl?.startsWith('ws:')) throw new Error('COOKIE_SECURE requires wss:// for BRIDGE_PUBLIC_URL')
  const allowedOrigin = originPolicy(origins, options.trustProxy ?? false, options.secureCookies ?? false)
  const services = createServices({ ...options, bridgePublicUrl })
  const uploadLimit = options.uploadLimit ?? 10 * 1024 * 1024
  const publicUploads = options.publicUploads ?? false
  const app: App = new Hono()
  const auth = createIdentity(services.db, services.localRunner.botIdForToken)

  function refreshCookie(c: Context, token: string | undefined, expiresAt: number) {
    if (token && token === getCookie(c, COOKIE) && !c.res.headers.has('Set-Cookie')) {
      setCookie(c, COOKIE, token, {
        httpOnly: true, sameSite: 'Lax', path: '/', secure: services.secureCookies,
        maxAge: Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)),
      })
    }
  }

  function optionalUser(c: Context) {
    const token = requestToken(c)
    const session = auth.identity(token)
    if (!session || session.user.disabled) return null
    refreshCookie(c, token, session.expiresAt)
    return session.user
  }

  async function requireSession(c: Context, next: () => Promise<void>) {
    const token = requestToken(c)
    function validate(touch: boolean) {
      const session = touch ? auth.identity(token) : auth.sessionById(c.get('sessionId'), false)
      if (!session) fail(401, 'UNAUTHENTICATED', 'Sign in required')
      if (session.user.disabled) fail(403, 'ACCOUNT_DISABLED', 'Account is disabled')
      c.set('user', session.user)
      c.set('sessionId', session.sessionId)
      return session
    }
    const session = validate(true)
    c.set('recheckAuth', () => { validate(false) })
    c.header('Cache-Control', 'no-store')
    await next()
    refreshCookie(c, token, session.expiresAt)
  }

  app.onError((error, c) => {
    if (error instanceof ApiFailure) return c.json(error.response(), error.status)
    console.error('Unhandled HTTP error:', error instanceof Error ? error.name : 'Unknown')
    return c.json({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } }, 500)
  })
  app.notFound(c => c.json({ error: { code: 'NOT_FOUND', message: 'Endpoint not found' } }, 404))
  const browserCors = cors({
    origin: (origin, c) => allowedOrigin(
      origin, new URL(c.req.url).origin, c.req.header('X-Forwarded-Host'), c.req.header('X-Forwarded-Proto'),
    ) ? origin : undefined,
    credentials: true,
    allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
  })
  app.use('/api/*', browserCors)
  app.use('/uploads/*', browserCors)
  app.use('/api/*', async (c, next) => {
    const url = new URL(c.req.url)
    const method = c.req.method
    const path = url.pathname
    const incomingWebhook = method === 'POST' && (
      /^\/api\/webhooks\/in\/[^/]+$/.test(path)
      || /^\/api\/im-bridges\/[^/]+\/inbound$/.test(path)
    )
    if (method !== 'GET' && method !== 'HEAD' && !incomingWebhook && !allowedOrigin(
      c.req.header('Origin'), url.origin, c.req.header('X-Forwarded-Host'), c.req.header('X-Forwarded-Proto'),
    )) {
      fail(403, 'ORIGIN_DENIED', 'Origin is not permitted')
    }
    if (((method === 'GET' || method === 'HEAD') && ['/api/health', '/api/auth/bootstrap', '/api/auth/session'].includes(path)) ||
        (method === 'POST' && ['/api/auth/register', '/api/auth/login'].includes(path)) || incomingWebhook) {
      return next()
    }
    const authorization = bearer(c.req.header('Authorization'))
    if (authorization && botTokenPattern.test(authorization)) {
      const validate = () => {
        const bot = auth.botIdentity(authorization)
        if (!bot) fail(401, 'UNAUTHENTICATED', 'Invalid Bot token')
        if (bot.user.disabled) fail(403, 'ACCOUNT_DISABLED', 'Account is disabled')
        c.set('user', bot.user)
      }
      validate()
      c.set('recheckAuth', validate)
      const read = method === 'GET' && (
        ['/api/workspaces', '/api/channels', '/api/search', '/api/users', '/api/memories'].includes(path) || /^\/api\/channels\/[^/]+\/(?:messages|members)$/.test(path)
      )
      const write = (method === 'POST' && (
        path === '/api/uploads'
        || path === '/api/channels'
        || path === '/api/memories'
        || /^\/api\/channels\/[^/]+\/messages$/.test(path)
        || /^\/api\/messages\/[^/]+\/reactions$/.test(path)
      )) || (method === 'PATCH' && /^\/api\/messages\/[^/]+$/.test(path))
      if (!read && !write) fail(403, 'FORBIDDEN', 'Bot token cannot access this endpoint')
      c.header('Cache-Control', 'no-store')
      return next()
    }
    return requireSession(c, next)
  })
  if (!publicUploads) app.use('/uploads/*', requireSession)
  app.use('/api/*', (c, next) => bodyLimit({
    maxSize: c.req.path === '/api/uploads' ? Math.max(uploadLimit, 12 * 1024 * 1024) + 65_536 : 1024 * 1024,
    onError: () => fail(413, 'REQUEST_TOO_LARGE', 'Request body exceeds the limit'),
  })(c, next))

  app.get('/api/health', c => {
    c.header('Cache-Control', 'no-store')
    return c.json({ ok: true as const, version: CHIORIM_VERSION, uptime_s: Math.floor(process.uptime()) })
  })
  registerAuth(app, services, optionalUser)
  const chatRoutes = registerChat(app, services)
  registerManagement(app, services, chatRoutes)
  registerMemories(app, services)
  registerWorkbench(app, services)
  registerOps(app, services)
  registerGovernance(app, services)
  registerPush(app, services)
  registerImBridges(app, services)
  registerPermissions(app, services)
  registerInbox(app, services)
  registerRichIm(app, services)
  registerScheduled(app, services)
  registerAudit(app, services)
  services.automation.registerRoutes(app)
  registerWebhooks(app, services)
  registerUploads(app, services, uploadLimit, publicUploads)
  const defaultWebDir = import.meta.url.includes('/$bunfs/')
    ? resolve(process.cwd(), 'web')
    : fileURLToPath(new URL('../../web/dist', import.meta.url))
  registerStatic(app, options.webDistDir ?? defaultWebDir)
  return { app, allowedOrigin, ...auth, ...services }
}
