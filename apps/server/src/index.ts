import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHIORIM_VERSION } from '@chiorim/shared'
import { createChiorServer } from './server.js'

function integer(name: string, fallback: number, min: number, max: number) {
  const raw = process.env[name]
  const value = raw === undefined ? fallback : Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`Invalid ${name}`)
  return value
}

function flag(name: string) {
  const value = process.env[name]
  if (!value || value === 'false') return false
  if (value !== 'true') throw new Error('Invalid ' + name + ': use true or false')
  return true
}

function serve() {
  const isStandalone = import.meta.url.includes('/$bunfs/')
  const defaultDataDir = isStandalone
    ? resolve(process.cwd(), 'data')
    : fileURLToPath(new URL('../../../data', import.meta.url))
  const defaultWebDist = isStandalone
    ? [resolve(dirname(process.execPath), 'web'), resolve(process.cwd(), 'web'), resolve(process.cwd(), 'apps/web/dist')].find(dir => existsSync(resolve(dir, 'index.html')))
    : undefined

  const port = integer('PORT', 3000, 1, 65535)
  const host = process.env.HOST ?? '127.0.0.1'
  const { server, close } = createChiorServer({
    dataDir: process.env.DATA_DIR ?? defaultDataDir,
    database: process.env.DATABASE_PATH,
    appSecret: process.env.APP_SECRET,
    corsOrigins: process.env.CORS_ORIGINS?.split(',').map(value => value.trim()).filter(Boolean),
    secureCookies: flag('COOKIE_SECURE'),
    trustProxy: flag('TRUST_PROXY'),
    uploadLimit: integer('UPLOAD_MAX_BYTES', 10 * 1024 * 1024, 1, 100 * 1024 * 1024),
    webDistDir: process.env.WEB_DIST_DIR ?? defaultWebDist,
    publicUploads: flag('PUBLIC_UPLOADS'),
    bridgePublicUrl: process.env.BRIDGE_PUBLIC_URL,
    localAgent: {
      enabled: flag('LOCAL_AGENT_ENABLED'),
      allowedRoots: process.env.LOCAL_ALLOWED_ROOTS?.split(',').map(value => value.trim()).filter(Boolean),
      defaultCwd: process.env.LOCAL_DEFAULT_CWD?.trim() || undefined,
    },
  })
  server.listen(port, host, () => console.log(`ChiorIM v${CHIORIM_VERSION} listening on ${host}:${port}`))
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => { void close().catch(error => { console.error(error); process.exitCode = 1 }) })
  }
}

const [command, ...args] = process.argv.slice(2)
if (!command) serve()
else if (command === '--version') console.log(CHIORIM_VERSION)
else if (command === 'restore') {
  const { runRestore } = await import('./restore.js')
  await runRestore(args)
} else {
  console.error('Usage: chiorim-server [--version | restore <source> <target> [--secret-file <file>]]')
  process.exitCode = 1
}
