<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import { CircleHelp } from "@lucide/svelte";

  let {
    loading,
    error,
    retry,
    focusTarget,
  }: {
    loading: boolean;
    error: string;
    retry: () => void;
    focusTarget: HTMLElement | undefined;
  } = $props();
  let retrying = $state(false);
  let retryButton = $state<HTMLButtonElement>();
  let sawLoading = false;
  let mounted = true;

  function tryAgain() {
    if (loading || retrying) return;
    sawLoading = false;
    retrying = true;
    retry();
  }

  $effect(() => {
    if (!retrying) return;
    if (loading) {
      sawLoading = true;
      return;
    }
    if (!sawLoading) return;
    const ownsFocus = document.activeElement === retryButton;
    retrying = false;
    sawLoading = false;
    if (!error && ownsFocus) {
      // Successful recovery removes the button. Return focus only if the reader
      // has not moved it elsewhere, and never after a new search or navigation.
      void tick().then(() => {
        if (mounted && document.activeElement === document.body)
          focusTarget?.focus({ preventScroll: true });
      });
    }
  });

  onDestroy(() => {
    mounted = false;
  });
</script>

{#if error || retrying}
  <div class="empty panel" aria-busy={loading || retrying}>
    <CircleHelp size={24} />
    {#if error}<p role="alert">{error}</p>{/if}
    {#if loading || retrying}<p role="status">Loading results…</p>{/if}
    <button
      class="button subtle"
      type="button"
      bind:this={retryButton}
      aria-disabled={loading || retrying}
      onclick={tryAgain}
    >
      Try again
    </button>
  </div>
{:else if loading}
  <p class="loading" role="status">Loading results…</p>
{/if}
