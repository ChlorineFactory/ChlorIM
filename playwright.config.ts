import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.e2e.ts',
  use: { browserName: 'chromium', locale: 'zh-CN', screenshot: 'only-on-failure' },
})
