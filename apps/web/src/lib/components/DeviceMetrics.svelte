<script lang="ts">
  import { Activity, Cpu, HardDrive } from 'lucide-svelte'
  import type { BridgeMetrics } from '@chiorim/shared'
  import { formatStamp } from '$lib/format'

  let { metrics }: { metrics: BridgeMetrics } = $props()
</script>

<div class="ops-metrics-row" aria-label="设备资源">
  <span title="最近 1 分钟的系统平均负载，不是 CPU 使用率"><Cpu size={13} /> 负载 {metrics.cpu_load}</span>
  <span><Activity size={13} /> 内存 {metrics.mem_used_pct}%</span>
  {#if metrics.disk_free_mb !== undefined}
    <span><HardDrive size={13} /> 磁盘可用 {metrics.disk_free_mb < 1024 ? metrics.disk_free_mb + ' MB' : (metrics.disk_free_mb / 1024).toFixed(1) + ' GB'}</span>
  {/if}
  <span>上报时任务数 {metrics.active_tasks}</span>
  <span>上报于 {formatStamp(metrics.reported_at)}</span>
</div>
