<script lang="ts">
  import InterestSelection from "./InterestSelection.svelte";
  import { LogOut } from "@lucide/svelte";
  import { tick, untrack } from "svelte";
  import { message, request } from "./api";
  import type { Account, Session } from "./model";
  import ProfileScorePrivacy from "./ProfileScorePrivacy.svelte";

  let {
    account,
    change,
    signedOut,
    theme,
    setTheme,
    interestsChanged,
  }: {
    account: Account | null;
    change: (account: Account) => void;
    signedOut: () => void;
    theme: string;
    setTheme: (theme: string) => void;
    interestsChanged: () => void;
  } = $props();
  let bio = $state("");
  let newPassword = $state("");
  let current = $state("");
  let losing = $state("");
  type SessionList =
    | { owner: string; phase: "loading"; retrying: boolean }
    | { owner: string; phase: "error" }
    | { owner: string; phase: "ready"; sessions: Session[] };

  const sessionOwner = $derived(account?.id);
  let sessionList = $state<SessionList | null>(null);
  const activeSessions = $derived(
    sessionList?.owner === sessionOwner ? sessionList : null,
  );
  let sessionsRequest: AbortController | undefined;
  let sessionsHeading = $state<HTMLElement>();
  let sessionsRetry = $state<HTMLButtonElement>();
  let error = $state("");
  let notice = $state("");
  let busy = $state(false);
  let bioOwner = "";
  let savedBio = "";

  $effect(() => {
    if (!account) return;
    const { id, bio: nextBio } = account;
    untrack(() => {
      if (bioOwner !== id || bio === savedBio) bio = nextBio;
      bioOwner = id;
      savedBio = nextBio;
    });
  });

  $effect(() => {
    const owner = sessionOwner;
    if (!owner) return;
    untrack(() => void list(owner));
    return () => sessionsRequest?.abort();
  });

  async function list(owner: string, retryTrigger?: HTMLButtonElement) {
    if (account?.id !== owner) return;
    sessionsRequest?.abort();
    const controller = new AbortController();
    sessionsRequest = controller;
    const { signal } = controller;
    sessionList = { owner, phase: "loading", retrying: Boolean(retryTrigger) };
    try {
      const { sessions } = await request<{ sessions: Session[] }>(
        "/me/sessions",
        "GET",
        undefined,
        signal,
      );
      if (signal.aborted || account?.id !== owner) return;
      const ownedFocus =
        retryTrigger && document.activeElement === retryTrigger;
      sessionList = { owner, phase: "ready", sessions };
      if (ownedFocus) {
        await tick();
        if (!signal.aborted && document.activeElement === document.body)
          sessionsHeading?.focus({ preventScroll: true });
      }
    } catch {
      if (!signal.aborted && account?.id === owner)
        sessionList = { owner, phase: "error" };
    }
  }

  function retrySessions() {
    if (activeSessions?.phase !== "error" || !sessionOwner || busy) return;
    void list(sessionOwner, sessionsRetry);
  }

  async function perform(operation: () => Promise<void>, success = "") {
    if (busy) return false;
    busy = true;
    error = "";
    notice = "";
    try {
      await operation();
      notice = success;
      return true;
    } catch (cause) {
      error = message(cause);
      return false;
    } finally {
      busy = false;
    }
  }

  function save(values: { bio?: string; feedEnabled?: boolean }) {
    return perform(async () => {
      const result = await request<{ account: Account }>("/me", "PUT", values);
      if (values.bio === bio) bio = result.account.bio;
      change(result.account);
    }, "Settings saved.");
  }
</script>

<div class="settings-stack">
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if notice}<p class="notice" role="status">{notice}</p>{/if}
  <section class="panel stack">
    <h2>Appearance</h2>
    <label>
      Theme <select
        value={theme}
        onchange={(event) => setTheme(event.currentTarget.value)}
      >
        <option value="dark">Dark</option><option value="light">
          Light
        </option><option value="system">System</option>
      </select>
    </label>
  </section>
  {#if account}
    <section class="panel stack">
      <h2>Public feed</h2>
      <label class="check">
        <input
          type="checkbox"
          checked={account.feedEnabled}
          disabled={busy}
          aria-describedby="feed-preference-description"
          onchange={(event) => {
            const checkbox = event.currentTarget;
            void save({ feedEnabled: checkbox.checked }).then((saved) => {
              if (!saved && account) checkbox.checked = account.feedEnabled;
            });
          }}
        /> Show the public feed and discovery
      </label>
      <p id="feed-preference-description" class="muted">
        Turning this off changes what you see. Other people can still find your
        public profile and posts.
      </p>
    </section>
    {#key account.id}
      <InterestSelection changed={interestsChanged} />
    {/key}
    <form
      class="panel stack"
      onsubmit={(event) => {
        event.preventDefault();
        void save({ bio });
      }}
    >
      <h2>Public profile</h2>
      <label>Username <input value={account.username} readonly /></label>
      <label>
        Bio <textarea rows="3" maxlength="160" bind:value={bio}></textarea>
      </label>
      <button class="button primary align-left" disabled={busy}>
        Save bio
      </button>
    </form>
    {#key account.id}
      <ProfileScorePrivacy />
    {/key}
    <section class="panel stack" aria-labelledby="active-sessions-heading">
      <h2
        id="active-sessions-heading"
        tabindex="-1"
        bind:this={sessionsHeading}
      >
        Active sessions
      </h2>
      {#if !activeSessions || activeSessions.phase === "loading"}
        <p class="muted" role="status">Loading active sessions…</p>
      {:else if activeSessions.phase === "error"}
        <p class="error" role="alert">Couldn’t load your active sessions.</p>
      {:else}
        {#each activeSessions.sessions as item (item.id)}
          <div class="session-row">
            <span>
              {item.current ? "This session" : "Another session"}
              <small>{new Date(item.createdAt).toLocaleString()}</small>
            </span>
            <button
              class="button subtle"
              disabled={busy}
              onclick={() =>
                perform(async () => {
                  await request(`/me/sessions/${item.id}`, "DELETE");
                  if (item.current) signedOut();
                  else if (sessionOwner) await list(sessionOwner);
                }, "Session revoked.")}
            >
              Revoke
            </button>
          </div>
        {:else}<p class="muted">No active sessions to show.</p>{/each}
      {/if}
      {#if activeSessions?.phase === "error" || (activeSessions?.phase === "loading" && activeSessions.retrying)}
        <button
          class="button subtle align-left"
          type="button"
          bind:this={sessionsRetry}
          aria-disabled={busy || activeSessions.phase === "loading"}
          onclick={retrySessions}
        >
          Try again
        </button>
      {/if}
    </section>
    <details class="panel">
      <summary>Change password</summary>
      <form
        class="stack settings-form"
        onsubmit={(event) => {
          event.preventDefault();
          void perform(async () => {
            await request("/me/password", "PUT", {
              current,
              next: newPassword,
            });
            current = "";
            newPassword = "";
            if (sessionOwner) await list(sessionOwner);
          }, "Password changed. Other sessions were signed out.");
        }}
      >
        <label>
          Current password <input
            type="password"
            autocomplete="current-password"
            required
            maxlength="256"
            bind:value={current}
          />
        </label>
        <label>
          New password <input
            type="password"
            autocomplete="new-password"
            required
            minlength="20"
            maxlength="256"
            bind:value={newPassword}
          />
        </label>
        <button class="button primary align-left" disabled={busy}>
          Change password
        </button>
      </form>
    </details>
    <details class="panel">
      <summary>Delete identity</summary>
      <form
        class="stack settings-form"
        onsubmit={(event) => {
          event.preventDefault();
          void perform(async () => {
            await request("/me", "DELETE", { password: losing });
            losing = "";
            signedOut();
          });
        }}
      >
        <p class="muted">
          This removes your profile and posts and retires your username. Copies
          already made by other people may remain.
        </p>
        <label>
          Confirm with your password <input
            type="password"
            autocomplete="current-password"
            required
            maxlength="256"
            bind:value={losing}
          />
        </label>
        <button class="button danger align-left" disabled={busy}>
          Permanently delete identity
        </button>
      </form>
    </details>
    <button
      class="button subtle align-left"
      disabled={busy}
      onclick={() =>
        perform(async () => {
          await request("/auth/logout", "POST");
          signedOut();
        })}
    >
      <LogOut size={17} /> Sign out
    </button>
  {/if}
</div>
