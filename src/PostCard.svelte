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
  import { emojis, type Account, type Post } from "./model";

  let {
    post,
    account,
    full = false,
    mutate,
    edit,
    remove,
    report,
    announce,
  }: {
    post: Post;
    account: Account | null;
    full?: boolean;
    mutate: (id: string, action: string, payload: unknown) => void;
    edit: (post: Post) => void;
    remove: (post: Post) => void;
    report: (post: Post) => void;
    announce: (message: string) => void;
  } = $props();
  let showContext = $state(false);
  let showEmoji = $state(false);
  let showOptions = $state(false);
  const own = $derived(account?.username === post.author);
  const votes = $derived(
    post.poll.reduce((total, option) => total + option.votes, 0),
  );
  const closed = $derived(
    post.closesAt !== null && post.closesAt <= Date.now(),
  );

  async function share() {
    showOptions = false;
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

<article class="post-card" class:full>
  <div class="post-top">
    <a class="post-author" href={`/@${post.author}`}>
      <Avatar name={post.author} /><span>@{post.author}</span>
    </a>
    <span class="post-dot">·</span><time
      datetime={new Date(post.createdAt).toISOString()}
    >
      {timeAgo(post.createdAt)}
    </time>
    {#if post.editedAt}<span class="post-dot">·</span><span class="edited">
        Edited
      </span>{/if}
    <div class="post-more">
      <button
        class="icon-button"
        aria-expanded={showOptions}
        aria-label="Discussion options"
        onclick={() => (showOptions = !showOptions)}
      >
        <Ellipsis size={19} />
      </button>
      {#if showOptions}
        <div class="popup">
          <button onclick={share}><Link2 size={16} /> Copy link</button>
          <button
            onclick={() => {
              showOptions = false;
              mutate(post.id, "preferences", { muted: !post.muted });
            }}
          >
            <VolumeX size={16} />
            {post.muted ? "Unmute discussion" : "Mute discussion"}
          </button>
          {#if own}
            <button
              onclick={() => {
                showOptions = false;
                edit(post);
              }}
            >
              <Pencil size={16} /> Edit post
            </button>
            <button
              onclick={() => {
                showOptions = false;
                remove(post);
              }}
            >
              <Trash2 size={16} /> Delete post
            </button>
          {:else}
            <button
              onclick={() => {
                showOptions = false;
                report(post);
              }}
            >
              <Flag size={16} /> Report post
            </button>
          {/if}
        </div>
      {/if}
    </div>
  </div>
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
  {#if full}<h1>{post.title}</h1>{:else}<h2>
      <a href={`/p/${post.id}`}>{post.title}</a>
    </h2>{/if}
  <p class="post-body">
    {full || post.body.length <= 400
      ? post.body
      : post.body.slice(0, 397) + "…"}
  </p>
  {#if post.context}
    <div class="context">
      <button
        class="text-button"
        aria-expanded={showContext}
        onclick={() => (showContext = !showContext)}
      >
        <ChevronDown size={15} class={showContext ? "turned" : ""} /> Author context
      </button>
      {#if showContext}<p>{post.context}</p>{/if}
    </div>
  {/if}
  {#if post.poll.length}
    <div class="poll">
      {#each post.poll as option (option.position)}
        <button
          class="poll-option"
          class:chosen={option.active}
          aria-pressed={option.active}
          disabled={closed}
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
  {#if post.reactions.length}
    <div class="chip-list reactions">
      {#each post.reactions as reaction (reaction.emoji)}
        <button
          class="chip"
          class:selected={reaction.active}
          aria-pressed={reaction.active}
          onclick={() =>
            mutate(post.id, "reaction", {
              emoji: reaction.emoji,
              active: !reaction.active,
            })}
        >
          {reaction.emoji}
          {reaction.count}
        </button>
      {/each}
    </div>
  {/if}
  <footer class="post-actions">
    <div class="vote-group" aria-label="Post votes">
      <button
        title="Upvote"
        aria-label="Upvote"
        aria-pressed={post.vote === 1}
        disabled={own}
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
        disabled={own}
        onclick={() =>
          mutate(post.id, "vote", { value: post.vote === -1 ? 0 : -1 })}
      >
        <ArrowDown size={16} />
      </button>
    </div>
    <a
      class="action"
      href={`/p/${post.id}#replies`}
      aria-label={`${post.replies} replies`}
    >
      <MessageCircle size={16} /><span>
        {post.replies}
        {post.replies === 1 ? "reply" : "replies"}
      </span>
    </a>
    <div class="emoji-action">
      <button
        class="action"
        aria-label="Add reaction"
        aria-expanded={showEmoji}
        onclick={() => (showEmoji = !showEmoji)}
      >
        <SmilePlus size={17} />
      </button>
      {#if showEmoji}<div class="popup emoji-picker">
          {#each emojis as emoji}<button
              aria-label={`React ${emoji}`}
              onclick={() => {
                showEmoji = false;
                mutate(post.id, "reaction", {
                  emoji,
                  active: !post.reactions.find(
                    (reaction) => reaction.emoji === emoji,
                  )?.active,
                });
              }}
            >
              {emoji}
            </button>{/each}
        </div>{/if}
    </div>
    <div class="action-spacer"></div>
    <button
      class="action"
      title="Copy link"
      aria-label="Copy link"
      onclick={share}
    >
      <Link2 size={17} />
    </button>
    <button
      class="action"
      title={post.saved ? "Remove bookmark" : "Save discussion"}
      aria-label={post.saved ? "Remove bookmark" : "Save discussion"}
      aria-pressed={post.saved}
      onclick={() => mutate(post.id, "preferences", { saved: !post.saved })}
    >
      <Bookmark size={17} />
    </button>
  </footer>
</article>
