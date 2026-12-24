<script lang="ts">
  import { Code2, Copy, Download, Eye, Layers, Sparkles } from 'lucide-svelte'
  import type { Channel } from '@chiorim/shared'
  import { copyText } from '$lib/api'
  import { buildSandboxSrcdoc, extractArtifacts } from '$lib/artifacts'
  import { formatTime } from '$lib/format'
  import { renderMarkdown } from '$lib/markdown'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, channel }: { workspace: Workspace; channel: Channel } = $props()

  let mode = $state<'preview' | 'code'>('preview')
  const rows = $derived(workspace.messages.feed(channel.id, null)?.rows ?? [])
  const artifacts = $derived(extractArtifacts(rows))
  const selected = $derived(
    artifacts.find(a => a.id === workspace.activeArtifactId) ?? artifacts[0] ?? null,
  )

  function downloadArtifact() {
    if (!selected) return
    const ext = { html: 'html', svg: 'svg', mermaid: 'mmd', markdown: 'md' }[selected.kind]
    const blob = new Blob([selected.code], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${selected.title.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.${ext}`
    a.click()
    URL.revokeObjectURL(url)
  }

  function askToRefine() {
    if (!selected) return
    workspace.drafts.append(channel.id, workspace.threadId, `请基于产物「${selected.title}」(${selected.kind}) 做如下修改：\n`)
    workspace.toast('已在输入框填入修改前缀', 'success')
  }
</script>

<div class="wb-shell">
  <div class="wb-bar">
    <Layers size={13} />
    {#if artifacts.length}
      <select class="wb-art-select" aria-label="选择产物版本" value={selected?.id ?? ''}
        onchange={(e) => { workspace.activeArtifactId = e.currentTarget.value }}>
        {#each artifacts as item (item.id)}
          <option value={item.id}>[{item.kind.toUpperCase()}] {item.title} · {item.authorName} ({formatTime(item.createdAt)})</option>
        {/each}
      </select>
    {:else}
      <span class="wb-path">Live Artifacts 画布</span>
    {/if}
    {#if selected}
      <button type="button" class="icon-button" class:active-icon={mode === 'preview'} title="预览" aria-label="预览" onclick={() => { mode = 'preview' }}>
        <Eye size={14} />
      </button>
      <button type="button" class="icon-button" class:active-icon={mode === 'code'} title="源码" aria-label="源码" onclick={() => { mode = 'code' }}>
        <Code2 size={14} />
      </button>
    {/if}
  </div>

  {#if !selected}
    <div class="feed-status">
      当前频道暂无可预览产物。<br />
      当任意 Agent 输出 <code>```html</code>、<code>```svg</code>、<code>```mermaid</code> 或长文档时，将自动在此画布安全沙箱预览。
    </div>
  {:else}
    <div class="wb-meta">
      <span>{selected.authorName} · {selected.kind.toUpperCase()}</span>
      <div class="wb-art-actions">
        <button type="button" class="button quiet compact" onclick={() => void copyText(selected.code).then(() => workspace.toast('已复制源码', 'success'))}>
          <Copy size={11} /> 复制
        </button>
        <button type="button" class="button quiet compact" onclick={downloadArtifact}>
          <Download size={11} /> 下载
        </button>
        <button type="button" class="button primary compact" onclick={askToRefine}>
          <Sparkles size={11} /> 继续修改
        </button>
      </div>
    </div>

    {#if mode === 'code'}
      <div class="wb-code-scroll">
        <pre class="wb-art-code"><code>{selected.code}</code></pre>
      </div>
    {:else if selected.kind === 'html' || selected.kind === 'svg'}
      <iframe
        class="wb-art-frame"
        title={selected.title}
        sandbox="allow-scripts"
        referrerpolicy="no-referrer"
        srcdoc={buildSandboxSrcdoc(selected)}
      ></iframe>
    {:else if selected.kind === 'markdown'}
      <div class="wb-art-md">
        <div class="markdown">{@html renderMarkdown(selected.code)}</div>
      </div>
    {:else}
      <div class="wb-art-mermaid">
        <div class="wb-art-mermaid-head">Mermaid 图表源码（可复制至 Mermaid Live 或导出）</div>
        <pre class="wb-art-code"><code>{selected.code}</code></pre>
      </div>
    {/if}
  {/if}
</div>
