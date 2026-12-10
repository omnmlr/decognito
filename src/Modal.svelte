<script lang="ts">
  import { X } from "@lucide/svelte";
  import type { Snippet } from "svelte";

  let {
    title,
    close,
    children,
  }: { title: string; close: () => void; children: Snippet } = $props();
  let dialog: HTMLDialogElement;
  $effect(() => {
    if (!dialog.open) dialog.showModal();
  });
</script>

<dialog
  bind:this={dialog}
  oncancel={(event) => {
    event.preventDefault();
    close();
  }}
  aria-labelledby="dialog-heading"
>
  <header class="dialog-header">
    <h2 id="dialog-heading">{title}</h2>
    <button
      class="icon-button"
      type="button"
      aria-label="Close dialog"
      onclick={close}
    >
      <X size={20} />
    </button>
  </header>
  {@render children()}
</dialog>
