import type { Message } from '@chiorim/shared'

export type ArtifactKind = 'html' | 'svg' | 'mermaid' | 'markdown'

export type ArtifactItem = {
  id: string
  messageId: string
  authorName: string
  createdAt: number
  kind: ArtifactKind
  title: string
  code: string
}

const FENCE_RE = /```([a-zA-Z0-9_-]+)?[ \t]*\n([\s\S]*?)```/g

function mapKind(rawLang: string): ArtifactKind | null {
  const lang = rawLang.trim().toLowerCase()
  if (lang === 'html' || lang === 'htm') return 'html'
  if (lang === 'svg') return 'svg'
  if (lang === 'mermaid') return 'mermaid'
  if (lang === 'markdown' || lang === 'md') return 'markdown'
  return null
}

function guessTitle(kind: ArtifactKind, code: string, index: number): string {
  if (kind === 'html') {
    const m = /<title[^>]*>([^<]{1,80})<\/title>/i.exec(code) ?? /<h1[^>]*>([^<]{1,80})<\/h1>/i.exec(code)
    if (m?.[1]?.trim()) return m[1].trim()
    return `HTML 画布 #${index + 1}`
  }
  if (kind === 'svg') return `SVG 矢量图 #${index + 1}`
  if (kind === 'mermaid') {
    const first = code.trim().split('\n', 1)[0]?.slice(0, 40)
    return first ? `流程图 · ${first}` : `Mermaid 图表 #${index + 1}`
  }
  const heading = /^#\s+(.{1,60})/m.exec(code)
  return heading?.[1]?.trim() || `文档预览 #${index + 1}`
}

export function extractMessageArtifacts(message: Message): ArtifactItem[] {
  if (!message.content || !message.content.includes('```')) return []
  const out: ArtifactItem[] = []
  let idx = 0
  for (const match of message.content.matchAll(FENCE_RE)) {
    const kind = mapKind(match[1] ?? '')
    const code = (match[2] ?? '').trim()
    if (!kind || code.length < 16) continue
    if (kind === 'markdown' && code.length < 80) continue
    out.push({
      id: `${message.id}:art:${idx}`,
      messageId: message.id,
      authorName: message.webhook_name ?? message.author.display_name,
      createdAt: message.created_at,
      kind,
      title: guessTitle(kind, code, idx),
      code,
    })
    idx++
  }
  return out
}

export function extractArtifacts(messages: Message[]): ArtifactItem[] {
  const list: ArtifactItem[] = []
  for (const message of messages) {
    list.push(...extractMessageArtifacts(message))
  }
  return list.reverse()
}

export function buildSandboxSrcdoc(artifact: ArtifactItem): string {
  if (artifact.kind === 'svg') {
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;padding:16px;min-height:100%;box-sizing:border-box;display:grid;place-items:center;background:#0e1614;color:#ebf5f1;font-family:system-ui,sans-serif;}
      svg{max-width:100%;height:auto;}
    </style></head><body>${artifact.code}</body></html>`
  }
  if (artifact.kind === 'html') {
    if (/<html[\s>]|<!doctype/i.test(artifact.code)) return artifact.code
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      body{margin:0;padding:16px;font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;background:#111b19;color:#ebf5f1;}
      a{color:#2dd4a0;}
    </style></head><body>${artifact.code}</body></html>`
  }
  return ''
}
