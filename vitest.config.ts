import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: [
      { find: '@chiorim/shared/cli', replacement: fileURLToPath(new URL('./packages/shared/src/cli/index.ts', import.meta.url)) },
      { find: '@chiorim/shared/runtime-models', replacement: fileURLToPath(new URL('./packages/shared/src/runtime-models.ts', import.meta.url)) },
      { find: '@chiorim/shared', replacement: fileURLToPath(new URL('./packages/shared/src/index.ts', import.meta.url)) },
    ],
  },
  test: { testTimeout: 15_000 },
})
