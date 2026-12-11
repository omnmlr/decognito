<script lang="ts" generics="Module">
  import { onMount, tick, type Snippet } from "svelte";

  let {
    load,
    label,
    dialog = false,
    children,
  }: {
    load: () => Promise<Module>;
    label: string;
    dialog?: boolean;
    children: Snippet<[Module]>;
  } = $props();
  let loaded = $state.raw<{ module: Module } | null>(null);
  let pending = $state(true);
  let failures = $state(0);
  let container: HTMLDivElement;
  let mounted = false;
  let started = false;

  onMount(() => {
    mounted = true;
    void attempt();
    return () => {
      mounted = false;
    };
  });

  async function attempt() {
    if (started && pending) return;
    const previousFocus = started ? document.activeElement : null;
    const ownedFocus = Boolean(
      previousFocus && container.contains(previousFocus),
    );
    started = true;
    pending = true;
    try {
      // Invoke the loader again, not the rejected promise. Network failures may
      // be retriable; evaluated module failures can remain cached by the browser.
      const module = await load();
      if (!mounted) return;
      loaded = { module };
    } catch {
      if (mounted) failures++;
    } finally {
      if (mounted) pending = false;
    }
    if (!mounted || !loaded || !previousFocus) return;
    await tick();
    // Only replace focus that belonged to the retry control. Late loads must
    // not pull the reader back from another action or a dismissed dialog.
    if (
      mounted &&
      ownedFocus &&
      (document.activeElement === previousFocus ||
        document.activeElement === document.body)
    )
      container
        .querySelector<HTMLElement>(
          "input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href]",
        )
        ?.focus({ preventScroll: true });
  }

  function reload() {
    if (
      confirm(
        "Reload this page? Any unsaved changes on this page will be lost.",
      )
    )
      location.reload();
  }
</script>

<div bind:this={container}>
  {#if loaded}
    {@render children(loaded.module)}
  {:else}
    <div class="stack" class:dialog-body={dialog} class:panel={!dialog}>
      <p
        class:error={!pending}
        class:loading={pending}
        role={pending ? "status" : "alert"}
      >
        {#if pending}
          {failures ? `Trying ${label} again…` : `Loading ${label}…`}
        {:else if failures > 1}
          Still couldn’t open {label}. The browser may need a page reload.
        {:else}
          Couldn’t open {label}. Try again.
        {/if}
      </p>
      {#if failures}
        {#if failures > 1}
          <p class="muted">
            Reloading discards unsaved changes on this page. You can stay here
            instead.
          </p>
        {/if}
        <div class="button-row">
          <button
            class="button subtle"
            type="button"
            aria-disabled={pending}
            onclick={attempt}
          >
            Try again
          </button>
          {#if failures > 1}
            <button
              class="button subtle"
              type="button"
              disabled={pending}
              onclick={reload}
            >
              Reload page
            </button>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</div>
