<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import {
    ArrowDown,
    ArrowLeft,
    ChevronRight,
    Lock,
    Send,
  } from "@lucide/svelte";
  import Avatar from "./Avatar.svelte";
  import { ApiError } from "./api";
  import { usernamePattern } from "./usernames";
  import {
    privateChats,
    type ChatDevice,
    type ChatRow,
  } from "./private-chats-api";
  import {
    deletePrivateConversation,
    loadPrivateHistory,
    privateHistoryClearEvent,
    savePrivateMessage,
    type PrivateMessage,
  } from "./private-chat-history";
  import type { PrivateCrypto } from "./private-crypto";

  let {
    accountId,
    chatId,
    feedOn,
    navigate,
    activeChange,
    reportAccount,
  }: {
    accountId: string;
    chatId: string;
    feedOn: boolean;
    navigate: (url: string) => void;
    activeChange: (active: boolean) => void;
    reportAccount: (username: string) => void;
  } = $props();

  const controller = new AbortController();
  const signal = controller.signal;
  let availability = $state<"loading" | "disabled" | "ready" | "unavailable">(
    "loading",
  );
  let rows = $state<ChatRow[]>([]);
  let device = $state<ChatDevice | null>(null);
  let crypto = $state.raw<PrivateCrypto | null>(null);
  let history = $state<PrivateMessage[]>([]);
  let error = $state("");
  let listUnconfirmed = $state(false);
  let storageWarning = $state(false);
  let connecting = $state(false);
  let busy = $state(false);
  let composeBusy = $state(false);
  const retryIds = new Map<string, { id: string; text: string }>();
  let username = $state("");
  let password = $state("");
  let drafts = $state<Record<string, string>>({});
  let verified = $state<string | null>(null);
  type VerificationAction = {
    conversationId: string;
    reject: () => Promise<void>;
  };
  let invitation = $state.raw<
    (VerificationAction & { accept: () => Promise<void> }) | null
  >(null);
  let sas = $state.raw<
    | (VerificationAction & {
        decimal: readonly number[];
        emoji: readonly (readonly [string, string])[];
        confirm: () => Promise<void>;
      })
    | null
  >(null);
  let verificationPending = $state<string | null>(null);
  let historyBox = $state<HTMLOListElement>();
  let conversationHeading = $state<HTMLHeadingElement>();
  let jump = $state(false);
  let refreshId = 0;
  let connectionId = 0;
  let verifiedCheck = 0;
  let deviceController: AbortController | undefined;
  let lease: ReturnType<typeof setTimeout> | undefined;

  const current = $derived(rows.find((row) => row.id === chatId));
  const canSend = $derived(
    availability === "ready" &&
      crypto !== null &&
      current?.state === "accepted" &&
      current.peerDevice !== null &&
      current.roomId !== null &&
      verified === current.id &&
      current.expiresAt > Date.now(),
  );
  const entries = $derived(
    history.filter((entry) => entry.conversationId === current?.id),
  );
  const draft = $derived(current ? (drafts[current.id] ?? "") : "");
  const overLimit = $derived(new TextEncoder().encode(draft).length > 3_000);

  onMount(() => {
    void initialize();
    const poll = setInterval(() => {
      if (availability === "ready" && !busy && !document.hidden) void refresh();
    }, 5_000);
    function hide() {
      disconnect();
      rows = [];
      history = [];
      drafts = {};
      retryIds.clear();
      availability = "loading";
    }
    function show(event: PageTransitionEvent) {
      if (event.persisted) void initialize();
    }
    function visible() {
      if (document.visibilityState === "visible" && availability === "ready")
        void refresh();
    }
    function clearLocal() {
      disconnect();
      history = [];
      drafts = {};
      retryIds.clear();
    }
    const historyChannel =
      "BroadcastChannel" in window
        ? new BroadcastChannel(privateHistoryClearEvent)
        : undefined;
    historyChannel?.addEventListener("message", clearLocal);
    window.addEventListener(privateHistoryClearEvent, clearLocal);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    document.addEventListener("visibilitychange", visible);
    return () => {
      historyChannel?.close();
      window.removeEventListener(privateHistoryClearEvent, clearLocal);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      document.removeEventListener("visibilitychange", visible);
      clearInterval(poll);
      clearTimeout(lease);
      controller.abort();
      disconnect();
      activeChange(false);
    };
  });

  $effect(() => {
    activeChange(Boolean(current) && availability === "ready");
  });

  $effect(() => {
    const id = current?.id;
    if (id) {
      jump = false;
      void tick().then(() => {
        newest();
        if (current?.id !== id || !conversationHeading) return;
        const focused = document.activeElement;
        const mobile = matchMedia("(max-width: 799px)").matches;
        if (
          focused?.closest(".chats-page > .page-heading") ||
          (mobile &&
            (focused === document.body || focused?.closest(".chat-list")))
        )
          conversationHeading.focus({ preventScroll: true });
      });
    }
  });

  function disconnect() {
    connectionId++;
    deviceController?.abort();
    deviceController = undefined;
    crypto?.stop();
    crypto = null;
    verified = null;
    listUnconfirmed = false;
    sas = null;
    invitation = null;
    verificationPending = null;
    clearTimeout(lease);
  }

  function scope(d: ChatDevice) {
    return JSON.stringify([
      accountId,
      d.userId,
      d.deviceId,
      d.curve25519,
      d.ed25519,
    ]);
  }

  function expiredOrDisabled(cause: unknown) {
    if (
      cause instanceof ApiError &&
      [401, 403, 404, 410].includes(cause.status)
    ) {
      disconnect();
      device = null;
      rows = [];
      history = [];
      drafts = {};
      retryIds.clear();
      availability = "unavailable";
      return true;
    }
    return false;
  }

  async function initialize() {
    availability = "loading";
    error = "";
    const epoch = connectionId;
    try {
      const status = await privateChats.status(signal);
      if (signal.aborted || epoch !== connectionId) return;
      if (!status.enabled) {
        availability = "disabled";
        return;
      }
      const result = await privateChats.device(signal);
      if (signal.aborted || epoch !== connectionId) return;
      device = result.device;
      availability = "ready";
      if (result.device) void connect(result.device);
    } catch (cause) {
      if (!signal.aborted && epoch === connectionId)
        availability =
          cause instanceof ApiError && cause.status === 404
            ? "disabled"
            : "unavailable";
    }
  }

  function sameDevice(a: ChatDevice | null, b: ChatDevice | null) {
    return (
      a?.userId === b?.userId &&
      a?.deviceId === b?.deviceId &&
      a?.curve25519 === b?.curve25519 &&
      a?.ed25519 === b?.ed25519
    );
  }

  async function confirmAfterUpload(active: AbortSignal) {
    for (let attempt = 0; attempt < 7; attempt++) {
      try {
        const result = await privateChats.confirm(active);
        if (!result.device) throw Error("Device confirmation unavailable");
        return result.device;
      } catch (cause) {
        if (
          active.aborted ||
          !(cause instanceof ApiError) ||
          cause.status !== 503 ||
          attempt === 6
        )
          throw cause;
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            active.removeEventListener("abort", finish);
            resolve();
          };
          const timer = setTimeout(finish, 900);
          active.addEventListener("abort", finish, { once: true });
        });
        if (active.aborted) throw active.reason;
      }
    }
    throw Error("Device confirmation unavailable");
  }

  async function connect(enrolled: ChatDevice) {
    if (connecting || crypto || signal.aborted) return;
    connecting = true;
    const epoch = ++connectionId;
    const active = new AbortController();
    deviceController = active;
    const live = () =>
      !signal.aborted && !active.signal.aborted && epoch === connectionId;
    let bridge: PrivateCrypto | undefined;
    let localScope: string | undefined;
    try {
      const { startPrivateCrypto } = await import("./private-crypto");
      if (!live()) return;
      bridge = await startPrivateCrypto(
        enrolled,
        {
          onIncoming: async (event) => {
            if (
              !live() ||
              !localScope ||
              !rows.some(
                (row) =>
                  row.id === event.conversationId &&
                  row.state === "accepted" &&
                  row.roomId &&
                  row.expiresAt > Date.now() &&
                  sameDevice(row.peerDevice, event.peer),
              )
            )
              throw Error("Chat no longer available");
            await addLocal(
              {
                id: event.id,
                conversationId: event.conversationId,
                text: event.text,
                direction: "incoming",
                at: event.receivedAt,
              },
              localScope,
            );
          },
          onVerificationRequest: (state) => {
            if (live()) invitation = state;
          },
          onSas: (state) => {
            if (!live()) return;
            invitation = null;
            sas = state;
          },
          onTrustChanged: (id) => {
            if (!live()) return;
            if (invitation?.conversationId === id) invitation = null;
            if (sas?.conversationId === id) sas = null;
            if (verificationPending === id) verificationPending = null;
            if (current?.id === id) void updateVerification();
          },
          onUnavailable: () => {
            if (!live()) return;
            error =
              "The encrypted connection was interrupted. Try connecting again.";
            disconnect();
          },
        },
        active.signal,
      );
      if (!live()) return;
      let approved = enrolled;
      if (!enrolled.curve25519 || !enrolled.ed25519) {
        approved = await confirmAfterUpload(active.signal);
      }
      if (!sameDevice(approved, bridge.keys))
        throw Error("Browser device changed");
      localScope = scope(approved);
      let restored: PrivateMessage[] = [];
      try {
        restored = await loadPrivateHistory(localScope);
      } catch {
        if (live()) storageWarning = true;
      }
      if (!live()) return;
      history = restored;
      device = approved;
      crypto = bridge;
      await refresh();
    } catch (cause) {
      if (live() && !expiredOrDisabled(cause))
        error =
          "This browser could not unlock the enrolled device. If its data was cleared, revoke it before enrolling again.";
    } finally {
      if (!live() || crypto !== bridge) bridge?.stop();
      if (!signal.aborted) connecting = false;
    }
  }

  async function refresh() {
    if (!device || signal.aborted) return;
    const currentDevice = device;
    const revision = ++refreshId;
    try {
      const result = await privateChats.list(signal);
      if (
        signal.aborted ||
        revision !== refreshId ||
        !sameDevice(currentDevice, device)
      )
        return;
      rows = result.conversations.filter((row) => row.expiresAt > Date.now());
      listUnconfirmed = false;
      const allowed = rows.flatMap((row) =>
        row.state === "accepted" && row.peerDevice && row.roomId
          ? [
              {
                conversationId: row.id,
                roomId: row.roomId,
                peer: row.peerDevice,
              },
            ]
          : [],
      );
      crypto?.setPeers(allowed);
      await updateVerification();
    } catch (cause) {
      if (signal.aborted || revision !== refreshId || expiredOrDisabled(cause))
        return;
      verified = null;
      crypto?.setPeers([]);
      listUnconfirmed = true;
    }
  }

  async function updateVerification() {
    const row = current;
    const runtime = crypto;
    const check = ++verifiedCheck;
    if (verified !== row?.id) verified = null;
    if (
      !runtime ||
      !row ||
      row.state !== "accepted" ||
      !row.peerDevice ||
      !row.roomId ||
      row.expiresAt <= Date.now()
    ) {
      verified = null;
      return;
    }
    try {
      const valid = await runtime.isVerified(row.peerDevice);
      if (
        !signal.aborted &&
        check === verifiedCheck &&
        runtime === crypto &&
        current?.id === row.id
      ) {
        verified = valid ? row.id : null;
        clearTimeout(lease);
        lease = setTimeout(
          () => {
            if (verified === row.id) verified = null;
          },
          Math.max(0, Math.min(row.expiresAt - Date.now(), 6_000)),
        );
      }
    } catch {
      if (check === verifiedCheck) verified = null;
    }
  }

  $effect(() => {
    if (current && crypto) untrack(() => void updateVerification());
    else verified = null;
  });

  async function action(work: () => Promise<void>) {
    if (busy || signal.aborted) return;
    busy = true;
    error = "";
    try {
      await work();
    } catch (cause) {
      if (!signal.aborted) {
        error =
          cause instanceof ApiError && cause.status === 429
            ? "That’s too many attempts. Try again in a moment."
            : "Couldn’t complete that. Check your connection and try again.";
      }
    } finally {
      if (!signal.aborted) busy = false;
    }
  }

  function enroll(event: SubmitEvent) {
    event.preventDefault();
    if (busy || !password) return;
    const candidate = password;
    password = "";
    void action(async () => {
      let result;
      try {
        result = await privateChats.enroll(candidate, signal);
      } catch (cause) {
        if (
          !signal.aborted &&
          cause instanceof ApiError &&
          cause.status === 401
        ) {
          error = "That password didn’t match. Try again.";
          return;
        }
        throw cause;
      }
      if (!signal.aborted && result.device) {
        device = result.device;
        await connect(result.device);
      }
    });
  }

  function revoke() {
    if (
      !confirm(
        "Turn off chats on this browser? You’ll need to verify again before sending messages.",
      )
    )
      return;
    void action(async () => {
      await privateChats.revoke(signal);
      if (signal.aborted) return;
      disconnect();
      device = null;
      rows = [];
      history = [];
      drafts = {};
      retryIds.clear();
      if (chatId) navigate("/messages");
    });
  }

  function create(event: SubmitEvent) {
    event.preventDefault();
    const target = username.trim().replace(/^@/u, "").toLowerCase();
    if (!usernamePattern.test(target)) {
      error = "Enter a valid username.";
      return;
    }
    void action(async () => {
      const result = await privateChats.create(target, signal);
      if (signal.aborted) return;
      username = "";
      await refresh();
      navigate("/messages/" + result.id);
    });
  }

  function update(row: ChatRow, choice: "accept" | "withdraw") {
    if (
      choice === "withdraw" &&
      row.state === "accepted" &&
      !confirm(
        "End this chat? You’ll both need a new request before sending more messages. Existing copies won’t be erased.",
      )
    )
      return;
    void action(async () => {
      await privateChats.update(row.id, choice, signal);
      if (signal.aborted) return;
      if (choice === "withdraw") {
        rows = rows.filter((existing) => existing.id !== row.id);
        verified = null;
        sas = null;
        retryIds.delete(row.id);
        navigate("/messages");
      }
      await refresh();
    });
  }

  function block(row: ChatRow) {
    if (!confirm(`Block @${row.peer.username}? This ends access to the chat.`))
      return;
    void action(async () => {
      await privateChats.block(row.peer.username, signal);
      if (signal.aborted) return;
      rows = rows.filter((item) => item.peer.username !== row.peer.username);
      verified = null;
      sas = null;
      invitation = null;
      retryIds.delete(row.id);
      navigate("/messages");
      await refresh();
    });
  }

  function removeLocal(row: ChatRow) {
    const enrolled = device;
    if (
      !enrolled ||
      !confirm(
        "Erase this chat’s history on this browser? This won’t affect anyone else’s copies.",
      )
    )
      return;
    void action(async () => {
      await deletePrivateConversation(scope(enrolled), row.id);
      if (signal.aborted || !sameDevice(enrolled, device)) return;
      history = history.filter((entry) => entry.conversationId !== row.id);
    });
  }

  async function verify(row: ChatRow) {
    if (!crypto || !row.peerDevice) return;
    const runtime = crypto;
    const peer = row.peerDevice;
    await action(async () => {
      verificationPending = row.id;
      try {
        await runtime.verifyPeer(peer);
      } catch (cause) {
        verificationPending = null;
        throw cause;
      }
    });
  }

  function answerVerification(
    step: () => Promise<void>,
    kind: "accept" | "cancel" | "confirm",
  ) {
    void action(async () => {
      // The SDK can emit the next SAS prompt before accept() settles; clear
      // only the old prompt, before starting the operation.
      invitation = null;
      sas = null;
      verificationPending = kind === "cancel" ? null : (current?.id ?? null);
      try {
        await step();
      } catch (cause) {
        verificationPending = null;
        throw cause;
      }
    });
  }

  function setDraft(text: string) {
    if (current) drafts = { ...drafts, [current.id]: text };
  }

  async function addLocal(entry: PrivateMessage, owner: string) {
    const epoch = connectionId;
    const live = () => !signal.aborted && epoch === connectionId;
    if (!live()) throw Error("Chat closed");
    try {
      await savePrivateMessage(owner, entry, live);
    } catch {
      if (live()) storageWarning = true;
      // The transport owns delivery acknowledgement; a storage failure must
      // not become positive evidence of persistence.
      throw Error("Local copy was not saved");
    }
    if (!live()) throw Error("Chat closed");
    if (!device || owner !== scope(device)) return;
    window.dispatchEvent(new Event("decognito-local-chat-history-saved"));
    if (
      !history.some(
        (candidate) =>
          candidate.id === entry.id &&
          candidate.conversationId === entry.conversationId,
      )
    ) {
      const follow = !jump || entry.direction === "outgoing";
      history = [...history, entry].sort((a, b) => a.at - b.at).slice(-300);
      if (follow) {
        await tick();
        newest();
      }
    }
  }

  function newest() {
    historyBox?.scrollTo({ top: historyBox.scrollHeight, behavior: "instant" });
    jump = false;
  }

  function scrolled() {
    if (historyBox)
      jump =
        historyBox.scrollHeight -
          historyBox.scrollTop -
          historyBox.clientHeight >
        64;
  }

  async function send() {
    const row = current;
    const runtime = crypto;
    const enrolled = device;
    const text = draft;
    if (
      !canSend ||
      !row?.peerDevice ||
      row.expiresAt <= Date.now() ||
      !runtime ||
      !enrolled ||
      composeBusy ||
      !text.trim() ||
      overLimit
    )
      return;
    composeBusy = true;
    error = "";
    const prior = retryIds.get(row.id);
    const retryId =
      prior?.text === text ? prior.id : window.crypto.randomUUID();
    retryIds.set(row.id, { id: retryId, text });
    try {
      const id = await runtime.sendText(row.id, row.peerDevice, text, retryId);
      retryIds.delete(row.id);
      if (signal.aborted || crypto !== runtime || !sameDevice(enrolled, device))
        return;
      if (drafts[row.id] === text) drafts = { ...drafts, [row.id]: "" };
      try {
        await addLocal(
          {
            id,
            conversationId: row.id,
            direction: "outgoing",
            text,
            at: Date.now(),
          },
          scope(enrolled),
        );
      } catch {
        error =
          "The message was queued, but this browser couldn’t save a local copy.";
      }
    } catch {
      if (!signal.aborted && crypto === runtime)
        error = "Sending wasn’t confirmed. Your draft is still here.";
    } finally {
      if (!signal.aborted) composeBusy = false;
    }
  }

  function composerKey(event: KeyboardEvent) {
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.isComposing ||
      event.keyCode === 229 ||
      matchMedia("(pointer: coarse)").matches
    )
      return;
    event.preventDefault();
    void send();
  }

  function clock(at: number) {
    return new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }).format(at);
  }
</script>

{#snippet publicNavigation()}
  {#if feedOn}
    <a href="/discover" class="button primary">Find a friend</a>
  {:else}
    <a href="/settings" class="button subtle">Settings</a>
  {/if}
{/snippet}

{#if availability === "loading"}
  <p class="loading" role="status">Loading chats…</p>
{:else if availability === "disabled"}
  <div class="discovery-notice">
    <h2>Private messaging is in development</h2>
    <p>
      Matchmaking isn’t available yet. {feedOn
        ? "You can look up a public profile by username."
        : "Your public feed is off."}
    </p>
    {@render publicNavigation()}
  </div>
{:else if availability === "unavailable"}
  <div class="discovery-notice">
    <h2>Chats are unavailable</h2>
    <p>Couldn’t confirm access to private chats.</p>
    <div class="button-row">
      {@render publicNavigation()}
      <button class="button subtle" onclick={initialize}>Try again</button>
    </div>
  </div>
{:else}
  {#if error}<p class="error chat-alert" role="alert">{error}</p>{/if}
  {#if listUnconfirmed}<p class="muted chat-alert" role="status">
      Couldn’t confirm your chats. Sending is paused until the connection
      returns.
    </p>{/if}
  {#if storageWarning}<p class="muted chat-alert" role="status">
      This browser couldn’t save or load some local history.
    </p>{/if}
  {#if !device}
    <form class="panel stack setup" onsubmit={enroll}>
      <h2>Set up chats on this browser</h2>
      <p>
        Message history is kept in this browser profile. Anyone who can access
        the profile may be able to read it. Clearing site data or losing this
        device can remove your copy. Other people can keep theirs.
      </p>
      <label>
        Password <input
          type="password"
          autocomplete="current-password"
          bind:value={password}
          required
          maxlength="256"
        />
      </label>
      <button class="button primary" disabled={busy}>
        Enable chats on this browser
      </button>
    </form>
  {:else if !crypto}
    <div class="panel stack setup">
      <h2>Connect this browser</h2>
      {#if connecting}
        <p role="status">Opening the encrypted connection…</p>
      {:else}
        <div class="button-row">
          <button
            class="button primary"
            onclick={() => device && connect(device)}
          >
            Connect again
          </button>
          <button class="button subtle" disabled={busy} onclick={revoke}>
            Revoke this device
          </button>
        </div>
      {/if}
    </div>
  {:else}
    <div class="chats" class:active={Boolean(current)}>
      <aside class="chat-list" aria-label="Chats">
        <form class="request-form" onsubmit={create}>
          <label for="chat-username">New message request</label>
          <div class="request-row">
            <input
              id="chat-username"
              aria-label="Username"
              placeholder="@username"
              autocomplete="off"
              autocapitalize="none"
              spellcheck="false"
              maxlength="25"
              bind:value={username}
              required
            />
            <button
              class="icon-button"
              aria-label="Send message request"
              title="Send message request"
              disabled={busy}
            >
              <ChevronRight size={21} />
            </button>
          </div>
        </form>
        {#if rows.length}
          <ul>
            {#each rows as row (row.id)}
              {@const last = history.findLast(
                (item) => item.conversationId === row.id,
              )}
              <li>
                <a
                  class="chat-row"
                  href={"/messages/" + row.id}
                  aria-current={chatId === row.id ? "page" : undefined}
                >
                  <Avatar name={row.peer.username} />
                  <span>
                    <strong>@{row.peer.username}</strong><small dir="auto">
                      {row.state === "pending"
                        ? row.direction === "incoming"
                          ? "Message request"
                          : "Request sent"
                        : invitation?.conversationId === row.id
                          ? "Verification requested"
                          : (last?.text ?? "Chat")}
                    </small>
                  </span>
                  {#if last}<time datetime={new Date(last.at).toISOString()}>
                      {clock(last.at)}
                    </time>{/if}
                </a>
              </li>
            {/each}
          </ul>
        {:else}
          <div class="list-empty">
            <h2>Not even a hello?</h2>
            <p>Start by sending a message request.</p>
          </div>
        {/if}
        <details class="chat-device">
          <summary>This device</summary>
          <p>
            Anyone who can access this browser profile may be able to read its
            local copies. Revoking this device closes its messaging access. It
            doesn’t erase the copies in this browser or on other devices.
          </p>
          <button class="button subtle" disabled={busy} onclick={revoke}>
            Revoke this device
          </button>
        </details>
      </aside>
      {#if current}
        <section
          class="conversation"
          aria-label={"Chat with @" + current.peer.username}
        >
          <header class="chat-header">
            <a class="icon-button" aria-label="Back to chats" href="/messages">
              <ArrowLeft size={19} />
            </a>
            <Avatar name={current.peer.username} />
            <h2 tabindex="-1" bind:this={conversationHeading}>
              @{current.peer.username}
            </h2>
            <details class="chat-menu" data-dismissable>
              <summary class="button subtle">Options</summary>
              <div>
                <button
                  class="button subtle"
                  disabled={busy}
                  onclick={() => current && update(current, "withdraw")}
                >
                  {current.state === "accepted"
                    ? "End chat"
                    : current.direction === "incoming"
                      ? "Decline request"
                      : "Withdraw request"}
                </button>
                {#if current.state === "accepted"}
                  <button
                    class="button subtle"
                    disabled={busy}
                    onclick={() => current && removeLocal(current)}
                  >
                    Delete local history
                  </button>
                {/if}
                <button
                  class="button subtle"
                  disabled={busy}
                  onclick={() => current && block(current)}
                >
                  Block account
                </button>
                <button
                  class="button subtle"
                  onclick={() =>
                    current && reportAccount(current.peer.username)}
                >
                  Report account
                </button>
                {#if feedOn}<a
                    class="button subtle"
                    href={"/@" + current.peer.username}
                  >
                    Open public profile
                  </a>{/if}
              </div>
            </details>
          </header>
          {#if current.state === "pending"}
            <div class="chat-empty">
              <h3>
                {current.direction === "incoming"
                  ? "Message request"
                  : "Request sent"}
              </h3>
              <p>
                {current.direction === "incoming"
                  ? "Accepting lets you verify each other’s device before sending messages."
                  : "You can’t send messages until the other person accepts and you verify your devices."}
              </p>
              {#if current.direction === "incoming"}
                <div class="button-row">
                  <button
                    class="button primary"
                    disabled={busy}
                    onclick={() => current && update(current, "accept")}
                  >
                    Accept message request
                  </button>
                  <button
                    class="button subtle"
                    disabled={busy}
                    onclick={() => current && update(current, "withdraw")}
                  >
                    Decline request
                  </button>
                </div>
              {/if}
            </div>
          {:else if !canSend}
            <div class="chat-empty verify">
              <Lock size={19} />
              <h3>Verify this chat</h3>
              <p>
                Compare the verification codes through another trusted channel.
                Only confirm if they match.
              </p>
              {#if sas?.conversationId === current.id}
                {#if sas.decimal.length}
                  <p class="sas-code" aria-label="Verification code">
                    {sas.decimal.join(" · ")}
                  </p>
                {/if}
                {#if sas.emoji.length}
                  <p class="sas-code">
                    {#each sas.emoji as [symbol, name]}<span aria-label={name}>
                        {symbol}
                      </span>{" "}{/each}
                  </p>
                {/if}
                <div class="button-row">
                  <button
                    class="button primary"
                    disabled={busy}
                    onclick={() =>
                      sas && answerVerification(sas.confirm, "confirm")}
                  >
                    Codes match
                  </button>
                  <button
                    class="button subtle"
                    disabled={busy}
                    onclick={() =>
                      sas && answerVerification(sas.reject, "cancel")}
                  >
                    Cancel verification
                  </button>
                </div>
              {:else if invitation?.conversationId === current.id}
                <div class="button-row">
                  <button
                    class="button primary"
                    disabled={busy}
                    onclick={() =>
                      invitation &&
                      answerVerification(invitation.accept, "accept")}
                  >
                    Start comparing codes
                  </button>
                  <button
                    class="button subtle"
                    disabled={busy}
                    onclick={() =>
                      invitation &&
                      answerVerification(invitation.reject, "cancel")}
                  >
                    Decline verification
                  </button>
                </div>
              {:else if verificationPending === current.id}
                <p role="status">Waiting for the other device to verify.</p>
              {:else if current.peerDevice && current.roomId}
                <button
                  class="button primary"
                  disabled={busy}
                  onclick={() => current && verify(current)}
                >
                  Verify device
                </button>
              {:else}
                <p role="status">
                  Waiting for the accepted devices to connect.
                </p>
              {/if}
            </div>
          {:else}
            <ol
              class="history"
              aria-label="Messages"
              bind:this={historyBox}
              onscroll={scrolled}
            >
              {#each entries as entry, i (entry.id)}
                {@const next = entries[i + 1]}
                {@const grouped =
                  next &&
                  next.direction === entry.direction &&
                  next.at - entry.at < 120_000}
                <li
                  class="message-row"
                  class:out={entry.direction === "outgoing"}
                  class:grouped
                >
                  <div class="bubble" dir="auto">{entry.text}</div>
                  {#if !grouped}<small>
                      <time datetime={new Date(entry.at).toISOString()}>
                        {clock(entry.at)}
                      </time>{entry.direction === "outgoing" ? " · Queued" : ""}
                    </small>{/if}
                </li>
              {:else}
                <li class="muted no-messages">
                  No messages on this device yet.
                </li>
              {/each}
            </ol>
            {#if jump}<button class="jump button subtle" onclick={newest}>
                <ArrowDown size={16} /> Newest messages
              </button>{/if}
            <form
              class="compose"
              onsubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              {#if overLimit}<span
                  id="message-too-long"
                  class="error composer-limit"
                  role="status"
                >
                  This message is too long. Try splitting it in two.
                </span>{/if}
              <textarea
                aria-label="Message"
                aria-describedby={overLimit ? "message-too-long" : undefined}
                placeholder="Message"
                rows="1"
                maxlength="3000"
                value={draft}
                oninput={(event) => setDraft(event.currentTarget.value)}
                onkeydown={composerKey}></textarea>
              <button
                class="send button primary"
                aria-label="Send message"
                title="Send message"
                disabled={composeBusy || !draft.trim() || overLimit}
              >
                <Send size={19} />
              </button>
            </form>
          {/if}
        </section>
      {:else if chatId}
        <p class="chat-empty">This chat is unavailable on this device.</p>
      {:else}
        <p class="nothing-selected muted">
          Choose a chat or send a message request.
        </p>
      {/if}
    </div>
  {/if}
{/if}

<style>
  .setup {
    padding: 20px;
  }
  .setup p,
  .list-empty p,
  .chat-empty p,
  .chat-device p {
    margin: 0;
    color: var(--muted);
  }
  .setup button,
  .verify > button {
    align-self: start;
  }
  .chats {
    border-top: 1px solid var(--stroke);
  }
  .chat-list {
    min-width: 0;
  }
  .chat-list ul,
  .history {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .request-form {
    padding: 14px 12px;
    border-bottom: 1px solid var(--stroke);
  }
  .request-form input {
    width: 100%;
    min-width: 0;
  }
  .request-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .chat-row {
    display: flex;
    align-items: center;
    gap: 9px;
    min-height: 58px;
    padding: 6px 12px;
    text-decoration: none;
  }
  .chat-row:hover,
  .chat-row[aria-current="page"] {
    background: var(--hover);
  }
  .chat-row > span {
    display: grid;
    flex: 1;
    min-width: 0;
    gap: 3px;
  }
  .chat-row strong,
  .chat-row small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chat-row small,
  time,
  .message-row small {
    color: var(--muted);
    font-size: 12px;
  }
  .list-empty,
  .chat-device {
    padding: 16px 12px;
  }
  .chat-device summary {
    min-height: 44px;
    padding-block: 10px;
    cursor: pointer;
  }
  .chat-device button {
    margin-top: 10px;
  }
  .chat-header {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 5px 10px;
    border-bottom: 1px solid var(--stroke);
  }
  .chat-header h2 {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: 16px;
  }
  .chat-menu {
    position: relative;
    margin-left: auto;
  }
  .chat-menu[open] {
    z-index: 1;
  }
  .chat-menu > div {
    display: grid;
    grid-template-columns: 1fr;
    gap: 4px;
    position: absolute;
    right: 0;
    white-space: nowrap;
    background: var(--panel);
    padding: 6px;
    border: 1px solid var(--stroke);
    border-radius: 8px;
  }
  .conversation {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    min-height: 360px;
    height: clamp(360px, 69dvh, 720px);
    min-width: 0;
    background: var(--raised);
    position: relative;
  }
  .chat-empty {
    display: grid;
    align-content: center;
    justify-items: start;
    gap: 9px;
    padding: 20px;
  }
  .chat-empty h3,
  .list-empty h2 {
    margin: 0;
  }
  .sas-code {
    font-family: var(--display);
    font-size: 1.25rem;
    font-variant-numeric: tabular-nums;
  }
  .history {
    display: flex;
    flex-direction: column;
    padding: 12px 10px;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: none;
  }
  .history > :first-child {
    margin-top: auto;
  }
  .message-row {
    display: grid;
    justify-items: start;
    margin-bottom: 14px;
  }
  .message-row.grouped {
    margin-bottom: 3px;
  }
  .message-row.out {
    justify-items: end;
  }
  .message-row small {
    padding-inline: 5px;
    margin-top: 3px;
  }
  .bubble {
    max-width: min(84%, 510px);
    padding: 9px 14px;
    border-radius: 13px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    background: var(--panel);
  }
  .out .bubble {
    background: var(--primary);
    color: var(--on-primary);
  }
  .no-messages {
    text-align: center;
  }
  .jump {
    position: absolute;
    bottom: 66px;
    right: 12px;
    background: var(--panel);
  }
  .compose {
    grid-row: 3;
    display: flex;
    align-items: end;
    gap: 6px;
    padding: 6px 8px max(6px, env(safe-area-inset-bottom));
    border-top: 1px solid var(--stroke);
    background: var(--panel);
  }
  .compose:has(.composer-limit) {
    flex-wrap: wrap;
  }
  .composer-limit {
    flex-basis: 100%;
    font-size: 13px;
  }
  .compose textarea {
    flex: 1;
    field-sizing: content;
    min-width: 0;
    min-height: 48px;
    max-height: 160px;
    padding: 12px 10px;
    border: 0;
    border-radius: 6px;
    resize: none;
    background: transparent;
    scrollbar-width: none;
  }
  .compose textarea:focus {
    background: transparent;
    border: 0;
    box-shadow: none;
  }
  @media (forced-colors: none) {
    .compose textarea:global([data-pointer-focus]):focus {
      outline: 0;
    }
  }
  .send {
    display: grid;
    place-items: center;
    padding: 0;
    width: 48px;
    min-width: 48px;
    height: 48px;
    border-radius: 50%;
  }
  .chat-alert {
    margin-block: 8px;
  }
  .nothing-selected {
    display: none;
  }
  @media (max-width: 799px) {
    .chats.active > .chat-list {
      display: none;
    }
  }
  @media (min-width: 800px) {
    .chats {
      display: grid;
      grid-template-columns: 210px minmax(0, 1fr);
      min-height: 360px;
    }
    .chat-list {
      border-right: 1px solid var(--stroke);
    }
    .nothing-selected {
      display: grid;
      place-content: center;
    }
  }
</style>
