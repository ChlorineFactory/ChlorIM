<script lang="ts">
  const rows = [0, 1, 2, 3, 4, 5]
</script>

<div class="feed-skeleton" role="status">
  <span class="sr-only">正在加载消息…</span>
  <div class="skeleton-rows" aria-hidden="true">
    {#each rows as row (row)}
      <div class="skeleton-row">
        <span class="skeleton-avatar"></span>
        <div class="skeleton-lines"><span></span><span></span></div>
      </div>
    {/each}
  </div>
</div>

<style>
  .skeleton-rows { display: grid; gap: 16px; padding: 16px min(4vw, 24px); }
  .skeleton-row { display: grid; grid-template-columns: 32px minmax(0, 1fr); gap: 10px; }
  .skeleton-avatar, .skeleton-lines span { background: var(--stroke-strong); }
  .skeleton-avatar { width: 32px; height: 32px; border-radius: 50%; }
  .skeleton-lines { display: grid; align-content: center; gap: 6px; }
  .skeleton-lines span { display: block; height: 7px; border-radius: 4px; width: 40%; }
  .skeleton-lines span:nth-child(2) { width: 70%; }
  .skeleton-row:nth-child(even) .skeleton-lines span:first-child { width: 55%; }
  .skeleton-row:nth-child(even) .skeleton-lines span:nth-child(2) { width: 80%; }
  @media (prefers-reduced-motion: no-preference) {
    .skeleton-rows { animation: skeleton-pulse 1.5s ease-in-out infinite; }
  }
  @keyframes skeleton-pulse { 50% { opacity: .55; } }
</style>
