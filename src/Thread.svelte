<script lang="ts">
  import { flushSync, onDestroy, tick, untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { hiddenReplies, replyTree } from "./reply-tree";
  import {
    ArrowUp,
    ArrowDown,
    ChevronDown,
    ChevronRight,
    Pencil,
    Flag,
    Trash2,
    Reply as ReplyIcon,
  } from "@lucide/svelte";
  import Avatar from "./Avatar.svelte";
  import ReplyActions from "./ReplyActions.svelte";
  import { ApiError, message, request, timeAgo } from "./api";
  import type { Account, ReplyPageItem as Reply } from "./model";

  let {
    id,
    account,
    signin,
    changed,
    report,
  }: {
    id: string;
    account: Account | null;
    signin: () => void;
    changed: () => void;
    report: (reply: string) => void;
  } = $props();
  const editClock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
  const editDate = new Intl.DateTimeFormat(undefined, {
    dateStyle: "short",
    timeStyle: "short",
  });
  const editDetail = new Intl.DateTimeFormat(undefined, {
    dateStyle: "long",
    timeStyle: "medium",
  });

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
    postedId = null;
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
  let operation = $state<"posting" | "editing" | "deleting" | null>(null);
  const busy = $derived(operation !== null);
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
  let postedId = $state<string | null>(null);
  const submitting = $derived(
    (operation === "posting" || operation === "editing") && !postedId,
  );
  const canView = $derived(
    postedId && replies.some((item) => item.id === postedId && item.author),
  );
  let error = $state("");
  let editor = $state<HTMLTextAreaElement>();

  function pointerClick(event: MouseEvent) {
    // Keyboard activations have an empty pointer type. Older browsers
    // dispatch a MouseEvent instead, with zero detail for the keyboard.
    return "pointerType" in event ? !!event.pointerType : event.detail > 0;
  }

  function pointAction(
    event: PointerEvent & { currentTarget: HTMLButtonElement },
  ) {
    // Clicking a button already focused by Tab can leave :focus-visible
    // matched. App clears this local marker on blur or Tab.
    if (
      event.isPrimary &&
      event.button === 0 &&
      event.currentTarget === document.activeElement
    )
      event.currentTarget.setAttribute("data-pointer-focus", "");
  }

  function focusEditor(event: MouseEvent) {
    // Expose the new description before focus, still within the tap or key
    // that selected it. Focusing an already active field won't scroll it.
    flushSync();
    const field = editor;
    if (!active || !ownsDraft || !field?.isConnected) return;
    // A Reply/Edit button focuses the text field in the same activation.
    field.toggleAttribute("data-pointer-focus", pointerClick(event));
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

  const tree = $derived(replyTree(replies));
  const folded = new SvelteSet<string>();
  const hidden = $derived(hiddenReplies(tree.order, folded));
  const selected = $derived(
    parent ? tree.rows.get(parent.id)?.item : undefined,
  );
  let returnTo = $state<{ id: string; from: string | null } | null>(null);

  function publicName(item: Reply) {
    if (item.authorKind === "anonymous") return "nobody";
    return item.authorKind === "named" ? item.author : null;
  }

  // Bound both the visible quotation and the accessible button name. The
  // full reply is one activation away, not repeated in each descendant.
  function excerpt(body: string) {
    const text = body.trim().replace(/\s+/gu, " ");
    const prefix = text.match(/^.{0,88}/u)?.[0] ?? text;
    return prefix.length === text.length ? text : prefix + "…";
  }

  function toggleBranch(
    id: string,
    event: MouseEvent & { currentTarget: HTMLButtonElement },
  ) {
    const button = event.currentTarget;
    button.toggleAttribute("data-pointer-focus", pointerClick(event));
    // Keep focus on a stable, visible control, even if its children disappear.
    button.focus({ preventScroll: true });
    if (folded.has(id)) folded.delete(id);
    else folded.add(id);
  }

  function openPath(id: string) {
    for (let row = tree.rows.get(id)?.source; row; row = row.source)
      folded.delete(row.item.id);
  }

  function focusReply(id: string, pointer = false) {
    const row = document.getElementById(`reply-${id}`);
    if (!row || row.hidden) return;
    row.toggleAttribute("data-pointer-focus", pointer);
    row.focus({ preventScroll: true });
    row.scrollIntoView({
      block:
        row.getBoundingClientRect().height > innerHeight - 96
          ? "start"
          : "center",
      behavior: "instant",
    });
  }

  function visit(id: string, event?: MouseEvent, from?: string | null) {
    if (!tree.rows.has(id)) return;
    returnTo = from === undefined ? null : { id, from };
    openPath(id);
    flushSync();
    focusReply(id, event && pointerClick(event));
  }

  function hashTarget() {
    return location.hash.startsWith("#reply-") ? location.hash.slice(7) : "";
  }

  function revealHash() {
    const target = hashTarget();
    if (target) visit(target);
  }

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
    folded.clear();
    returnTo = null;
    replies = [];
    ready = false;
    page = 1;
    next = false;
    readFailure = null;
    postedId = null;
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
    control?: { kind: "reload" | "more"; button: HTMLButtonElement },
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
      const ownedFocus = document.activeElement === control?.button;
      // Read the initiating button before it can leave the page. Blur or
      // Tab during the request already cleared the pointer marker.
      const pointed =
        control?.kind === "more" &&
        control.button.hasAttribute("data-pointer-focus");
      const hash = hashTarget();
      const arrived =
        hash &&
        !confirmed &&
        !tree.rows.has(hash) &&
        received.some((item) => item.id === hash);
      const firstNew =
        control?.kind === "more"
          ? received.find((item) => !tree.rows.has(item.id))
          : null;
      applyPages();
      page = requested;
      ready = true;
      readFailure = null;
      // Opening a path is local; a refresh never walks extra pages, steals
      // the editor's focus, or replays a hash from an earlier visit.
      if (arrived) openPath(hash);
      if (postedId && confirmed === "posted") openPath(postedId);
      if (
        parent &&
        (target === 1 || received.some((item) => item.id === parent?.id))
      )
        openPath(parent.id);
      await tick();
      if (!current()) return;
      const focused = document.activeElement;
      const stillOwned =
        ownedFocus &&
        (focused === control?.button || focused === document.body);
      if (arrived && (stillOwned || focused === document.body))
        focusReply(hash, stillOwned && pointed);
      else if (stillOwned) {
        if (control?.kind === "reload")
          document.getElementById("replies")?.focus();
        else if (firstNew) {
          // If the page extended a folded subtree, keep it folded and focus
          // the visible disclosure instead of an inaccessible descendant.
          let row = tree.rows.get(firstNew.id);
          while (row && hidden.has(row.item.id)) row = row.source;
          if (row && row.item.id !== firstNew.id) {
            const branch = document
              .getElementById(`reply-${row.item.id}`)
              ?.querySelector<HTMLButtonElement>(".branch-toggle");
            branch?.toggleAttribute("data-pointer-focus", pointed);
            branch?.focus();
          } else focusReply(firstNew.id, pointed);
        } else if (!next) document.getElementById("replies")?.focus();
      }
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
        postedId = null;
      } else if (requested > target) {
        // Keep the fresh prefix, not the superseded tail. Explicit recovery
        // resumes at the failed read without repeating the publication.
        applyPages();
        page = requested - 1;
        next = true;
      }
      const lostControl = stale && document.activeElement === control?.button;
      readFailure = stale
        ? { page: 1, through: 1, confirmed }
        : { page: requested, through, confirmed };
      if (lostControl) {
        await tick();
        if (current() && document.activeElement === document.body)
          document.getElementById("replies")?.focus();
      }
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
      { kind: "reload", button: event.currentTarget as HTMLButtonElement },
      readFailure.through,
    );
  }

  function followPublication(
    event: MouseEvent & { currentTarget: HTMLButtonElement },
  ) {
    // This same button can become View reply when the receipt arrives.
    event.currentTarget.toggleAttribute(
      "data-pointer-focus",
      pointerClick(event),
    );
    if (busy || loadingReplies || !postedId) return;
    if (!canView) {
      if (next) void load(id, page + 1, "posted");
      return;
    }
    visit(postedId, event);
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
    operation = editing ? "editing" : "posting";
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
      postedId = receiptId || null;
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
      operation = null;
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
    operation = "deleting";
    const viewer = account?.id;
    const post = id;
    postedId = null;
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
      operation = null;
    }
  }
</script>

<svelte:window onhashchange={revealHash} />

{#if account && !ownsDraft}
  <p role="status">
    Your unfinished reply is kept for the original sign-in and discussion.
    Return there to continue.
  </p>
{:else if account}
  <form class="reply-editor" onsubmit={submit} oninput={claimDraft}>
    {#if parent || editing}<div class="reply-target">
        {#if editing}
          <small id="reply-target">Editing your reply</small>
        {:else if selected?.author && publicName(selected)}
          <button
            type="button"
            class="target-preview"
            onpointerdown={pointAction}
            onclick={(event) => selected && visit(selected.id, event, null)}
          >
            <span id="reply-target">Replying to @{publicName(selected)}</span>
            <span class="excerpt" dir="auto">{excerpt(selected.body)}</span>
          </button>
        {:else}
          <small id="reply-target">Original reply unavailable</small>
        {/if}
        <button
          class="text-button"
          type="button"
          disabled={busy || uncertain}
          onclick={(event) => {
            parent = editing ? (beforeEdit?.parent ?? null) : null;
            if (editing) {
              draft = beforeEdit?.body ?? "";
              byline = beforeEdit?.byline ?? byline;
            }
            editing = null;
            beforeEdit = null;
            focusEditor(event);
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
        {#if submitting}
          <small role="status">
            {#if operation === "editing"}Saving changes…{:else if uncertain}Checking
              your reply…{:else}Posting reply as <strong>
                @{byline === "anonymous" ? "nobody" : account.username}
              </strong>…{/if}
          </small>
        {:else if !editing && !anonymousAvailable && byline === "named"}
          <small>
            Posting publicly as <strong>@{account.username}</strong>
          </small>
        {/if}
        <button
          class="button primary align-right reply-submit"
          aria-busy={submitting}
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
{#if postedId && !readFailure}
  <div class="button-row">
    <small class="muted" role="status">Reply posted.</small>
    {#if !busy && (canView || next)}
      <button
        class="text-button reply-more"
        aria-disabled={loadingReplies}
        aria-busy={loadingReplies}
        onpointerdown={pointAction}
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
<div class="reply-list">
  {#each tree.order as { item, depth, source, separated, descendants } (item.id)}
    {@const collapsed = folded.has(item.id)}
    {@const amount = descendants === 1 ? "reply" : "replies"}
    {@const author = publicName(item)}
    {@const origin = separated && source ? publicName(source.item) : null}
    <article
      id={`reply-${item.id}`}
      tabindex="-1"
      hidden={hidden.has(item.id)}
      class:stem={item.author && descendants > 0 && !collapsed && depth < 3}
      class="reply depth-{Math.min(depth, 3)}"
    >
      <header>
        <div class="reply-meta">
          {#if item.authorKind === "anonymous"}<span class="post-author">
              <span class="avatar neutral-author" aria-hidden="true">n</span> @nobody
            </span>
          {:else if item.author}<a
              class="post-author"
              href={`/@${item.author}`}
            >
              <Avatar name={item.author} /><span>@{item.author}</span>
            </a>
          {:else}<small>Deleted reply</small>{/if}
          {#if item.author}
            <time datetime={new Date(item.createdAt).toISOString()}>
              {timeAgo(item.createdAt)}
            </time>
            {#if item.editedAt != null}
              {@const edited = new Date(item.editedAt)}
              {@const today =
                edited.toDateString() === new Date().toDateString()}
              {@const detail = `Edited ${editDetail.format(edited)}`}
              <time class="edit-time" datetime={edited.toISOString()}>
                <span aria-hidden="true" title={detail}>
                  Edited <bdi>
                    {(today ? editClock : editDate).format(edited)}
                  </bdi>
                </span>
                <span class="sr-only">{detail}</span>
              </time>
            {/if}
          {/if}
        </div>
        {#if item.author && descendants > 0}
          <button
            class="text-button branch-toggle"
            aria-expanded={!collapsed}
            aria-label={`${collapsed ? "Show" : "Hide"} ${descendants} ${next ? "loaded " : ""}${amount}${author ? ` in @${author}’s thread` : ""}`}
            onpointerdown={pointAction}
            onclick={(event) => toggleBranch(item.id, event)}
          >
            {#if collapsed}<ChevronRight size={16} />{:else}<ChevronDown
                size={16}
              />{/if}
            <span>
              {descendants}
              {#if next}loaded{:else}<span class="tally-unit">
                  {amount}
                </span>{/if}
            </span>
          </button>
        {/if}
      </header>
      {#if item.author}
        {#if returnTo?.id === item.id}
          {@const from = returnTo.from}
          {#if from && tree.rows.get(from)?.item.author}
            <button
              class="text-button return-reply"
              onpointerdown={pointAction}
              onclick={(event) => visit(from, event)}
            >
              <ArrowDown size={15} /> Back to reply
            </button>
          {:else if !from && selected?.id === item.id && ownsDraft}
            <button
              class="text-button return-reply"
              onpointerdown={pointAction}
              onclick={(event) => {
                returnTo = null;
                focusEditor(event);
              }}
            >
              <ArrowUp size={15} /> Back to draft
            </button>
          {/if}
        {/if}
        {#if source && origin}
          <button
            class="reply-origin"
            onpointerdown={pointAction}
            onclick={(event) => visit(source.item.id, event, item.id)}
          >
            <ReplyIcon size={14} />
            <span>In reply to @{origin}</span>
            <span class="excerpt" dir="auto">{excerpt(source.item.body)}</span>
          </button>
        {:else if item.parent && !source}
          <small class="unavailable">Original reply unavailable</small>
        {/if}
        <p dir="auto">{item.body}</p>
        <footer class="reply-tools" class:own={item.canManage}>
          <ReplyActions
            post={id}
            {item}
            {account}
            {signin}
            refresh={refreshInteractions}
          />
          <button
            class="text-button reply-to"
            disabled={busy || uncertain}
            onclick={(event) => {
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
                focusEditor(event);
              }
            }}
          >
            <ReplyIcon size={14} /> Reply
          </button>
          {#if !item.canManage}
            <button
              class="text-button reply-report"
              aria-label="Report reply"
              title="Report reply"
              onclick={() => report(item.id)}
            >
              <Flag size={14} />
            </button>
          {/if}
          {#if item.canManage}
            <div class="reply-owner">
              <button
                class="text-button"
                aria-label="Edit"
                title="Edit"
                disabled={busy || uncertain}
                onclick={(event) => {
                  if (!ownsDraft) return;
                  claimDraft();
                  if (!editing) beforeEdit = { body: draft, parent, byline };
                  editing = item;
                  parent = null;
                  draft = item.body;
                  focusEditor(event);
                }}
              >
                <Pencil size={16} /><span>Edit</span>
              </button>
              <button
                class="text-button"
                aria-label="Delete"
                title="Delete"
                disabled={busy || uncertain || loadingReplies}
                onclick={() => remove(item)}
              >
                <Trash2 size={16} /><span>Delete</span>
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
</div>
{#if readFailure && !retryAtEditor}
  <p class="error" role="alert">Couldn’t load more replies.</p>
{/if}
{#if next && !retryAtEditor}<button
    class="button subtle align-left reply-more"
    aria-disabled={busy || loadingReplies}
    aria-busy={loadingReplies}
    onpointerdown={pointAction}
    onclick={(event) => {
      event.currentTarget.toggleAttribute(
        "data-pointer-focus",
        pointerClick(event),
      );
      if (!busy && !loadingReplies)
        void load(id, page + 1, null, {
          kind: "more",
          button: event.currentTarget,
        });
    }}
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
      position: relative;
    }
    .reply-surface:has(textarea:focus-visible)::before {
      content: "";
      position: absolute;
      inset: 10px auto auto -1px;
      height: 3rem;
      border-inline-start: 2px solid var(--focus);
      border-radius: 2px;
    }
  }
  @media (forced-colors: none) {
    .reply-surface:has(:global(textarea[data-pointer-focus]))::before {
      content: none;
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
  .reply-target .target-preview,
  .reply-origin {
    display: grid;
    min-height: 44px;
    max-width: 100%;
    min-width: 44px;
    gap: 0 6px;
    align-content: center;
    text-align: start;
    background: none;
    border: 0;
    padding: 2px 0;
    color: var(--muted);
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  .reply-target .target-preview {
    flex: 1 1 9em;
    grid-template-columns: minmax(0, 1fr);
  }
  #reply-target {
    color: var(--text);
    font-weight: 590;
  }
  .reply-origin {
    grid-template-columns: 14px minmax(0, 1fr);
    margin-block: 0 5px;
    width: fit-content;
    font-size: 0.8125rem;
  }
  .reply-origin :global(svg) {
    margin-block-start: 2px;
  }
  .excerpt {
    font-size: 0.8125rem;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--faint);
  }
  .reply-origin .excerpt {
    grid-column: 2;
  }
  /* Indicate the action, not the entire quotation or its touch target.
     Leave the regular high-contrast outline intact in forced colors. */
  @media (forced-colors: none) {
    .text-button.reply-more:hover,
    .branch-toggle:hover,
    .return-reply:hover {
      background: none;
    }
    .reply-more:global([data-pointer-focus]):focus-visible,
    :is(
      .branch-toggle,
      .return-reply,
      .reply-origin,
      .target-preview
    ):focus-visible {
      outline: none;
    }
    /* Include the chevron when a narrow reply shows only a single digit. */
    .branch-toggle:focus-visible:not([data-pointer-focus]) > span {
      position: relative;
    }
    .branch-toggle:focus-visible:not([data-pointer-focus]) > span::after {
      content: "";
      position: absolute;
      inset-inline: -18px 0;
      inset-block-end: -1px;
      border-block-end: 2px solid var(--focus);
    }
    .return-reply:focus-visible:not([data-pointer-focus]),
    .reply-origin:focus-visible:not([data-pointer-focus]) > span:first-of-type,
    .target-preview:focus-visible:not([data-pointer-focus]) #reply-target {
      text-decoration: underline 2px var(--focus);
      text-decoration-skip-ink: none;
      text-underline-offset: 3px;
    }
    .reply:global([data-pointer-focus]):focus-visible::after {
      content: none;
    }
  }
  @media (hover: hover) and (pointer: fine) {
    .reply-origin:hover span:first-of-type,
    .target-preview:hover #reply-target {
      color: var(--text);
    }
  }
  .unavailable {
    display: block;
    margin-block-end: 6px;
  }

  .reply-list {
    min-width: 0;
  }
  .reply {
    --step: 36px;
    --indent: 0px;
    --avatar: 32px;
    --axis: calc(var(--avatar) + 10px);
    position: relative;
    min-width: 0;
    padding-block: 2px 5px;
    padding-inline-start: var(--axis);
    margin-inline-start: var(--indent);
    overflow-wrap: anywhere;
    scroll-margin-block-start: 8px;
  }
  .reply[hidden] {
    display: none;
  }
  .reply.depth-0 {
    border-block-start: 1px solid var(--stroke);
    padding-block-start: 8px;
  }
  .reply:not(.depth-0) {
    --avatar: 26px;
    --indent: var(--step);
  }
  .reply.depth-2 {
    --indent: calc(2 * var(--step));
  }
  .reply.depth-3 {
    --indent: calc(3 * var(--step));
  }
  .reply:not(.depth-0)::before {
    content: "";
    position: absolute;
    inset-block-start: 0;
    inset-inline-start: calc(4px - var(--step));
    height: 24px;
    width: calc(var(--step) - 10px);
    border-inline-start: 1px solid var(--strong-stroke);
    border-block-end: 1px solid var(--strong-stroke);
    border-end-start-radius: 10px;
    pointer-events: none;
  }
  .reply header,
  .reply-meta {
    display: flex;
    align-items: center;
    gap: 0 8px;
    color: var(--muted);
    line-height: 1.35;
    min-height: 44px;
  }
  .reply header {
    margin-inline-start: calc(-1 * var(--axis));
    flex-wrap: wrap;
    justify-content: space-between;
    margin-block-end: 2px;
  }
  .reply-meta {
    flex: 1 1 8.5rem;
    flex-wrap: wrap;
    min-width: 0;
    padding-inline-start: var(--axis);
  }
  .reply header .post-author {
    margin-inline-start: calc(-1 * var(--axis));
    max-width: calc(100% + var(--axis));
    min-height: 44px;
    color: var(--text);
    font-size: 0.875rem;
    font-weight: 630;
    gap: calc(var(--axis) - var(--avatar));
  }
  .reply.depth-0 .post-author {
    font-size: 0.9375rem;
  }
  .reply header .post-author span {
    min-width: 0;
    text-wrap: balance;
  }
  .reply header :global(.avatar) {
    flex: 0 0 var(--avatar);
    width: var(--avatar);
    height: var(--avatar);
    font-size: 10px;
  }
  .edit-time {
    text-wrap: balance;
  }
  .edit-time .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    user-select: none;
  }
  .reply time,
  .reply small {
    font-size: 0.8125rem;
    color: var(--muted);
  }
  .reply time,
  .reply small:not(.unavailable) {
    padding-block: 3px;
  }
  .branch-toggle,
  .return-reply {
    font-size: 0.8125rem;
    gap: 5px;
    min-width: 44px;
    padding-inline: 4px;
    min-height: 44px;
    font-weight: 560;
  }
  .branch-toggle {
    flex: 0 0 auto;
    max-width: 100%;
    margin-inline-start: auto;
    font-variant-numeric: tabular-nums;
  }
  .branch-toggle :global(svg) {
    flex-shrink: 0;
  }
  .branch-toggle[aria-expanded="false"] {
    color: var(--text);
  }
  .reply > p {
    unicode-bidi: plaintext;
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
    margin-block-start: 2px;
  }
  .reply-owner {
    margin-inline-start: auto;
  }
  .reply-owner :global(svg) {
    display: none;
  }
  .reply:focus-visible {
    outline: none;
  }
  .reply:focus-visible::after {
    content: "";
    position: absolute;
    inset-block-start: 8px;
    inset-inline-start: -6px;
    height: 36px;
    border-inline-start: 2px solid var(--focus);
  }
  @media (min-width: 641px) {
    /* On wider pages the gutter connects the parent's avatar to its
       first child. At the depth cap the excerpt takes over. */
    .reply.stem header::before {
      content: "";
      position: absolute;
      inset-inline-start: calc(var(--avatar) / 2);
      inset-block: 44px 0;
      border-inline-start: 1px solid var(--stroke);
      pointer-events: none;
    }
    .reply.stem.depth-0 header::before {
      inset-block-start: 52px;
    }
    .reply:not(.depth-0)::before {
      --parent-axis: 13px;
      inset-inline-start: calc(var(--parent-axis) - var(--step));
      width: calc(var(--step) - var(--parent-axis) - 5px);
      border-color: var(--stroke);
    }
    .reply.depth-1::before {
      --parent-axis: 16px;
    }
  }
  @media (max-width: 640px) {
    .reply {
      --step: 21px;
      --avatar: 30px;
      --axis: calc(var(--avatar) + 7px);
      padding-inline-start: 0;
    }
    .reply.depth-3 {
      --indent: calc(2 * var(--step));
    }
    .reply header {
      margin-inline-start: 0;
    }
    .reply-owner :global(svg) {
      display: block;
    }
    .reply-owner span {
      display: none;
    }
    .reply-tools {
      gap: 0;
    }
    .reply-tools .text-button {
      padding-inline: 4px;
    }
  }
  @media (max-width: 380px) {
    .reply header,
    .reply-meta {
      column-gap: 5px;
    }
    .branch-toggle {
      gap: 2px;
      padding-inline: 1px;
    }
    .reply:not(.depth-0) .tally-unit,
    .reply-tools.own .reply-to :global(svg) {
      display: none;
    }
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
