<script lang="ts">
  import { Download, FileText } from 'lucide-svelte'
  import type { Attachment } from '@chiorim/shared'
  import { audioMime, formatSize, imageMime, videoMime } from '$lib/format'

  let { file, preview }: { file: Attachment; preview: (file: Attachment) => void } = $props()
</script>

{#if imageMime(file.mime)}
  <button class="image-attachment" type="button" title={file.name} aria-label={file.name} onclick={() => preview(file)}>
    <img src={file.url} alt={file.name} loading="lazy" />
  </button>
{:else if audioMime(file.mime)}
  <div class="audio-attachment">
    <audio src={file.url} controls preload="metadata"></audio>
    <div class="video-caption">
      <span>{file.name} ({formatSize(file.size)})</span>
      <a href={file.url} download={file.name} title="下载音频"><Download size={13} /></a>
    </div>
  </div>
{:else if videoMime(file.mime)}
  <div class="video-attachment">
    <!-- svelte-ignore a11y_media_has_caption -->
    <video src={file.url} controls playsinline preload="metadata"></video>
    <div class="video-caption">
      <span>{file.name} ({formatSize(file.size)})</span>
      <a href={file.url} download={file.name} title="下载视频"><Download size={13} /></a>
    </div>
  </div>
{:else}
  <a href={file.url} download={file.name} class="file-attachment">
    <FileText size={20} />
    <span><strong>{file.name}</strong><small>{formatSize(file.size)}</small></span>
    <Download size={16} />
  </a>
{/if}
