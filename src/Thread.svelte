<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { Reply as ReplyIcon } from "@lucide/svelte";
  import Avatar from "./Avatar.svelte";
  import ReplyActions from "./ReplyActions.svelte";
  import { ApiError, message, request, timeAgo } from "./api";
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
  let active = true;
  onDestroy(() => {
    active = false;
  });
  let replies = $state<Reply[]>([]);
  let parent = $state<Reply | null>(null);
  let editing = $state<Reply | null>(null);
  let draft = $state("");
  let draftOwner = $state<{ viewer: string; post: string } | null>(null);
  const ownsDraft = $derived(
    !draftOwner ||
      (draftOwner.viewer === account?.id && draftOwner.post === id),
  );
  function claimDraft() {
    if (account) draftOwner ??= { viewer: account.id, post: id };
  }
  type Byline = "named" | "anonymous";
  type Attempt = {
    post: string;
    viewer: string;
    byline: Byline;
    requestId: string;
    body: string;
    parent?: string;
    startedAt: number;
    startedMonotonic: number;
  };
  function retryExpired(value: Attempt) {
    return (
      Math.max(
        Date.now() - value.startedAt,
        performance.now() - value.startedMonotonic,
      ) >= 86_400_000
    );
  }
  let byline = $state<Byline>("named");
  let anonymousAvailable = $state(false);
  let uncertain = $state(false);
  let attempt = $state<Attempt | null>(null);
  let beforeEdit = $state<{
    body: string;
    parent: Reply | null;
    byline: Byline;
  } | null>(null);
  let next = $state(false);
  let page = $state(1);
  let busy = $state(false);
  let ready = $state(false);
  let loadingReplies = $state(false);
  const confirmations = {
    posted: "Reply posted.",
    edited: "Changes saved.",
    deleted: "Reply deleted.",
  };
  type Change = keyof typeof confirmations | null;
  let readFailure = $state<{ page: number; confirmed: Change } | null>(null);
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
    const controller = new AbortController();
    void request<{ anonymousPublishing?: boolean }>(
      "/status",
      "GET",
      undefined,
      controller.signal,
    )
      .then((status) => {
        anonymousAvailable = status.anonymousPublishing === true;
      })
      .catch(() => {
        anonymousAvailable = false;
      });
    return () => controller.abort();
  });

  // Updating the post's reply count also updates its Svelte props. It is
  // not a new thread or permission scope, nor a reason to replay the read.
  let scope: { post: string; viewer: string | undefined } | undefined;
  $effect(() => {
    const current = id;
    const viewer = account?.id;
    if (scope?.post === current && scope.viewer === viewer) return;
    scope = { post: current, viewer };
    replies = [];
    ready = false;
    page = 1;
    next = false;
    readFailure = null;
    error = "";
    void untrack(() => {
      if (!draftOwner) byline = "named";
      return load(current, 1);
    });
  });

  let loadVersion = 0;
  async function load(
    post: string,
    target: number,
    confirmed: Change = null,
    retry?: HTMLButtonElement,
  ) {
    const version = ++loadVersion;
    const viewer = account?.id;
    const current = () =>
      active &&
      id === post &&
      account?.id === viewer &&
      version === loadVersion;
    loadingReplies = true;
    try {
      const result = await request<{ replies: Reply[]; next: boolean }>(
        `/posts/${post}/replies?page=${target}`,
      );
      if (!current()) return;
      if (!Array.isArray(result.replies) || typeof result.next !== "boolean")
        throw new Error("Invalid reply page.");
      const ownedFocus = document.activeElement === retry;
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
      ready = true;
      readFailure = null;
      await tick();
      if (!current()) return;
      if (retry) {
        if (ownedFocus && document.activeElement === document.body)
          document.getElementById("replies")?.focus();
      } else if (location.hash.startsWith("#reply-"))
        document
          .getElementById(location.hash.slice(1))
          ?.scrollIntoView({ block: "nearest" });
    } catch (cause) {
      if (!current()) return;
      // Never offer old owner controls after access was denied, or show a
      // confirmed edit/deletion as unchanged while its read is unavailable.
      const stale =
        confirmed === "edited" ||
        confirmed === "deleted" ||
        (cause instanceof ApiError && [401, 403, 404].includes(cause.status));
      if (stale) {
        replies = [];
        next = false;
      }
      readFailure = { page: stale ? 1 : target, confirmed };
    } finally {
      if (current()) loadingReplies = false;
    }
  }

  function reloadReplies(event: MouseEvent) {
    if (!readFailure || loadingReplies || busy) return;
    void load(
      id,
      readFailure.page,
      readFailure.confirmed,
      event.currentTarget as HTMLButtonElement,
    );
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
    if (busy || loadingReplies || !ownsDraft) return;
    claimDraft();
    busy = true;
    error = "";
    if (readFailure) readFailure.confirmed = null;
    const previous = editing ? beforeEdit : null;
    const viewer = account.id;
    const post = id;
    let dispatched = false;
    try {
      if (editing) {
        if (!editing.canManage) return;
        await request(`/posts/${post}/replies/${editing.id}`, "PUT", {
          body: draft,
        });
      } else {
        if (
          attempt &&
          (attempt.viewer !== viewer ||
            attempt.post !== post ||
            attempt.byline !== byline)
        ) {
          error =
            "This reply belongs to a different sign-in or discussion. Return there to retry.";
          return;
        }
        if (attempt && retryExpired(attempt)) {
          error =
            "This reply’s retry window has ended. Check the discussion before starting another reply.";
          return;
        }
        if (byline === "anonymous") {
          const status = await request<{ anonymousPublishing?: boolean }>(
            "/status",
          );
          anonymousAvailable = status.anonymousPublishing === true;
          if (!active || account?.id !== viewer || id !== post) return;
          if (!anonymousAvailable) {
            error =
              "Posting as @nobody isn’t available. Your reply and byline are unchanged.";
            return;
          }
        }
        const session = await request<{ account: Account | null }>("/me");
        if (!active || account?.id !== viewer || id !== post) return;
        if (session.account?.id !== viewer) {
          error =
            "Your sign-in changed. Your reply and byline are unchanged. Sign in again before retrying.";
          return;
        }
        // Preflight reads may have been delayed past the receipt window.
        if (attempt && retryExpired(attempt)) {
          error =
            "This reply’s retry window has ended. Check the discussion before starting another reply.";
          return;
        }
        // Named and anonymous creates both use actor-scoped, 24-hour receipts.
        // Keep the original request only in this editor until confirmed.
        attempt ??= {
          post,
          viewer,
          byline,
          requestId: crypto.randomUUID(),
          body: draft,
          ...(parent ? { parent: parent.id } : {}),
          startedAt: Date.now(),
          startedMonotonic: performance.now(),
        };
        const { requestId, body, parent: parentId } = attempt;
        const prefix = attempt.byline === "anonymous" ? "/anonymous" : "";
        dispatched = true;
        const created = await request<{ id?: unknown }>(
          `${prefix}/posts/${attempt.post}/replies`,
          "POST",
          {
            requestId,
            body,
            ...(parentId ? { parent: parentId } : {}),
          },
        );
        if (
          typeof created?.id !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            created.id,
          )
        )
          throw new Error("The publication receipt was not confirmed.");
      }
      if (!active || account?.id !== viewer || id !== post) return;
      attempt = null;
      uncertain = false;
      parent = previous?.parent ?? null;
      editing = null;
      draft = previous?.body ?? "";
      byline = previous?.byline ?? byline;
      beforeEdit = null;
      if (!draft && !parent) draftOwner = null;
      await load(post, 1, dispatched ? "posted" : "edited");
      if (active && id === post && account?.id === viewer) changed();
    } catch (cause) {
      if (!active || account?.id !== viewer || id !== post) return;
      if (
        dispatched &&
        (uncertain ||
          !(cause instanceof ApiError) ||
          cause.status >= 500 ||
          cause.status < 400 ||
          cause.status === 408 ||
          cause.status === 409)
      ) {
        // A later rejection (e.g. a removed parent) cannot disprove a
        // previous commit. Never unlock or replace an uncertain request.
        uncertain = true;
        if (cause instanceof ApiError && [404, 409, 422].includes(cause.status))
          error =
            "We couldn’t confirm your original reply. Check the discussion before posting again. Leaving clears this draft.";
      } else {
        if (dispatched) attempt = null;
        error = message(cause);
      }
    } finally {
      if (dispatched && attempt && (account?.id !== viewer || id !== post))
        uncertain = true;
      busy = false;
    }
  }

  async function remove(item: Reply) {
    if (
      busy ||
      uncertain ||
      loadingReplies ||
      !item.canManage ||
      !confirm("Delete this reply?")
    )
      return;
    busy = true;
    const viewer = account?.id;
    const post = id;
    error = "";
    if (readFailure) readFailure.confirmed = null;
    try {
      await request(`/posts/${post}/replies/${item.id}`, "DELETE");
      if (!active || id !== post || account?.id !== viewer) return;
      await load(post, 1, "deleted");
      if (active && id === post && account?.id === viewer) changed();
    } catch (cause) {
      if (active && id === post && account?.id === viewer)
        error = message(cause);
    } finally {
      busy = false;
    }
  }
</script>

{#if account && !ownsDraft}
  <p role="status">
    Your unfinished reply is kept for the original sign-in and discussion.
    Return there to continue.
  </p>
{:else if account}
  <form class="stack" onsubmit={submit} oninput={claimDraft}>
    {#if parent || editing}<div class="button-row">
        <small>
          {editing ? "Editing your reply" : `Replying to @${parent?.author}`}
        </small>
        <button
          class="text-button"
          type="button"
          disabled={busy || uncertain}
          onclick={() => {
            parent = editing ? (beforeEdit?.parent ?? null) : null;
            if (editing) {
              draft = beforeEdit?.body ?? "";
              byline = beforeEdit?.byline ?? byline;
            }
            editing = null;
            beforeEdit = null;
            editor?.focus();
          }}
        >
          Cancel
        </button>
      </div>{/if}
    {#if !editing && (anonymousAvailable || byline === "anonymous")}
      <fieldset class="reply-byline" disabled={busy || uncertain}>
        <legend>Reply as</legend>
        <label>
          <input
            type="radio"
            name="reply-byline"
            value="named"
            bind:group={byline}
          />
          @{account.username}
        </label>
        <label>
          <input
            type="radio"
            name="reply-byline"
            value="anonymous"
            bind:group={byline}
          /> @nobody
        </label>
      </fieldset>
      {#if byline === "anonymous"}<p class="byline-note">
          Other readers see @nobody. The service still links this reply to your
          account.
        </p>{/if}
    {/if}
    <textarea
      aria-label="Your reply"
      placeholder="Add to the discussion…"
      bind:this={editor}
      bind:value={draft}
      readonly={busy || uncertain}
      rows="3"
      maxlength="2000"
      required></textarea>
    <button
      class="button primary align-right reply-submit"
      aria-disabled={busy || loadingReplies}
    >
      {editing ? "Save reply" : uncertain ? "Retry reply" : "Post reply"}
    </button>
  </form>
{:else}
  <button class="button subtle align-left" onclick={signin}>
    Sign in to reply
  </button>
{/if}
{#if error}
  <p class="error" role="alert">{error}</p>
{:else if uncertain && account && ownsDraft && !busy}
  <p class="error" role="alert">
    We couldn’t confirm whether your reply was posted. Retry keeps the same text
    and {byline === "anonymous" ? "@nobody" : "your username"}. Leaving clears
    this draft.
  </p>
{/if}
{#if readFailure?.page === 1}
  <p class="error" role="alert">
    {readFailure.confirmed
      ? `${confirmations[readFailure.confirmed]} Couldn’t refresh replies.`
      : "Couldn’t load replies."}
  </p>
  <button
    class="button subtle align-left"
    aria-disabled={busy || loadingReplies}
    aria-busy={loadingReplies}
    onclick={reloadReplies}
  >
    Reload replies
  </button>
{:else if loadingReplies && !ready}
  <p class="loading" role="status">Loading replies…</p>
{/if}
{#each ordered as { item, depth } (item.id)}
  <article id={`reply-${item.id}`} class="reply depth-{Math.min(depth, 3)}">
    <header>
      {#if item.authorKind === "anonymous"}<span class="post-author">
          <span class="avatar neutral-author" aria-hidden="true">n</span> @nobody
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
          disabled={busy || uncertain}
          onclick={() => {
            if (!account) signin();
            else {
              if (!ownsDraft) return;
              claimDraft();
              if (editing) {
                draft = beforeEdit?.body ?? "";
                byline = beforeEdit?.byline ?? byline;
              }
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
            disabled={busy || uncertain}
            onclick={() => {
              if (!ownsDraft) return;
              claimDraft();
              if (!editing) beforeEdit = { body: draft, parent, byline };
              editing = item;
              parent = null;
              draft = item.body;
              editor?.focus();
            }}
          >
            Edit
          </button>
          <button
            class="text-button"
            disabled={busy || uncertain || loadingReplies}
            onclick={() => remove(item)}
          >
            Delete
          </button>
        {/if}
      </div>
    {/if}
  </article>
{:else}
  {#if ready && !readFailure && !loadingReplies}<p class="muted">
      No replies yet.
    </p>{/if}
{/each}
{#if readFailure && readFailure.page > 1}
  <p class="error" role="alert">Couldn’t load more replies.</p>
{/if}
{#if next && readFailure?.page !== 1}<button
    class="button subtle align-left"
    disabled={busy || loadingReplies}
    onclick={() => load(id, page + 1)}
  >
    More replies
  </button>{/if}

<style>
  .byline-note {
    margin: 0;
    font-size: 13px;
    color: var(--muted);
  }
  .reply-byline {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 16px;
    padding: 0;
    border: 0;
    margin: 0;
  }
  .reply-byline legend {
    padding: 0;
    font-size: 13px;
    color: var(--muted);
  }
  .reply-byline label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    font-size: 14px;
  }
  .reply-byline input {
    width: 16px;
    height: 16px;
    margin: 0;
    accent-color: var(--primary);
  }
  .neutral-author {
    background: var(--panel);
    color: var(--muted);
  }

  .reply-submit[aria-disabled="true"] {
    cursor: default;
    opacity: 0.63;
  }
</style>
