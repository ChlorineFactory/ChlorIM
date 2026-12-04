<script lang="ts">
  import { renderMarkdown } from '$lib/markdown'
  import { copyText } from '$lib/api'
  let {
    content,
    onMentionClick,
  }: {
    content: string
    onMentionClick?: (username: string, event: MouseEvent) => void
  } = $props()
  const html = $derived(renderMarkdown(content))

  function bindInteractions(node: HTMLDivElement) {
    const click = async (event: MouseEvent) => {
      const target = event.target as HTMLElement
      const spoiler = target.closest<HTMLElement>('.spoiler')
      if (spoiler) {
        spoiler.classList.toggle('revealed')
        return
      }
      const mention = target.closest<HTMLElement>('.mention')
      if (mention && onMentionClick) {
        const username = mention.textContent?.trim().replace(/^@/, '') ?? ''
        if (username) onMentionClick(username, event)
        return
      }
      const copyBtn = target.closest<HTMLButtonElement>('.code-copy')
      const code = copyBtn?.closest('.code-frame')?.querySelector('code')
      if (!copyBtn || !code) return
      try {
        await copyText(code.textContent ?? '')
        copyBtn.textContent = '已复制'
      } catch { copyBtn.textContent = '复制失败' }
      setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = '复制' }, 1500)
    }
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      const spoiler = (event.target as HTMLElement).closest<HTMLElement>('.spoiler')
      if (!spoiler) return
      event.preventDefault()
      spoiler.classList.toggle('revealed')
    }
    node.addEventListener('click', click)
    node.addEventListener('keydown', keydown)
    return {
      destroy: () => {
        node.removeEventListener('click', click)
        node.removeEventListener('keydown', keydown)
      },
    }
  }
</script>

<div class="prose-message" use:bindInteractions>{@html html}</div>
