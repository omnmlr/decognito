<script lang="ts">
  import { flushSync, onDestroy, tick, untrack } from "svelte";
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
    posted = null;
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
  let readFailure = $state<{
    page: number;
    through: number;
    confirmed: Change;
  } | null>(null);
  const retryAtEditor = $derived(
    readFailure && (readFailure.page === 1 || readFailure.confirmed !== null),
  );
  let posted = $state<{ id: string; paged: boolean } | null>(null);
  const postedId = $derived(posted?.id);
  const canView = $derived(
    postedId && replies.some((item) => item.id === postedId && item.author),
  );
  let error = $state("");
  let editor = $state<HTMLTextAreaElement>();

  function focusEditor() {
    // Expose the new description before focus, still within the tap or key
    // that selected it. Focusing an already active field won't scroll it.
    flushSync();
    const field = editor;
    if (!active || !ownsDraft || !field?.isConnected) return;
    field.focus({ preventScroll: true });
    if (document.activeElement !== field) return;
    const form = field.form;
    const start = form?.getBoundingClientRect().top;
    const box = field.getBoundingClientRect();
    // On a short screen, nearest can align the bottom of the form and
    // clip the addressee above it. Leave an already visible editor alone.
    if (
      form &&
      start !== undefined &&
      start < 0 &&
      box.bottom - start <= innerHeight
    )
      form.scrollIntoView({ block: "start", behavior: "instant" });
    else if (box.top < 0 || box.bottom > innerHeight)
      field.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  const ordered = $derived.by(() => {
    const byParent = new Map<string | null, Reply[]>();
    const loaded = new Set(replies.map((reply) => reply.id));
    for (const item of replies) {
      const key = item.parent && loaded.has(item.parent) ? item.parent : null;
      const list = byParent.get(key) ?? [];
      list.push(item);
      byParent.set(key, list);
    }
    type Entry = { item: Reply; depth: number; origin?: string | null };
    const sorted: Entry[] = [];
    const stack: Entry[] = [...(byParent.get(null) ?? [])]
      .reverse()
      .map((item) => ({ item, depth: 0 }));
    while (stack.length) {
      const entry = stack.pop()!;
      sorted.push(entry);
      const parent = entry.item;
      const children = byParent.get(parent.id) ?? [];
      const publicParent =
        parent.authorKind === "anonymous"
          ? "nobody"
          : parent.authorKind === "named"
            ? parent.author
            : null;
      for (const item of [...children].reverse()) {
        // The indent caps at three levels. Also name the public parent
        // when an earlier branch separates it from this reply.
        const separated = item !== children[0] || entry.depth >= 2;
        stack.push({
          item,
          depth: entry.depth + 1,
          origin: separated ? publicParent : null,
        });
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
    posted = null;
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
    // Only refresh an already opened prefix. Never walk to the last page
    // to find a receipt, even on a discussion with thousands of replies.
    through = confirmed === "posted" && target === 1
      ? Math.min(page, 3)
      : target,
  ) {
    const version = ++loadVersion;
    const viewer = account?.id;
    const current = () =>
      active &&
      id === post &&
      account?.id === viewer &&
      version === loadVersion;
    loadingReplies = true;
    const received: Reply[] = [];
    function applyPages() {
      // Offset pages can overlap. Merge with any interaction changes that
      // arrived while a reader-requested next page was in flight.
      const rows = new Map<string, Reply>();
      if (target > 1) for (const item of replies) rows.set(item.id, item);
      for (const item of received) rows.set(item.id, item);
      replies = [...rows.values()];
    }
    let requested = target;
    try {
      while (true) {
        const result = await request<{ replies: Reply[]; next: boolean }>(
          `/posts/${post}/replies?page=${requested}`,
        );
        if (!current()) return;
        if (!Array.isArray(result.replies) || typeof result.next !== "boolean")
          throw new Error("Invalid reply page.");
        received.push(...result.replies);
        if (!result.next || requested >= through) {
          next = result.next;
          break;
        }
        requested++;
      }
      const ownedFocus = document.activeElement === retry;
      applyPages();
      page = requested;
      ready = true;
      readFailure = null;
      await tick();
      if (!current()) return;
      if (retry) {
        if (ownedFocus && document.activeElement === document.body)
          document.getElementById("replies")?.focus();
      } else if (!confirmed && !postedId && location.hash.startsWith("#reply-"))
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
        page = 1;
        posted = null;
      } else if (requested > target) {
        // Keep the fresh prefix, not the superseded tail. Explicit recovery
        // resumes at the failed read without repeating the publication.
        applyPages();
        page = requested - 1;
        next = true;
      }
      readFailure = stale
        ? { page: 1, through: 1, confirmed }
        : { page: requested, through, confirmed };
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
      readFailure.through,
    );
  }

  function followPublication() {
    if (busy || loadingReplies || !postedId) return;
    if (!canView) {
      if (next) void load(id, page + 1, "posted");
      return;
    }
    const row = document.getElementById(`reply-${postedId}`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "center" });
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
    let receiptId = "";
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
        receiptId = created.id;
      }
      if (!active || account?.id !== viewer || id !== post) return;
      // A fresh read may now fit on one page. Keep the confirmation, not
      // the old rows: only offer View if this receipt actually came back.
      posted = receiptId ? { id: receiptId, paged: page > 1 || next } : null;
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
    posted = null;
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
  <form class="reply-editor" onsubmit={submit} oninput={claimDraft}>
    {#if parent || editing}<div class="reply-target">
        <small id="reply-target">
          {editing
            ? "Editing your reply"
            : `Replying to @${parent?.authorKind === "anonymous" ? "nobody" : parent?.author}`}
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
            focusEditor();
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
    <div class="reply-surface">
      <textarea
        aria-label="Your reply"
        aria-describedby={parent || editing ? "reply-target" : undefined}
        placeholder="Add to the discussion…"
        bind:this={editor}
        bind:value={draft}
        readonly={busy || uncertain}
        rows="2"
        maxlength="2000"
        required></textarea>
      <div class="reply-publish">
        {#if !editing && !anonymousAvailable && byline === "named"}
          <small>
            Posting publicly as <strong>@{account.username}</strong>
          </small>
        {/if}
        <button
          class="button primary align-right reply-submit"
          aria-disabled={busy || loadingReplies}
        >
          {editing ? "Save reply" : uncertain ? "Retry reply" : "Post reply"}
        </button>
      </div>
    </div>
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
{#if posted && !readFailure && (posted.paged || page > 1 || next)}
  <div class="button-row">
    <small class="muted" role="status">Reply posted.</small>
    {#if !busy && (canView || next)}
      <button
        class="text-button"
        aria-disabled={loadingReplies}
        aria-busy={loadingReplies}
        onclick={followPublication}
      >
        {canView ? "View reply" : "Load more replies"}
      </button>
    {/if}
  </div>
{/if}
{#if readFailure && retryAtEditor}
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
{#each ordered as { item, depth, origin } (item.id)}
  <article
    id={`reply-${item.id}`}
    tabindex="-1"
    class="reply depth-{Math.min(depth, 3)}"
  >
    <header>
      {#if item.authorKind === "anonymous"}<span class="post-author">
          <span class="avatar neutral-author" aria-hidden="true">n</span> @nobody
        </span>
      {:else if item.author}<a class="post-author" href={`/@${item.author}`}>
          <Avatar name={item.author} /><span>@{item.author}</span>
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
      {#if origin}
        <small class="reply-origin">
          <ReplyIcon size={14} /><span>In reply to @{origin}</span>
        </small>
      {/if}
      <p>{item.body}</p>
      <footer class="reply-tools">
        <ReplyActions
          post={id}
          {item}
          {account}
          {signin}
          refresh={refreshInteractions}
        />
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
              focusEditor();
            }
          }}
        >
          <ReplyIcon size={14} /> Reply
        </button>
        {#if item.canManage}
          <div class="reply-owner">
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
                focusEditor();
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
          </div>
        {/if}
      </footer>
    {/if}
  </article>
{:else}
  {#if ready && !readFailure && !loadingReplies}<p class="muted">
      No replies yet.
    </p>{/if}
{/each}
{#if readFailure && !retryAtEditor}
  <p class="error" role="alert">Couldn’t load more replies.</p>
{/if}
{#if next && !retryAtEditor}<button
    class="button subtle align-left"
    disabled={busy || loadingReplies}
    onclick={() => load(id, page + 1)}
  >
    More replies
  </button>{/if}

<style>
  .reply-editor {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }
  /* Narrow pages already reserve the top safe area. */
  @media (min-width: 800px) {
    .reply-editor {
      scroll-margin-block-start: 8px;
    }
  }
  .reply-target,
  .reply-publish {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 4px 8px;
    overflow-wrap: anywhere;
  }
  .reply-target small {
    flex: 1 1 8em;
    min-width: 0;
    font-size: 0.875rem;
  }
  .reply-surface {
    border: 1px solid var(--strong-stroke);
    border-radius: var(--radius);
    padding: 4px 10px 10px;
    background: var(--panel);
  }
  .reply-surface textarea {
    display: block;
    width: 100%;
    min-height: 4.5rem;
    max-height: max(9rem, 45svh);
    font-size: max(16px, 1rem);
    field-sizing: content;
    overflow-wrap: anywhere;
    padding: 8px 2px;
    border: none;
    background: transparent;
    line-height: 1.5;
  }
  @supports (field-sizing: content) {
    .reply-surface textarea {
      resize: none;
    }
  }
  @supports selector(:has(*)) {
    .reply-surface textarea:focus-visible {
      outline: none;
    }
    .reply-surface:has(textarea:focus-visible) {
      border-color: var(--text);
      position: relative;
    }
    .reply-surface:has(textarea:focus-visible)::before {
      content: "";
      position: absolute;
      inset: 10px auto 10px -1px;
      border-inline-start: 3px solid var(--focus);
      border-radius: 2px;
    }
  }
  .reply-publish {
    margin-top: 6px;
  }
  .reply-publish small {
    color: var(--muted);
    font-size: 0.8125rem;
    line-height: 1.45;
    flex: 1 1 8em;
    min-width: 0;
  }
  .reply-publish strong {
    color: var(--text);
    font-weight: 590;
  }
  .reply-submit {
    margin-inline-start: auto;
    font-size: 0.9375rem;
  }
  .reply-target button,
  .reply-tools .text-button {
    font-size: 0.875rem;
    min-width: 44px;
    min-height: 44px;
    padding-inline: 6px;
    gap: 6px;
  }
  .reply {
    min-width: 0;
    padding-block-start: 6px;
    border-block-start: 1px solid var(--stroke);
  }
  .reply:not(.depth-0) {
    padding-inline-start: 12px;
    border-block-start: none;
    border-inline-start: 1px solid var(--stroke);
  }
  .reply.depth-2 {
    margin-inline-start: 10px;
  }
  .reply.depth-3 {
    margin-inline-start: 20px;
  }
  .reply header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 8px;
    padding-inline-start: 30px;
    color: var(--muted);
    line-height: 1.35;
  }
  .reply header .post-author {
    margin-inline-start: -30px;
    max-width: calc(100% + 30px);
    min-height: 44px;
    color: var(--text);
    font-size: 0.875rem;
    font-weight: 600;
    gap: 6px;
  }
  .reply header .post-author span,
  .reply-origin span {
    min-width: 0;
    text-wrap: balance;
  }
  .reply-origin :global(svg) {
    flex-shrink: 0;
  }
  .reply header :global(.avatar) {
    flex-basis: 24px;
    width: 24px;
    height: 24px;
    font-size: 9px;
  }
  .reply time,
  .reply small {
    font-size: 0.8125rem;
    color: var(--muted);
  }
  .reply-origin {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow-wrap: anywhere;
    margin-block: 0 6px;
  }
  .reply > p {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-size: 1rem;
    line-height: 1.5;
  }
  .reply-tools,
  .reply-owner {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
  }
  .reply-tools {
    gap: 0 4px;
    margin-block-start: 4px;
  }
  .reply:focus-visible {
    outline: none;
    position: relative;
  }
  .reply:focus-visible::before {
    content: "";
    position: absolute;
    inset: 4px auto 4px -7px;
    border-inline-start: 3px solid var(--focus);
  }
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
    min-width: 0;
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
    max-width: 100%;
    overflow-wrap: anywhere;
    font-size: 14px;
  }
  .reply-byline input {
    flex: none;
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
