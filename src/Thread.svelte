<script lang="ts">
  import { tick, untrack } from "svelte";
  import { Reply as ReplyIcon } from "@lucide/svelte";
  import Avatar from "./Avatar.svelte";
  import ReplyActions from "./ReplyActions.svelte";
  import { message, request, timeAgo } from "./api";
  import type { Account, ReplyPageItem as Reply } from "./model";

  let {
    id,
    account,
    signin,
    changed,
  }: {
    id: string;
    account: Account | null;
    signin: () => void;
    changed: () => void;
  } = $props();
  let replies = $state<Reply[]>([]);
  let parent = $state<Reply | null>(null);
  let editing = $state<Reply | null>(null);
  let draft = $state("");
  let beforeEdit = $state<{ body: string; parent: Reply | null } | null>(null);
  let next = $state(false);
  let page = $state(1);
  let busy = $state(false);
  let ready = $state(false);
  let loadingReplies = $state(false);
  let error = $state("");
  let editor = $state<HTMLTextAreaElement>();
  const ordered = $derived.by(() => {
    const byParent = new Map<string | null, Reply[]>();
    const loaded = new Set(replies.map((reply) => reply.id));
    for (const item of replies) {
      const key = item.parent && loaded.has(item.parent) ? item.parent : null;
      const list = byParent.get(key) ?? [];
      list.push(item);
      byParent.set(key, list);
    }
    const sorted: { item: Reply; depth: number }[] = [];
    const stack = [...(byParent.get(null) ?? [])]
      .reverse()
      .map((item) => ({ item, depth: 0 }));
    while (stack.length) {
      const entry = stack.pop()!;
      sorted.push(entry);
      for (const item of [...(byParent.get(entry.item.id) ?? [])].reverse()) {
        stack.push({ item, depth: entry.depth + 1 });
      }
    }
    return sorted;
  });

  $effect(() => {
    const current = id;
    const viewer = account?.id;
    replies = [];
    ready = false;
    void viewer;
    void untrack(() => load(current, 1));
  });

  let loadVersion = 0;
  async function load(post: string, target: number) {
    const version = ++loadVersion;
    const viewer = account?.id;
    loadingReplies = true;
    error = "";
    try {
      const result = await request<{ replies: Reply[]; next: boolean }>(
        `/posts/${post}/replies?page=${target}`,
      );
      if (id !== post || account?.id !== viewer || version !== loadVersion)
        return;
      const existing = new Set(
        target === 1 ? [] : replies.map((reply) => reply.id),
      );
      replies =
        target === 1
          ? result.replies
          : [
              ...replies,
              ...result.replies.filter((reply) => !existing.has(reply.id)),
            ];
      next = result.next;
      page = target;
      await tick();
      if (location.hash.startsWith("#reply-"))
        document
          .getElementById(location.hash.slice(1))
          ?.scrollIntoView({ block: "nearest" });
    } catch (cause) {
      if (version === loadVersion) error = message(cause);
    } finally {
      if (version === loadVersion) {
        ready = true;
        loadingReplies = false;
      }
    }
  }

  async function refreshInteractions(replyId: string) {
    const post = id;
    const viewer = account?.id;
    const version = loadVersion;
    const results = await Promise.all(
      Array.from({ length: page }, (_, index) =>
        request<{ replies: Reply[]; next: boolean }>(
          `/posts/${post}/replies?page=${index + 1}`,
        ),
      ),
    );
    if (post !== id || viewer !== account?.id || version !== loadVersion)
      throw new Error("The discussion changed while refreshing.");
    const updated = results
      .flatMap((result) => result.replies)
      .find((item) => item.id === replyId);
    const row = document.getElementById(`reply-${replyId}`);
    const focused = row?.contains(document.activeElement)
      ? document.activeElement
      : null;
    if (!updated) {
      replies = replies.filter((item) => item.id !== replyId);
    } else {
      replies = replies.map((item) => (item.id === replyId ? updated : item));
    }
    await tick();
    if (
      focused instanceof HTMLElement &&
      !focused.isConnected &&
      document.activeElement === document.body
    )
      if (updated?.interactions)
        row?.querySelector<HTMLElement>(".emoji-action summary")?.focus();
      else document.getElementById("replies")?.focus();
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!account) {
      signin();
      return;
    }
    if (busy || loadingReplies) return;
    busy = true;
    error = "";
    const previous = editing ? beforeEdit : null;
    const viewer = account.id;
    try {
      if (editing)
        await request(`/posts/${id}/replies/${editing.id}`, "PUT", {
          body: draft,
        });
      else
        await request(`/posts/${id}/replies`, "POST", {
          body: draft,
          ...(parent ? { parent: parent.id } : {}),
        });
      if (account?.id !== viewer) return;
      parent = previous?.parent ?? null;
      editing = null;
      draft = previous?.body ?? "";
      beforeEdit = null;
      await load(id, 1);
      changed();
    } catch (cause) {
      error = message(cause);
    } finally {
      busy = false;
    }
  }

  async function remove(item: Reply) {
    if (busy || loadingReplies || !confirm("Delete this reply?")) return;
    busy = true;
    try {
      await request(`/posts/${id}/replies/${item.id}`, "DELETE");
      await load(id, 1);
      changed();
    } catch (cause) {
      error = message(cause);
    } finally {
      busy = false;
    }
  }
</script>

{#if account}
  <form class="stack" onsubmit={submit}>
    {#if parent || editing}<div class="button-row">
        <small>
          {editing ? "Editing your reply" : `Replying to @${parent?.author}`}
        </small>
        <button
          class="text-button"
          type="button"
          disabled={busy}
          onclick={() => {
            parent = editing ? (beforeEdit?.parent ?? null) : null;
            draft = editing ? (beforeEdit?.body ?? "") : "";
            editing = null;
            beforeEdit = null;
            editor?.focus();
          }}
        >
          Cancel
        </button>
      </div>{/if}
    <textarea
      aria-label="Your reply"
      placeholder="Add to the discussion…"
      bind:this={editor}
      bind:value={draft}
      readonly={busy}
      rows="3"
      maxlength="2000"
      required></textarea>
    <button
      class="button primary align-right reply-submit"
      aria-disabled={busy || loadingReplies}
    >
      {editing ? "Save reply" : "Post reply"}
    </button>
  </form>
{:else}
  <button class="button subtle align-left" onclick={signin}>
    Sign in to reply
  </button>
{/if}
{#if error}<p class="error" role="alert">{error}</p>{/if}
{#if loadingReplies && !ready}<p class="loading" role="status">
    Loading replies…
  </p>{/if}
{#each ordered as { item, depth } (item.id)}
  <article id={`reply-${item.id}`} class="reply depth-{Math.min(depth, 3)}">
    <header>
      {#if item.authorKind === "anonymous"}<span class="post-author">
          <Avatar name="nobody" /> @nobody
        </span>
      {:else if item.author}<a class="post-author" href={`/@${item.author}`}>
          <Avatar name={item.author} /> @{item.author}
        </a>
      {:else}<small>Deleted reply</small>{/if}
      {#if item.author}
        <time datetime={new Date(item.createdAt).toISOString()}>
          {timeAgo(item.createdAt)}
        </time>
        {#if item.editedAt}<small>Edited</small>{/if}
      {/if}
    </header>
    {#if item.author}
      <p>{item.body}</p>
      <ReplyActions
        post={id}
        {item}
        {account}
        {signin}
        refresh={refreshInteractions}
      />
      <div class="button-row">
        <button
          class="text-button"
          disabled={busy}
          onclick={() => {
            if (!account) signin();
            else {
              if (editing) draft = beforeEdit?.body ?? "";
              parent = item;
              editing = null;
              beforeEdit = null;
              editor?.focus();
            }
          }}
        >
          <ReplyIcon size={14} /> Reply
        </button>
        {#if item.canManage}
          <button
            class="text-button"
            disabled={busy}
            onclick={() => {
              if (!editing) beforeEdit = { body: draft, parent };
              editing = item;
              parent = null;
              draft = item.body;
              editor?.focus();
            }}
          >
            Edit
          </button>
          <button class="text-button" onclick={() => remove(item)}>
            Delete
          </button>
        {/if}
      </div>
    {/if}
  </article>
{:else}
  {#if ready}<p class="muted">No replies yet.</p>{/if}
{/each}
{#if next}<button
    class="button subtle align-left"
    disabled={busy || loadingReplies}
    onclick={() => load(id, page + 1)}
  >
    More replies
  </button>{/if}

<style>
  .reply-submit[aria-disabled="true"] {
    cursor: default;
    opacity: 0.63;
  }
</style>
