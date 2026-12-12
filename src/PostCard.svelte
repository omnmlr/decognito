<script lang="ts">
  import {
    ArrowDown,
    ArrowUp,
    Bookmark,
    ChevronDown,
    CircleCheck,
    Ellipsis,
    Flag,
    Link2,
    MessageCircle,
    Pencil,
    SmilePlus,
    Trash2,
    VolumeX,
  } from "@lucide/svelte";
  import Avatar from "./Avatar.svelte";
  import { timeAgo } from "./api";
  import { postPreview } from "./post-preview";
  import {
    emojis,
    type Account,
    type Post,
    type AttributedPost,
  } from "./model";

  let {
    post,
    account,
    permissionViewer = null,
    full = false,
    pending = false,
    keepBookmarkFocus = false,
    mutate,
    edit,
    remove,
    report,
    announce,
  }: {
    post: Post;
    account: Account | null;
    permissionViewer?: string | null;
    full?: boolean;
    pending?: boolean;
    keepBookmarkFocus?: boolean;
    mutate: (id: string, action: string, payload: unknown) => void;
    edit: (post: Post) => void;
    remove: (post: Post) => void;
    report: (post: Post) => void;
    announce: (message: string) => void;
  } = $props();
  let showContext = $state(false);
  let emojiMenu = $state<HTMLDetailsElement>();
  let optionsMenu = $state<HTMLDetailsElement>();
  let optionsOpen = $state(false);
  let above = $state(false);
  let preplaced: HTMLDetailsElement | undefined;

  function placeOptions(
    menu: HTMLDetailsElement,
    popup: Element,
    nav: Element | null,
  ) {
    if (!menu.open) return;
    const { top, bottom } = menu.getBoundingClientRect();
    const edge = nav?.getBoundingClientRect().top || window.innerHeight;
    const box = popup.getBoundingClientRect();
    // Measure the gap as well as the choices on either side of the trigger.
    const needed = box.bottom <= top ? top - box.top : box.bottom - bottom;
    // If neither side fits, keep the ordinary, page-scrollable direction.
    above = edge - bottom < needed && top >= needed;
  }

  function prepareOptions() {
    const menu = optionsMenu;
    if (!menu || menu.open) return;
    // The native open mutation precedes the queued toggle event.
    const opening = new MutationObserver(() => {
      opening.disconnect();
      cancelAnimationFrame(disconnect);
      if (!menu.open || !menu.isConnected) return;
      preplaced = menu;
      placeOptions(
        menu,
        menu.querySelector(".popup")!,
        document.querySelector(".bottom-navigation"),
      );
    });
    opening.observe(menu, { attributeFilter: ["open"] });
    const disconnect = requestAnimationFrame(() => opening.disconnect());
  }

  $effect(() => {
    const menu = optionsMenu;
    if (!optionsOpen || !menu) return;
    const popup = menu.querySelector(".popup")!;
    const nav = document.querySelector(".bottom-navigation");
    let frame = 0;
    const place = () => {
      frame = 0;
      placeOptions(menu, popup, nav);
    };
    if (preplaced !== menu) place();
    preplaced = undefined;
    // Text can reflow while the menu is open without a window resize.
    const refresh = () => {
      frame ||= requestAnimationFrame(place);
    };
    const size = new ResizeObserver(refresh);
    size.observe(menu.closest("article")!);
    window.addEventListener("resize", refresh);
    window.addEventListener("scroll", refresh);
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      window.removeEventListener("resize", refresh);
      window.removeEventListener("scroll", refresh);
    };
  });

  const attribution = $derived(post as Partial<AttributedPost>);
  const anonymous = $derived(attribution.authorKind === "anonymous");
  const own = $derived(
    Boolean(
      account &&
      permissionViewer === account.id &&
      attribution.canManage === true,
    ),
  );
  const votes = $derived(
    post.poll.reduce((total, option) => total + option.votes, 0),
  );
  const closed = $derived(
    post.closesAt !== null && post.closesAt <= Date.now(),
  );

  function closeMenu(menu: HTMLDetailsElement | undefined) {
    if (!menu?.open) return;
    menu.open = false;
    menu.querySelector("summary")?.focus();
  }

  async function share() {
    closeMenu(optionsMenu);
    const url = new URL(`/p/${post.id}`, location.href).href;
    try {
      await navigator.clipboard.writeText(url);
      announce("Discussion link copied.");
    } catch {
      if (navigator.share) {
        try {
          await navigator.share({ title: post.title, url });
        } catch {
          /* User canceled. */
        }
      } else {
        announce("Open the discussion to copy its address.");
      }
    }
  }
</script>

<article class="post-card" class:full aria-busy={pending}>
  {#if full}
    <h1 id="discussion-title" dir="auto" tabindex="-1">{post.title}</h1>
  {:else}
    <h2 dir="auto">
      <a href={`/p/${post.id}`}>{post.title}</a>
    </h2>
  {/if}
  <div class="post-top">
    {#if anonymous}
      <span class="post-author">
        <span class="avatar neutral-author" aria-hidden="true">n</span><span>
          @nobody
        </span>
      </span>
    {:else}
      <a class="post-author" href={`/@${post.author}`}>
        <Avatar name={post.author} /><span>@{post.author}</span>
      </a>
    {/if}
    <span class="post-time">
      <time datetime={new Date(post.createdAt).toISOString()}>
        {timeAgo(post.createdAt)}
      </time>
      {#if post.editedAt}<span class="edited"> Edited </span>{/if}
    </span>
  </div>
  <p class="post-body" dir="auto">
    {full ? post.body : postPreview(post.body)}
  </p>
  {#if post.context}
    <div class="context">
      <button
        class="text-button"
        aria-expanded={showContext}
        onclick={() => (showContext = !showContext)}
      >
        <ChevronDown size={15} class={showContext ? "turned" : ""} /> From the author
      </button>
      {#if showContext}<p dir="auto">{post.context}</p>{/if}
    </div>
  {/if}
  {#if post.poll.length}
    <div class="poll">
      {#each post.poll as option (option.position)}
        <button
          class="poll-option"
          class:chosen={option.active}
          aria-pressed={option.active}
          disabled={closed || pending}
          onclick={() =>
            mutate(post.id, "choices", { position: option.position })}
        >
          <span
            class={`poll-bar poll-${Math.round((votes ? option.votes / votes : 0) * 20)}`}
            aria-hidden="true"
          ></span>
          <span>{option.label}</span><span>
            {votes ? Math.round((option.votes / votes) * 100) : 0}%
          </span>
        </button>
      {/each}
      <small>
        {votes}
        {votes === 1 ? "vote" : "votes"}{#if closed}
          · Closed{:else if post.closesAt}
          · Closes {new Date(post.closesAt).toLocaleDateString()}{/if}
      </small>
    </div>
  {/if}
  <div class="post-utilities">
    <div class="post-meta">
      <div class="post-labels">
        {#each post.channels as channel (channel)}<a
            class="tag"
            href={`/c/${channel}`}
          >
            #{channel}
          </a>{/each}
        <span class="type-label">{post.type}</span>
        {#if post.solved}<span class="solved">
            <CircleCheck size={14} /> Solved
          </span>{/if}
      </div>
      <div class="chip-list reactions" role="group" aria-label="Reactions">
        {#each post.reactions as reaction (reaction.emoji)}
          <button
            class="chip"
            class:selected={reaction.active}
            aria-label={`${reaction.emoji}, ${reaction.count} ${reaction.count === 1 ? "reaction" : "reactions"}`}
            aria-pressed={reaction.active}
            disabled={pending}
            onclick={() =>
              mutate(post.id, "reaction", {
                emoji: reaction.emoji,
                active: !reaction.active,
              })}
          >
            <span>
              <span class="reaction-symbol">{reaction.emoji}</span>
              {reaction.count}
            </span>
          </button>
        {/each}
        <details class="emoji-action" data-dismissable bind:this={emojiMenu}>
          <summary
            class="action"
            aria-label="Add reaction"
            title="Add reaction"
          >
            <SmilePlus size={18} />
          </summary>
          <div class="popup emoji-picker">
            {#each emojis as emoji (emoji)}
              <button
                aria-label={`React ${emoji}`}
                disabled={pending}
                onclick={() => {
                  closeMenu(emojiMenu);
                  mutate(post.id, "reaction", {
                    emoji,
                    active: !post.reactions.find(
                      (reaction) => reaction.emoji === emoji,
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
    </div>
    <footer class="post-actions">
      <div class="vote-group" role="group" aria-label="Post votes">
        <button
          title="Upvote"
          aria-label="Upvote"
          aria-pressed={post.vote === 1}
          disabled={own || pending}
          onclick={() =>
            mutate(post.id, "vote", { value: post.vote === 1 ? 0 : 1 })}
        >
          <ArrowUp size={16} />
        </button>
        <span>{post.score}</span>
        <button
          title="Downvote"
          aria-label="Downvote"
          aria-pressed={post.vote === -1}
          disabled={own || pending}
          onclick={() =>
            mutate(post.id, "vote", { value: post.vote === -1 ? 0 : -1 })}
        >
          <ArrowDown size={16} />
        </button>
      </div>
      <a
        class="action post-reply-count"
        href={`/p/${post.id}#replies`}
        aria-label={`${post.replies} ${post.replies === 1 ? "reply" : "replies"}`}
      >
        <MessageCircle size={17} />
        <span class="reply-count-exact" aria-hidden="true">{post.replies}</span>
        <span class="reply-count-compact" aria-hidden="true">
          {post.replies > 99 ? "99+" : post.replies}
        </span>
      </a>
      <button
        class="action"
        title={post.saved ? "Remove bookmark" : "Save discussion"}
        aria-label={post.saved ? "Remove bookmark" : "Save discussion"}
        aria-pressed={post.saved}
        disabled={pending && !keepBookmarkFocus}
        aria-disabled={keepBookmarkFocus ? pending : undefined}
        onclick={() => {
          if (!pending) mutate(post.id, "preferences", { saved: !post.saved });
        }}
      >
        <Bookmark size={17} />
      </button>
      <button
        class="action"
        title="Copy link"
        aria-label="Copy link"
        onclick={share}
      >
        <Link2 size={17} />
      </button>
      <details
        class="post-more"
        data-dismissable
        bind:this={optionsMenu}
        bind:open={optionsOpen}
      >
        <summary
          class="icon-button"
          aria-label="Discussion options"
          title="Discussion options"
          onclick={prepareOptions}
        >
          <Ellipsis size={19} />
        </summary>
        <div class="popup" class:above>
          <button
            disabled={pending}
            onclick={() => {
              closeMenu(optionsMenu);
              mutate(post.id, "preferences", { muted: !post.muted });
            }}
          >
            <VolumeX size={16} />
            {post.muted ? "Unmute discussion" : "Mute discussion"}
          </button>
          {#if own}
            <button
              onclick={() => {
                closeMenu(optionsMenu);
                edit(post);
              }}
            >
              <Pencil size={16} /> Edit post
            </button>
            <button
              onclick={() => {
                closeMenu(optionsMenu);
                remove(post);
              }}
            >
              <Trash2 size={16} /> Delete post
            </button>
          {:else}
            <button
              onclick={() => {
                closeMenu(optionsMenu);
                report(post);
              }}
            >
              <Flag size={16} /> Report post
            </button>
          {/if}
        </div>
      </details>
    </footer>
  </div>
</article>

<style>
  .emoji-action {
    /* Let the trigger's container measure the space left on its own line. */
    flex: 1 0 44px;
    container-type: inline-size;
    /* Empty space after the button must still dismiss an open disclosure. */
    pointer-events: none;
  }
  .emoji-action summary,
  .emoji-picker {
    pointer-events: auto;
  }
  .emoji-picker {
    /* Start below the trigger, shifting left only when the panel would spill. */
    left: auto;
    right: 0;
    translate: min(0px, 100% - 100cqi);
  }
  .post-actions {
    /* With no wrap, stop the row at the last action as before. */
    width: fit-content;
  }
  .post-more {
    /* If the trigger wraps, its new line has room to open to the right. */
    flex-grow: 1;
    min-width: 44px;
    container-type: inline-size;
    pointer-events: none;
  }
  .post-more summary,
  .post-more .popup {
    pointer-events: auto;
  }
  @container (width > 44px) {
    .post-more .popup {
      left: 0;
      right: auto;
      translate: min(0px, 100cqi - 100%);
    }
  }
  .post-more .popup.above {
    top: auto;
    bottom: calc(100% + 4px);
  }
  .reaction-symbol {
    /* Forced colors can replace a color emoji with a narrower text glyph. */
    display: inline-block;
    inline-size: 1.25em;
    text-align: center;
  }
  @media (forced-colors: active) {
    .reactions .chip[aria-pressed="true"] {
      /* Trade padding for the extra border so selection never moves a target. */
      border: 3px double currentColor;
      padding: 2px 6px;
    }
  }
  .post-reply-count > span {
    font-variant-numeric: tabular-nums;
    text-align: center;
  }
  .reply-count-compact {
    display: none;
  }
  @media (max-width: 799px) {
    .reply-count-exact {
      display: none;
    }
    .reply-count-compact {
      display: inline-block;
      inline-size: 3ch;
    }
    .post-actions .post-reply-count {
      /* Count-independent width prevents a new digit moving the form below it. */
      flex: 0 0 48px;
      inline-size: 48px;
      gap: 2px;
      padding-inline: 2px;
      min-inline-size: 48px;
    }
  }
  .neutral-author {
    background: var(--panel);
    color: var(--muted);
    font-weight: 500;
  }
</style>
