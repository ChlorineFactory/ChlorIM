import type { Provider, ReasoningEffort } from './domain.js'

const standard = ['low', 'medium', 'high'] as const
const extended = [...standard, 'xhigh', 'max'] as const

export function anthropicThinkingMode(model: string) {
  const family = /^claude-(?:opus|sonnet)-4-(\d+)(?:-|$)/.exec(model)
  if (family && Number(family[1]) >= 6) return 'adaptive'
  if (family || /^claude-(?:3-7-sonnet|haiku-4-5)(?:-|$)/.test(model)) return 'enabled'
  return null
}

export function geminiThinkingMode(model: string) {
  const name = model.replace(/^models\//, '')
  if (/(?:^|-)(?:image|tts|live|embedding)(?:-|$)/.test(name)) return null
  if (/^gemini-(?:3(?:[.-]|$)|[4-9](?:[.-]|$))/.test(name)) return 'level'
  if (/^gemini-2\.5-(?:pro|flash)(?:-|$)/.test(name)) return 'budget'
  return null
}

export function providerReasoningEfforts(type: Provider['type'], model: string): readonly ReasoningEffort[] {
  if (!model) return []
  switch (type) {
    case 'openai_compat': return extended
    case 'anthropic': return anthropicThinkingMode(model) ? standard : []
    case 'gemini':
      if (/^(?:models\/)?gemini-3-pro(?:-|$)/.test(model)) return ['low', 'high']
      return geminiThinkingMode(model) ? standard : []
  }
}
