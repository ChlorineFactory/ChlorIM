<script lang="ts">
  import { Mic, Send, Square, X } from 'lucide-svelte'
  import type { Attachment } from '@chiorim/shared'
  import { errorText, uploadBlob } from '$lib/api'
  import { formatDuration } from '$lib/format'

  let {
    disabled = false,
    onSendVoice,
  }: {
    disabled?: boolean
    onSendVoice: (attachment: Attachment) => Promise<void>
  } = $props()

  let recording = $state(false)
  let uploading = $state(false)
  let elapsedMs = $state(0)
  let error = $state('')
  let recorder: MediaRecorder | null = null
  let stream: MediaStream | null = null
  let chunks: Blob[] = []
  let startAt = 0
  let tickTimer: ReturnType<typeof setInterval> | null = null

  function cleanup() {
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null }
    stream?.getTracks().forEach(t => t.stop())
    stream = null
    recorder = null
    recording = false
  }

  async function startRecording() {
    if (disabled || recording || uploading) return
    error = ''
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : 'audio/mp4'
      chunks = []
      recorder = new MediaRecorder(stream, { mimeType: mime })
      recorder.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data) }
      startAt = Date.now()
      elapsedMs = 0
      recording = true
      recorder.start(200)
      tickTimer = setInterval(() => {
        elapsedMs = Date.now() - startAt
        if (elapsedMs >= 180_000) void stopAndSend()
      }, 200)
    } catch (e) {
      cleanup()
      error = e instanceof Error ? e.message : '无法开启麦克风'
    }
  }

  function cancelRecording() {
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null
      recorder.stop()
    }
    cleanup()
  }

  async function stopAndSend() {
    if (!recorder || !recording) return
    const duration = Math.max(500, Date.now() - startAt)
    const activeRecorder = recorder
    const blob = await new Promise<Blob>(resolve => {
      activeRecorder.onstop = () => {
        resolve(new Blob(chunks, { type: activeRecorder.mimeType || 'audio/webm' }))
      }
      activeRecorder.stop()
    })
    cleanup()
    if (!blob.size) return
    uploading = true
    try {
      const ext = blob.type.includes('mp4') ? 'm4a' : 'webm'
      const att = await uploadBlob(blob, `voice-${Date.now()}.${ext}`, duration)
      await onSendVoice(att)
    } catch (e) {
      error = errorText(e)
    } finally {
      uploading = false
    }
  }
</script>

{#if recording}
  <div class="voice-rec-bar" role="status">
    <span class="voice-dot"></span>
    <span class="voice-time">录制语音条 {formatDuration(elapsedMs)}</span>
    <button type="button" class="icon-btn" title="取消录音" onclick={cancelRecording}><X size={14} /></button>
    <button type="button" class="btn-primary btn-xs" title="发送语音条" onclick={stopAndSend}>
      <Send size={12} /> 发送
    </button>
  </div>
{:else}
  <button
    type="button"
    class="icon-btn"
    title={uploading ? '正在上传语音条…' : '录制并发送语音消息'}
    disabled={disabled || uploading}
    onclick={startRecording}
  >
    {#if uploading}<Square size={15} />{:else}<Mic size={16} />{/if}
  </button>
{/if}
{#if error}<span class="voice-err" title={error}>!</span>{/if}
