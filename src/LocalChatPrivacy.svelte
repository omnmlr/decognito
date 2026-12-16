<script lang="ts">
  import { onMount } from "svelte";
  import type * as History from "./private-chat-history";

  let stored = $state(false);
  let busy = $state(false);
  let result = $state("");
  let history: typeof History | undefined;
  let active = true;

  async function check() {
    try {
      history ??= await import("./private-chat-history");
      const found = await history.hasPrivateHistory();
      if (active) stored = found;
    } catch {
      // Browser storage can be unavailable; this never opens the network.
    }
  }

  onMount(() => {
    void check();
    function scan() {
      void check();
    }
    window.addEventListener("decognito-local-chat-history-saved", scan);
    window.addEventListener("focus", scan);
    return () => {
      active = false;
      window.removeEventListener("decognito-local-chat-history-saved", scan);
      window.removeEventListener("focus", scan);
    };
  });

  async function clear() {
    if (
      !history ||
      busy ||
      !confirm(
        "Erase chat history for every Decognito account using this browser profile? This cannot erase copies on another device or copies kept by someone else.",
      )
    )
      return;
    busy = true;
    result = "";
    try {
      await history.clearPrivateHistory();
      if (!active) return;
      stored = false;
      result = "Chat history cleared from this browser.";
    } catch {
      if (active)
        result =
          "Couldn’t clear chat history. Close other Decognito tabs and try again, or clear this site’s data in browser settings.";
    } finally {
      if (active) busy = false;
    }
  }
</script>

{#if stored || result}
  <div class="local-chat-privacy">
    {#if stored}
      <button class="text-button" disabled={busy} onclick={clear}>
        Clear chat history on this browser
      </button>
    {/if}
    {#if result}<p role="status">{result}</p>{/if}
  </div>
{/if}

<style>
  .local-chat-privacy {
    margin-block: 10px;
    color: var(--muted);
    font-size: 13px;
  }
  .local-chat-privacy :global(.text-button) {
    min-height: 44px;
  }
  p {
    margin: 4px 0 0;
  }
</style>
