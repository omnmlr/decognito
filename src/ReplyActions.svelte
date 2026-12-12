<script lang="ts">
  import { tick } from "svelte";
  import { ArrowDown, ArrowUp, SmilePlus } from "@lucide/svelte";
  import { message, request } from "./api";
  import { emojis, type Account, type ReplyPageItem } from "./model";

  let {
    post,
    item,
    account,
    signin,
    refresh,
  }: {
    post: string;
    item: ReplyPageItem;
    account: Account | null;
    signin: () => void;
    refresh: (replyId: string) => Promise<void>;
  } = $props();
  let pending = $state(false);
  let error = $state("");
  let status = $state("");
  let menu = $state<HTMLDetailsElement>();
  let stale = $state(false);
  let surface = $state<HTMLDivElement>();

  function closeMenu() {
    if (!menu?.open) return;
    menu.open = false;
    menu.querySelector("summary")?.focus();
  }

  async function mutate(action: "vote" | "reaction", payload: unknown) {
    if (!account) return signin();
    if (pending || stale) return;
    const viewer = account.id;
    pending = true;
    error = "";
    status = "Saving…";
    let saved = false;
    try {
      await request(
        `/posts/${post}/replies/${item.id}/${action}`,
        "PUT",
        payload,
      );
      saved = true;
      if (account?.id !== viewer) return;
      await refresh(item.id);
      if (account?.id !== viewer) return;
      status = action === "vote" ? "Vote saved." : "Reaction saved.";
    } catch (cause) {
      if (account?.id !== viewer) return;
      stale = saved;
      status = "";
      error = saved
        ? "Saved, but the latest counts couldn’t load."
        : message(cause);
    } finally {
      pending = false;
    }
  }

  async function retry() {
    if (pending) return;
    pending = true;
    try {
      await refresh(item.id);
      stale = false;
      error = "";
      status = "Counts updated.";
      const focused = surface?.contains(document.activeElement)
        ? document.activeElement
        : null;
      await tick();
      if (
        focused instanceof HTMLElement &&
        !focused.isConnected &&
        document.activeElement === document.body
      )
        menu?.querySelector("summary")?.focus();
    } catch {
      error = "The latest counts couldn’t load. Try again.";
    } finally {
      pending = false;
    }
  }
</script>

{#if item.interactions}
  <div class="reply-actions" bind:this={surface}>
    <div class="reply-interactions" aria-busy={pending}>
      <div
        class="vote-group"
        class:own={item.canManage}
        role="group"
        aria-label="Reply votes"
      >
        <button
          aria-label="Upvote reply"
          title="Upvote reply"
          aria-pressed={item.interactions.vote === 1}
          disabled={item.canManage}
          aria-disabled={pending || stale}
          onclick={() =>
            mutate("vote", { value: item.interactions?.vote === 1 ? 0 : 1 })}
        >
          <ArrowUp size={16} />
        </button>
        <span aria-label={`Reply score: ${item.interactions.score}`}>
          {#if item.canManage}<span class="score-label">Score</span>{/if}{item
            .interactions.score}
        </span>
        <button
          aria-label="Downvote reply"
          title="Downvote reply"
          aria-pressed={item.interactions.vote === -1}
          disabled={item.canManage}
          aria-disabled={pending || stale}
          onclick={() =>
            mutate("vote", { value: item.interactions?.vote === -1 ? 0 : -1 })}
        >
          <ArrowDown size={16} />
        </button>
      </div>
      {#each item.interactions.reactions as reaction (reaction.emoji)}
        <button
          class="chip"
          class:selected={reaction.active}
          aria-label={`${reaction.emoji}, ${reaction.count} ${reaction.count === 1 ? "reaction" : "reactions"}`}
          aria-pressed={reaction.active}
          aria-disabled={pending || stale}
          onclick={() =>
            mutate("reaction", {
              emoji: reaction.emoji,
              active: !reaction.active,
            })}
        >
          {reaction.emoji}
          {reaction.count}
        </button>
      {/each}
      <details class="emoji-action" data-dismissable bind:this={menu}>
        <summary
          class="action"
          aria-label="Add reply reaction"
          title="Add reply reaction"
        >
          <SmilePlus size={18} />
        </summary>
        <div class="popup emoji-picker">
          {#each emojis as emoji (emoji)}
            <button
              aria-label={`React ${emoji}`}
              aria-disabled={pending || stale}
              onclick={() => {
                closeMenu();
                void mutate("reaction", {
                  emoji,
                  active: !item.interactions?.reactions.find(
                    (entry) => entry.emoji === emoji,
                  )?.active,
                });
              }}
            >
              {emoji}
            </button>
          {/each}
        </div>
      </details>
    </div>
    <span class="sr-only" role="status">{status}</span>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    {#if stale}<button
        class="text-button"
        aria-disabled={pending}
        onclick={retry}
      >
        Refresh counts
      </button>{/if}
  </div>
{/if}

<style>
  .reply-actions {
    min-width: 0;
    max-width: 100%;
    overflow-wrap: anywhere;
  }
  .vote-group {
    border: none;
    gap: 0;
  }
  .vote-group span {
    font-size: 0.8125rem;
    font-variant-numeric: tabular-nums;
  }
  .score-label {
    display: none;
  }
  /* Authors cannot vote on their own replies. Keep the score readable
     without spending two tap targets on unavailable actions. */
  @media (max-width: 412px) {
    .vote-group.own button {
      display: none;
    }
    .vote-group.own .score-label {
      display: inline;
      margin-inline-end: 0.3em;
      color: var(--muted);
      font-weight: 500;
    }
  }
  .emoji-action {
    flex: 1 0 44px;
    container-type: inline-size;
    pointer-events: none;
  }
  .emoji-action summary,
  .emoji-picker {
    pointer-events: auto;
  }
  .emoji-picker {
    left: auto;
    right: 0;
    translate: min(0px, 100% - 100cqi);
  }
  /* Position only open choices in the viewport; keep short windows and
     engines without anchored positioning on the scrollable page. */
  @supports (position-try-fallbacks: flip-block) and
    (position-area: bottom span-right) {
    @media (min-height: 380px) {
      .emoji-action {
        container-type: normal;
        anchor-scope: --reply-reaction;
      }
      .emoji-action summary {
        anchor-name: --reply-reaction;
      }
      .emoji-picker {
        position: fixed;
        inset: auto;
        translate: none;
        position-anchor: --reply-reaction;
        position-area: bottom span-right;
        justify-self: start;
        margin-block: 4px 8px;
        position-try-fallbacks:
          flip-inline,
          flip-block,
          flip-block flip-inline;
      }
      @media (max-width: 799px) {
        .emoji-picker {
          margin-block-end: calc(75px + env(safe-area-inset-bottom));
        }
      }
    }
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .reply-interactions {
    position: relative;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
  }
  .reply-interactions button,
  .reply-interactions summary {
    min-height: 44px;
    min-width: 44px;
  }
  [aria-disabled="true"] {
    opacity: 0.63;
    cursor: default;
  }
</style>
