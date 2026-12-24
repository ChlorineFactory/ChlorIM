import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { modelIdSchema, reasoningEffortSchema, runtimeModelSchema } from './domain.js'
import type { DriverName, ReasoningEffort, RuntimeModel, RuntimeModelCatalog } from './domain.js'

type Entry = Record<string, unknown>
type Options = { cwd: string; env: NodeJS.ProcessEnv; executable?: string; endpoint?: string; apiKey?: string }
const timeout = 7_000
const run = promisify(execFile)
const object = (value: unknown): Entry => value && typeof value === 'object' ? value as Entry : {}
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : []

function efforts(value: unknown): ReasoningEffort[] {
  return [...new Set(array(value).flatMap(item => {
    const effort = reasoningEffortSchema.safeParse(typeof item === 'string' ? item : object(item).reasoningEffort)
    return effort.success ? [effort.data] : []
  }))].slice(0, 20)
}

function catalog(rows: Array<{ id: unknown; label?: unknown; effort?: unknown; route?: RuntimeModel['route'] }>, defaultId?: unknown): RuntimeModelCatalog {
  const found = new Map<string, RuntimeModel>()
  for (const row of rows) {
    const parsed = runtimeModelSchema.safeParse({ id: row.id, label: typeof row.label === 'string' && row.label.trim() ? row.label : row.id,
      reasoning_efforts: efforts(row.effort), ...(row.route ? { route: row.route } : {}) })
    if (parsed.success && !found.has(parsed.data.id)) found.set(parsed.data.id, parsed.data)
    if (found.size === 1000) break
  }
  const parsedDefault = modelIdSchema.safeParse(defaultId)
  return { default_model: parsedDefault.success ? parsedDefault.data : null, models: [...found.values()] }
}

async function exchange<T>(command: string, args: string[], { cwd, env }: Options,
  start: Entry, handle: (frame: Entry, send: (entry: Entry) => void) => T | undefined): Promise<T> {
  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], signal: AbortSignal.timeout(timeout) })
  child.on('error', () => {})
  child.stdin.on('error', () => {})
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const send = (entry: Entry) => child.stdin.write(JSON.stringify(entry) + '\n')
  try {
    send(start)
    for await (const line of lines) {
      if (line.length > 2_000_000) throw new Error('Model list response exceeded the size limit')
      let frame: Entry
      try { frame = object(JSON.parse(line)) } catch { continue }
      const value = handle(frame, send)
      if (value !== undefined) return value
    }
    throw new Error('The runtime did not return a model catalog')
  } finally {
    lines.close()
    child.stdin.end()
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
}

function codexModels(options: Options) {
  const rows: Entry[] = []
  let defaultModel: unknown
  let configRead = false
  let cursor: unknown
  let pages = 0
  return exchange(options.executable ?? 'codex', ['app-server'], options, {
    id: 1, method: 'initialize', params: { clientInfo: { name: 'chiorim', title: 'ChiorIM', version: '1' } },
  }, (frame, send) => {
    if (frame.id === 1) {
      if (frame.error) throw new Error('Could not initialize Codex model discovery')
      send({ method: 'initialized' })
      send({ id: 2, method: 'config/read', params: { includeLayers: false, cwd: options.cwd } })
      send({ id: 3, method: 'model/list', params: { includeHidden: false, limit: 100 } })
    } else if (frame.id === 2) {
      configRead = true
      defaultModel = object(object(frame.result).config).model
    } else if (frame.id === 3) {
      const result = object(frame.result)
      if (!Array.isArray(result.data)) throw new Error('Codex did not return a model catalog')
      rows.push(...result.data.map(object))
      cursor = result.nextCursor
      pages += 1
      if (typeof cursor === 'string' && cursor && pages < 10) {
        send({ id: 3, method: 'model/list', params: { cursor, includeHidden: false, limit: 100 } })
      }
    }
    if (configRead && pages && (!cursor || pages === 10)) {
      return catalog(rows.filter(row => row.hidden !== true).map(row => ({
        id: row.model ?? row.id, label: row.displayName, effort: row.supportedReasoningEfforts,
      })), defaultModel ?? rows.find(row => row.isDefault === true)?.model)
    }
  })
}

function piModels(options: Options) {
  let defaultId: string | undefined
  return exchange(options.executable ?? 'pi', ['--mode', 'rpc', '--offline', '--no-session', '--no-approve', '--no-extensions', '--no-mcp'],
    options, { type: 'get_state', id: 'state' }, (frame, send) => {
      if (frame.type !== 'response') return
      if (frame.id === 'state') {
        const current = object(object(frame.data).model)
        if (current.provider && current.id) defaultId = current.provider + '/' + current.id
        send({ type: 'get_available_models', id: 'models' })
      } else if (frame.id === 'models') {
        const models = object(frame.data).models
        if (!Array.isArray(models)) throw new Error('Pi did not return a model catalog')
        return catalog(models.flatMap(value => {
          const { id, provider, name, reasoning, thinkingLevelMap } = object(value)
          if (typeof id !== 'string' || typeof provider !== 'string') return []
          const mapping = object(thinkingLevelMap)
          const levels = ['off', 'minimal', 'low', 'medium', 'high'].filter(level => mapping[level] !== null)
          for (const level of ['xhigh', 'max']) if (typeof mapping[level] === 'string') levels.push(level)
          return [{ id: provider + '/' + id, label: (String(name || id) + ' · ' + provider).slice(0, 256),
            effort: reasoning ? levels : [] }]
        }), defaultId)
      }
    })
}

function claudeModels(options: Options) {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--no-session-persistence', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}']
  return exchange(options.executable ?? 'claude', args, options, {
    type: 'control_request', request_id: 'models', request: { subtype: 'initialize', hooks: null },
  }, frame => {
    const response = object(frame.response)
    if (frame.type !== 'control_response' || response.request_id !== 'models') return
    const models = object(response.response).models
    if (response.subtype !== 'success' || !Array.isArray(models)) throw new Error('Claude Code did not return a model catalog')
    return catalog(models.map(item => {
      const { value, displayName, supportedEffortLevels, supportsEffort } = object(item)
      return { id: value, label: displayName, effort: supportsEffort === false ? [] : supportedEffortLevels }
    }), models.find(item => object(item).value === 'default') ? 'default' : undefined)
  })
}

async function antigravityModels(options: Options) {
  const { stdout } = await run(options.executable ?? 'agy', ['models'], {
    cwd: options.cwd, env: { ...options.env, NO_COLOR: '1' }, timeout, maxBuffer: 1_000_000,
  })
  const models = new Map<string, { id: string; label: string; effort: ReasoningEffort[] }>()
  for (const line of stdout.split(/\r?\n/)) {
    const [slug, label] = line.trim().split('\t')
    if (!slug || !label) continue
    const variant = /^(.*)-(low|medium|high|xhigh|max)$/.exec(slug)
    const display = /^(.*) \((low|medium|high|xhigh|max)\)$/i.exec(label)
    if (variant && display?.[2].toLowerCase() === variant[2]) {
      const id = variant[1]
      const model = models.get(id) ?? { id, label: display[1], effort: [] }
      model.effort.push(reasoningEffortSchema.parse(variant[2]))
      models.set(id, model)
    } else {
      models.set(slug, models.get(slug) ?? { id: slug, label, effort: [] })
    }
  }
  return catalog([...models.values()])
}

async function hermesModels(options: Options) {
  const endpoint = (options.endpoint ?? 'http://127.0.0.1:8642/v1/chat/completions').replace(/\/+$/, '')
  const base = endpoint.replace(/\/chat\/completions$/, '')
  const signal = AbortSignal.timeout(timeout)
  const get = async (url: string) => {
    const response = await fetch(url, { redirect: 'error', signal,
      headers: options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {} })
    if (!response.ok) { await response.body?.cancel(); return null }
    return object(await response.json())
  }
  const [inventory, compat] = await Promise.all([
    get(`${base.replace(/\/v1$/, '')}/api/model/options?include_unconfigured=false`).catch(() => null),
    get(`${base}/models`).catch(() => null),
  ])
  if (!inventory && !compat) throw new Error('Hermes did not return a model catalog')
  const aliases = array(compat?.data).map(object)
  const rows = array(inventory?.providers).map(object).flatMap(provider => {
    if (typeof provider.slug !== 'string') return []
    const slug = provider.slug
    return array(provider.models).flatMap(model => {
      if (typeof model !== 'string') return []
      const caps = object(object(provider.capabilities)[model])
      const supported = caps.reasoning === true ? ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] : []
      if (caps.can_disable_reasoning === true) supported.unshift('none')
      const id = 'hermes:' + createHash('sha256').update(JSON.stringify([slug, model])).digest('hex')
      return [{ id, label: `${model} · ${typeof provider.name === 'string' ? provider.name : slug}`.slice(0, 256),
        effort: caps.supported_efforts ?? supported, route: { provider: slug, model } }]
    })
  })
  const current = rows.find(row => row.route.provider === inventory?.provider && row.route.model === inventory?.model)
  return catalog([...rows, ...aliases.map(row => ({ id: row.id, label: row.name, effort: row.reasoning_efforts }))], current?.id ?? aliases[0]?.id)
}

export function discoverRuntimeModels(driver: Exclude<DriverName, 'custom'>, options: Options): Promise<RuntimeModelCatalog> {
  switch (driver) {
    case 'pi': return piModels(options)
    case 'codex': return codexModels(options)
    case 'claude-code': return claudeModels(options)
    case 'antigravity': return antigravityModels(options)
    case 'hermes': return hermesModels(options)
  }
}
