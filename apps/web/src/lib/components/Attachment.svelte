<script lang="ts">
  import { Download, FileText, Languages, Pause, Play } from 'lucide-svelte'
  import type { Attachment } from '@chiorim/shared'
  import { errorText, transcribeAudio } from '$lib/api'
  import { audioMime, formatDuration, formatSize, imageMime, videoMime } from '$lib/format'

  let { file, preview }: { file: Attachment; preview: (file: Attachment) => void } = $props()

  let audioEl = $state<HTMLAudioElement | undefined>(undefined)
  let playing = $state(false)
  let progress = $state(0)
  let durationSec = $state(0)
  let transcribing = $state(false)
  let transcript = $state('')
  let transcriptError = $state('')

  function togglePlay() {
    if (!audioEl) return
    if (audioEl.paused) {
      void audioEl.play()
    } else {
      audioEl.pause()
    }
  }

  async function doTranscribe() {
    if (transcribing || transcript) return
    transcribing = true
    transcriptError = ''
    try {
      const resp = await fetch(file.url, { credentials: 'same-origin' })
      if (!resp.ok) throw new Error('无法读取音频文件')
      const blob = await resp.blob()
      transcript = await transcribeAudio(blob, file.name)
    } catch (e) {
      transcriptError = errorText(e)
    } finally {
      transcribing = false
    }
  }

  const bars = [35, 62, 48, 84, 54, 92, 68, 42, 78, 56, 88, 64, 46, 72, 52, 38]
</script>

{#if imageMime(file.mime)}
  <button class="image-attachment" type="button" title={file.name} onclick={() => preview(file)}>
    <img src={file.url} alt={file.name} loading="lazy" />
  </button>
{:else if audioMime(file.mime)}
  <div class="voice-bubble">
    <audio
      bind:this={audioEl}
      src={file.url}
      preload="metadata"
      onplay={() => playing = true}
      onpause={() => playing = false}
      onended={() => { playing = false; progress = 0 }}
      onloadedmetadata={() => { if (audioEl && Number.isFinite(audioEl.duration)) durationSec = audioEl.duration }}
      ontimeupdate={() => { if (audioEl && audioEl.duration) progress = audioEl.currentTime / audioEl.duration }}
    ></audio>
    <div class="voice-bubble-main">
      <button type="button" class="voice-play-btn" onclick={togglePlay} aria-label={playing ? '暂停语音' : '播放语音'}>
        {#if playing}<Pause size={14} />{:else}<Play size={14} />{/if}
      </button>
      <div class="voice-waves" role="presentation" onclick={e => {
        if (!audioEl || !audioEl.duration) return
        const rect = e.currentTarget.getBoundingClientRect()
        const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
        audioEl.currentTime = ratio * audioEl.duration
      }}>
        {#each bars as h, i}
          <span class="voice-wave-bar" class:played={i / bars.length <= progress} style={`height:${h}%`}></span>
        {/each}
      </div>
      <span class="voice-dur">
        {durationSec ? formatDuration(durationSec * 1000) : formatDuration(file.duration_ms)}
      </span>
      <button type="button" class="voice-transcribe-btn" title="转文字" disabled={transcribing} onclick={doTranscribe}>
        <Languages size={13} /> {transcribing ? '…' : '转文字'}
      </button>
    </div>
    {#if transcript}<p class="voice-transcript">{transcript}</p>{/if}
    {#if transcriptError}<p class="error-inline">{transcriptError}</p>{/if}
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
