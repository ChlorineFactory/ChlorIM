<script lang="ts">
  import { Moon, Sun } from 'lucide-svelte'
  import SettingsSection from '$lib/components/settings/SettingsSection.svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace }: { workspace: Workspace } = $props()

  function chooseTheme(theme: Workspace['theme']) {
    if (workspace.setTheme(theme)) workspace.toast('已保存', 'success')
    else workspace.toast('无法在当前浏览器保存主题', 'error')
  }

  function chooseLayout(layout: Workspace['chatLayout']) {
    if (workspace.setChatLayout(layout)) workspace.toast('已保存', 'success')
    else workspace.toast('无法在当前浏览器保存聊天布局', 'error')
  }
</script>

<div class="settings-stack">
  <SettingsSection title="界面主题" description="主题偏好保存在当前浏览器">
    <div class="theme-cards" role="group" aria-label="界面主题">
      <button type="button" class="theme-card" class:active={workspace.theme === 'dark'} aria-pressed={workspace.theme === 'dark'}
        onclick={() => chooseTheme('dark')}>
        <Moon size={16} />
        <strong>深色</strong>
      </button>
      <button type="button" class="theme-card" class:active={workspace.theme === 'light'} aria-pressed={workspace.theme === 'light'}
        onclick={() => chooseTheme('light')}>
        <Sun size={16} />
        <strong>浅色</strong>
      </button>
    </div>
  </SettingsSection>

  <SettingsSection title="聊天消息布局" description="选择左对齐的频道流或左右气泡">
    <div class="theme-cards" role="group" aria-label="聊天消息布局">
      <button type="button" class="theme-card" class:active={workspace.chatLayout === 'stream'} aria-pressed={workspace.chatLayout === 'stream'}
        onclick={() => chooseLayout('stream')}>
        <strong>频道流（左对齐）</strong>
      </button>
      <button type="button" class="theme-card" class:active={workspace.chatLayout === 'bubble'} aria-pressed={workspace.chatLayout === 'bubble'}
        onclick={() => chooseLayout('bubble')}>
        <strong>左右气泡（IM 风格）</strong>
      </button>
    </div>
  </SettingsSection>
</div>
