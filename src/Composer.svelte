<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { ChevronDown, Globe, Plus, X } from "@lucide/svelte";
  import {
    postTypes,
    type Account,
    type Channel,
    type Post,
    type PostType,
  } from "./model";
  import { ApiError, message, request } from "./api";

  let {
    channels,
    account,
    existing,
    preset = "",
    finish,
  }: {
    channels: Channel[];
    account: Account | null;
    existing?: Post;
    preset?: string;
    finish: (id: string) => void;
  } = $props();
  const requestId = crypto.randomUUID();
  const draftViewer = untrack(() => account?.id ?? null);
  let byline = $state<"named" | "anonymous">("named");
  let anonymousAvailable = $state(false);
  let capabilityError = $state("");
  let checking = $state(false);
  let attempted = $state(false);
  let rejected = $state(false);
  let uncertainPublication = false;
  let attemptedPayload: Record<string, unknown> | null = null;
  let attemptedPath = "";
  let firstAttemptAt: number | null = null;
  let firstAttemptMonotonic: number | null = null;
  const receiptLifetimeMs = 24 * 60 * 60 * 1000;
  function retryExpired() {
    if (
      firstAttemptAt === null ||
      (Date.now() < firstAttemptAt + receiptLifetimeMs &&
        (firstAttemptMonotonic === null ||
          performance.now() - firstAttemptMonotonic < receiptLifetimeMs))
    )
      return false;
    error =
      "The retry window has ended. Your draft is still here. Check your discussions before creating another post.";
    return true;
  }
  let alive = true;
  const capabilityController = new AbortController();

  let titleInput: HTMLTextAreaElement;
  let bodyInput: HTMLTextAreaElement;

  // A title wraps visually, but remains one line of text. Enter continues
  // writing rather than sending the post while editing the heading.
  function titleKey(event: KeyboardEvent) {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229)
      return;
    event.preventDefault();
    if (!event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey)
      bodyInput.focus();
  }

  // Enter can confirm a native picker value or an IME conversion. Let the
  // control handle it, but ignore its implicit default-button click only.
  let pollEnter: KeyboardEvent | undefined;
  function pollKey(event: KeyboardEvent) {
    if (event.key !== "Enter") return;
    pollEnter = event;
    // Not every Enter activates the default button. Never carry an intent
    // forward to a later click (including an assistive activation).
    setTimeout(() => {
      if (pollEnter === event) pollEnter = undefined;
    }, 0);
  }

  function checkPublishClick(event: MouseEvent) {
    const key = pollEnter;
    pollEnter = undefined;
    if (
      key &&
      event.isTrusted &&
      event.detail === 0 &&
      key.target === document.activeElement
    )
      event.preventDefault();
  }

  let contextInput = $state<HTMLTextAreaElement>();
  let optionInputs: HTMLInputElement[] = [];

  async function revealContext() {
    contextOpen = true;
    await tick();
    if (alive) contextInput?.focus();
  }

  async function addOption() {
    options = [...options, ""];
    await tick();
    if (alive) optionInputs[options.length - 1]?.focus();
  }
  async function checkCapability(retryTrigger?: HTMLButtonElement) {
    checking = true;
    try {
      const result = await request<{ anonymousPublishing?: unknown }>(
        "/status",
        "GET",
        undefined,
        capabilityController.signal,
      );
      if (!alive) return false;
      const ownedRetry =
        retryTrigger && document.activeElement === retryTrigger;
      anonymousAvailable = result.anonymousPublishing === true;
      capabilityError = "";
      if (ownedRetry) {
        await tick();
        if (alive && document.activeElement === document.body)
          titleInput?.focus();
      }
      return anonymousAvailable;
    } catch {
      if (alive) {
        anonymousAvailable = false;
        capabilityError =
          "Couldn’t check anonymous publishing. Your draft is unchanged.";
      }
      return false;
    } finally {
      if (alive) checking = false;
    }
  }
  onMount(() => {
    if (!existing) void checkCapability();
    return () => {
      alive = false;
      capabilityController.abort();
    };
  });
  let title = $state("");
  let body = $state("");
  let context = $state("");
  let selected = $state<string[]>([]);
  let type = $state<PostType>("Discussion");
  let options = $state(["", ""]);
  let closesAt = $state("");
  let contextOpen = $state(false);
  let solved = $state(false);
  let error = $state("");
  let busy = $state(false);
  const locked = $derived(busy || (attempted && !rejected));

  $effect.pre(() => {
    title = existing?.title ?? "";
    body = existing?.body ?? "";
    context = existing?.context ?? "";
    selected = existing?.channels ?? (preset ? [preset] : []);
    type = existing?.type ?? "Discussion";
    contextOpen = Boolean(existing?.context);
    solved = existing?.solved ?? false;
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy || (!existing && retryExpired())) return;
    if (!draftViewer || account?.id !== draftViewer) {
      error = "Your sign-in changed. This draft has not been sent again.";
      return;
    }
    if (!selected.length) {
      error = "Choose at least one channel.";
      return;
    }
    // Keep an owned keyboard action reachable as async status changes the form.
    // Never move focus, or follow after the user has chosen another position.
    const trigger = event.submitter;
    const dialog = trigger?.closest("dialog");
    let follow = document.activeElement === trigger;
    const stopFollowing = (interaction: Event) => {
      const sameAction =
        document.activeElement === trigger &&
        interaction.target instanceof Node &&
        trigger?.contains(interaction.target);
      // Re-activating a busy action is not a request to leave its position.
      if (sameAction && interaction.type === "pointerdown") return;
      if (
        sameAction &&
        interaction instanceof KeyboardEvent &&
        ["Enter", " "].includes(interaction.key)
      )
        return;
      follow = false;
    };
    const interactionEvents = [
      "wheel",
      "touchmove",
      "pointerdown",
      "keydown",
    ] as const;
    for (const name of interactionEvents)
      dialog?.addEventListener(name, stopFollowing, {
        capture: true,
        passive: true,
      });
    async function revealOwnedAction() {
      await tick();
      if (
        !alive ||
        !follow ||
        !dialog ||
        !trigger ||
        document.activeElement !== trigger
      )
        return;
      const action = trigger.getBoundingClientRect();
      const viewport = dialog.getBoundingClientRect();
      if (action.bottom > viewport.bottom - 12)
        dialog.scrollTop += action.bottom - viewport.bottom + 12;
      else if (action.top < viewport.top + 12)
        dialog.scrollTop -= viewport.top + 12 - action.top;
    }
    busy = true;
    let dispatched = false;
    error = "";
    try {
      if (existing) {
        await request(`/posts/${existing.id}`, "PUT", {
          title,
          body,
          context,
          solved,
        });
        if (alive && account?.id === draftViewer) finish(existing.id);
      } else {
        if (byline === "anonymous" && !(await checkCapability())) {
          if (alive)
            error =
              "Anonymous publishing is unavailable. Your draft is still here and will not be published under your username.";
          return;
        }
        if (!alive || account?.id !== draftViewer || retryExpired()) return;
        if (byline === "anonymous") {
          const session = await request<{ account: Account | null }>("/me");
          if (!alive || account?.id !== draftViewer) return;
          if (session.account?.id !== draftViewer) {
            error =
              "Your sign-in changed. Your draft and byline are unchanged. Sign in again before retrying.";
            return;
          }
          if (retryExpired()) return;
        }
        if (!attemptedPayload) {
          attemptedPayload = {
            requestId,
            title,
            body,
            context,
            type,
            channels: [...selected],
            ...(type === "Poll"
              ? {
                  options: [...options],
                  ...(closesAt
                    ? { closesAt: new Date(closesAt).toISOString() }
                    : {}),
                }
              : {}),
          };
          attemptedPath =
            byline === "anonymous" ? "/anonymous/posts" : "/posts";
        }
        firstAttemptAt ??= Date.now();
        firstAttemptMonotonic ??= performance.now();
        attempted = true;
        rejected = false;
        void revealOwnedAction();
        dispatched = true;
        const result = await request<{ id?: unknown }>(
          attemptedPath,
          "POST",
          attemptedPayload,
        );
        if (!alive || account?.id !== draftViewer) return;
        if (
          typeof result.id !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            result.id,
          )
        ) {
          uncertainPublication = true;
          error =
            "The server didn’t confirm this publication. Retry the same draft; its byline will not change.";
          return;
        }
        finish(result.id);
      }
    } catch (cause) {
      if (alive) {
        if (dispatched && !(cause instanceof ApiError && cause.status === 400))
          uncertainPublication = true;
        if (
          !uncertainPublication &&
          !existing &&
          cause instanceof ApiError &&
          cause.status === 400 &&
          attempted
        ) {
          // A validation rejection precedes the server receipt/write. Keep the
          // same request ID and byline, but let the author correct their input.
          attemptedPayload = null;
          rejected = true;
          error = `${message(cause)} Edit this draft and try again. Its byline will not change.`;
        } else
          error = attempted
            ? `${message(cause)} Retry keeps this draft and its byline unchanged.`
            : message(cause);
      }
    } finally {
      busy = false;
      await revealOwnedAction();
      for (const name of interactionEvents)
        dialog?.removeEventListener(name, stopFollowing, true);
    }
  }
</script>

<form class="dialog-body composer" onsubmit={submit}>
  <p class="audience muted">
    <Globe size={16} /> Anyone with the link can&nbsp;read&nbsp;this.
  </p>
  {#if !existing && (anonymousAvailable || byline === "anonymous")}
    <fieldset class="byline-choice">
      <legend>Publish as</legend>
      <label class="check">
        <input
          type="radio"
          name="post-byline"
          value="named"
          bind:group={byline}
          disabled={busy || attempted}
        />
        @{account?.username}
      </label>
      <label class="check">
        <input
          type="radio"
          name="post-byline"
          value="anonymous"
          bind:group={byline}
          disabled={busy || attempted || !anonymousAvailable}
        /> @nobody
      </label>
      {#if byline === "anonymous"}<p class="muted">
          Readers won’t see your username on this post. The service still knows
          which account published it.
        </p>{/if}
    </fieldset>
  {/if}
  {#if !existing && capabilityError}
    <p class="muted" role="status">
      {capabilityError}
      <button
        type="button"
        class="text-button"
        aria-disabled={checking || busy}
        onclick={(event) => {
          if (!checking && !busy) void checkCapability(event.currentTarget);
        }}
      >
        Check again
      </button>
    </p>
  {/if}
  {#if attempted && !rejected}<p class="muted" role="status">
      This publication is awaiting confirmation. Retry sends the same draft with
      the same byline, not a second post.
    </p>{/if}
  <div class="writing">
    <label>
      <span>{type === "Poll" ? "Poll question" : "Title"}</span>
      <textarea
        class="heading"
        placeholder={type === "Poll" ? "Poll question" : "Title"}
        rows="1"
        required
        maxlength="120"
        enterkeyhint="next"
        bind:this={titleInput}
        bind:value={
          () => title, (value) => (title = value.replace(/[\r\n]+/g, " "))
        }
        onkeydown={titleKey}
        readonly={locked || existing?.type === "Poll"}></textarea>
    </label>
    <label>
      <span>Post</span>
      <textarea
        rows="3"
        placeholder="Write your post"
        maxlength="2000"
        required
        bind:this={bodyInput}
        readonly={locked}
        bind:value={body}></textarea>
    </label>
  </div>
  {#if !existing}
    <div class="metadata">
      <label class="choice">
        <span>Post type</span><span class="picker">
          <select bind:value={type} disabled={locked}>
            {#each postTypes as item}<option>{item}</option>{/each}
          </select><ChevronDown size={17} />
        </span>{#if type.length > 7}<span class="readback" aria-hidden="true">
            {type}
          </span>{/if}
      </label>
      {#if type === "Poll"}
        <fieldset class="stack poll-options">
          <legend>Poll options</legend>
          {#each options as _, index}
            <div class="option-row">
              <input
                aria-label={`Option ${index + 1}`}
                placeholder={`Option ${index + 1}`}
                required
                maxlength="80"
                onkeydown={pollKey}
                readonly={locked}
                bind:this={optionInputs[index]}
                bind:value={options[index]}
              />
              {#if options.length > 2}<button
                  type="button"
                  class="icon-button"
                  aria-label={`Remove option ${index + 1}`}
                  disabled={locked}
                  onclick={() =>
                    (options = options.filter(
                      (_, position) => position !== index,
                    ))}
                >
                  <X size={17} />
                </button>{/if}
            </div>
          {/each}
          {#if options.length < 6}<button
              type="button"
              class="text-button"
              disabled={locked}
              onclick={addOption}
            >
              <Plus size={16} /> Add option
            </button>{/if}
          <label class="closing">
            Closes on (optional) <input
              type="datetime-local"
              onkeydown={pollKey}
              readonly={locked}
              bind:value={closesAt}
            />{#if closesAt}<time
                class="readback"
                aria-hidden="true"
                datetime={closesAt}
              >
                {closesAt.replace("T", " · ")}
              </time>{/if}
          </label>
        </fieldset>
      {/if}
      <div class="channels">
        <label class="choice">
          <span>Add channels</span><span class="picker">
            <select
              value=""
              disabled={locked || selected.length >= 3}
              onchange={(event) => {
                const item = event.currentTarget.value;
                if (item && !selected.includes(item))
                  selected = [...selected, item];
                event.currentTarget.value = "";
              }}
            >
              <option value="">
                {selected.length ? selected.length + " of 3" : "Choose 1 to 3"}
              </option>
              {#each channels as channel (channel.slug)}
                {#if !selected.includes(channel.slug)}<option
                    value={channel.slug}
                  >
                    {channel.name}
                  </option>{/if}
              {/each}
            </select><ChevronDown size={17} />
          </span>
        </label>
        {#if selected.length}<div class="chip-list">
            {#each selected as item (item)}
              <button
                type="button"
                class="chip selected"
                disabled={locked}
                onclick={() =>
                  (selected = selected.filter((slug) => slug !== item))}
                aria-label={`Remove ${item}`}
              >
                #{item}
                <X size={13} />
              </button>
            {/each}
          </div>{/if}
      </div>
    </div>
  {/if}
  {#if contextOpen}
    <label>
      Context (optional) <textarea
        rows="3"
        maxlength="1000"
        readonly={locked}
        bind:this={contextInput}
        bind:value={context}></textarea>
    </label>
  {:else}
    <button
      type="button"
      class="text-button"
      disabled={locked}
      onclick={revealContext}
    >
      <Plus size={16} /> Add context
    </button>
  {/if}
  {#if existing && ["Help", "Question"].includes(existing.type)}
    <label class="check">
      <input type="checkbox" disabled={busy} bind:checked={solved} /> Mark as solved
    </label>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <div class="publish">
    {#if existing}<p>
        Published as <strong>@{existing.author}</strong>
      </p>{:else if account && account.id === draftViewer}<p>
        Posting publicly as <strong>
          @{byline === "anonymous" ? "nobody" : account.username}
        </strong>
      </p>{/if}
    <button
      class="button primary"
      aria-disabled={busy}
      onclick={checkPublishClick}
    >
      {busy
        ? "Saving…"
        : existing
          ? "Save changes"
          : attempted && byline === "anonymous"
            ? "Retry publication"
            : byline === "anonymous"
              ? "Publish as @nobody"
              : "Publish post"}
    </button>
  </div>
</form>
