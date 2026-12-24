import type { LocalDriverName } from '../domain.js'
import type { CliDriver } from './common.js'
import { runCodex } from './codex.js'
import { runClaude } from './claude.js'
import { runAntigravity } from './antigravity.js'
import { runPi } from './pi.js'

export type { OnSteerReady, Steer } from './common.js'
export { conversationPrompt } from './common.js'
export { childEnvironment, processJson, resolveExecutable, withAugmentedPath } from './process.js'

export const cliDrivers: Record<LocalDriverName, CliDriver> = {
  codex: runCodex, 'claude-code': runClaude, antigravity: runAntigravity, pi: runPi,
}
