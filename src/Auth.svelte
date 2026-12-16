<script lang="ts">
  import {
    ArrowLeft,
    ArrowRight,
    Check,
    Eye,
    EyeOff,
    Info,
    ShieldCheck,
  } from "@lucide/svelte";
  import { onMount, tick } from "svelte";
  import Avatar from "./Avatar.svelte";
  import "./auth.css";
  import { ApiError, message, request } from "./api";
  import type { Account, Channel } from "./model";
  import { usernameIssue } from "./usernames";

  let {
    mode,
    signedIn,
    registrationClosed,
    focusOnOpen,
    channels,
    registered,
    finish,
  }: {
    mode: "join" | "signin";
    signedIn: boolean;
    registrationClosed: boolean;
    focusOnOpen: boolean;
    channels: Channel[];
    registered: (account: Account) => void;
    finish: (account: Account) => void;
  } = $props();

  let step = $state(0);
  let username = $state("");
  let password = $state("");
  let confirmation = $state("");
  let policy = $state(false);
  let chosenUsername = "";
  let permanentUsername = $state(false);
  let savedPassword = $state(false);
  let show = $state(false);
  let showConfirmation = $state(false);
  let busy = $state(false);
  // Only editing a local mismatch can clear this error, never a server or recovery message.
  const mismatch = Symbol("password-mismatch");
  type FormIssue = string | typeof mismatch;
  let error = $state<FormIssue>("");
  let errorElement = $state<HTMLElement>();
  let stageHeading = $state<HTMLElement>();
  let created = $state<Account | null>(null);
  let bio = $state("");
  let selected = $state<string[]>([]);
  let checking = $state(false);
  let uncertainUsername = $state("");
  const registrationUnconfirmed = $derived(
    mode === "join" && step === 3 && uncertainUsername === username,
  );
  const registrationUnconfirmedMessage =
    "We couldn’t confirm whether your identity was created. Try signing in with the username and password you chose before trying again.";

  const privacyNo = [
    "Your real name",
    "Your email address",
    "Your phone number",
    "Your contact list",
  ];
  const privacyLimits = [
    "Public posts and replies can be copied.",
    "People can retain what you send.",
    "Connection information may be visible to the service and its infrastructure providers.",
    "Passwords cannot be recovered.",
  ];
  const formatIssue = $derived(
    username && mode === "join" && step === 1
      ? usernameIssue(username)
      : undefined,
  );
  const strength = $derived.by(() => {
    if (!password) return { level: 0, label: "Strength estimate" };
    if (Array.from(password).length < 20)
      return { level: 1, label: "Too short" };
    const points = Array.from(password.toLowerCase());
    const distinct = new Set(points).size;
    const words = new Set(
      password
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean),
    );
    if (
      distinct < 7 ||
      /(.{2,8})\1{2,}|password|123456|abcdef|qwerty|letmein/iu.test(password)
    )
      return { level: 1, label: "Easy to guess" };
    if (words.size >= 4 || (points.length >= 26 && distinct >= 14))
      return { level: 4, label: "Strong estimate" };
    return distinct >= 12
      ? { level: 3, label: "Fair estimate" }
      : { level: 2, label: "Could be stronger" };
  });

  // A marked history entry is only a route hint. Never persist a handle,
  // draft or identity, and never treat the marker as proof of a session.
  let returning = false;
  try {
    returning = history.state?.identityCreated === true;
  } catch {
    // History state may be unavailable.
  }
  const completedEntry = $derived(
    returning &&
      mode === "join" &&
      signedIn &&
      !created &&
      step === 0 &&
      !policy,
  );
  let active = true;
  onMount(() => {
    if (focusOnOpen) stageHeading?.focus();
    return () => {
      active = false;
    };
  });

  // A new step replaces the previous page in place. Native focus scrolling
  // can leave its Back control (or the heading at larger text sizes) above view.
  function arrive() {
    if (!active || !stageHeading?.isConnected) return;
    stageHeading.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  async function move(next: number) {
    step = next;
    show = false;
    showConfirmation = false;
    error = "";
    await tick();
    arrive();
  }

  async function fail(issue: FormIssue) {
    if (!active) return;
    error = issue;
    await tick();
    if (!active || !errorElement?.isConnected) return;
    errorElement.focus({ preventScroll: true });
    errorElement.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  function completed(account: Account, outcome: "signed-in" | "created") {
    if (!active) return; // A late response does not own the visitor's new route.
    password = "";
    confirmation = "";
    if (outcome === "signed-in") {
      finish(account);
      return;
    }
    try {
      history.replaceState({ ...history.state, identityCreated: true }, "");
    } catch {
      // Registration still succeeded without a history hint.
    }
    created = account;
    bio = account.bio;
    registered(account);
    void move(4);
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (registrationUnconfirmed) return;
    await submitCredentials();
  }

  async function submitCredentials() {
    if (busy) return;
    error = "";
    if (mode === "join") {
      if (step === 0 && !policy)
        return fail("Please acknowledge the privacy information to continue.");
      if (step === 1) {
        const issue = usernameIssue(username);
        if (issue) return fail(issue);
        username = username.toLowerCase();
        if (username !== chosenUsername) permanentUsername = false;
        chosenUsername = username;
      }
      if (step === 2) {
        if (Array.from(password).length < 20)
          return fail("Use at least 20 characters.");
        if (!savedPassword)
          return fail("Confirm that you’ve saved your password.");
      }
      if (step < 3) return move(step + 1);
      if (password !== confirmation) return fail(mismatch);
      if (!permanentUsername)
        return fail("Confirm that you understand your username is permanent.");
    }

    busy = true;
    try {
      if (mode === "signin") {
        await request("/auth/login", "POST", { username, password });
        const result = await request<{ account: Account | null }>("/me");
        if (!result.account)
          return await fail("This browser couldn’t keep the sign-in cookie.");
        completed(result.account, "signed-in");
      } else {
        const result = await request<{ account: Account }>(
          "/auth/register",
          "POST",
          {
            username,
            password,
            policy,
            permanentUsername,
            savedPassword,
          },
        );
        if (result.account?.username !== username) {
          throw new Error("Registration response could not be confirmed");
        }
        completed(result.account, "created");
      }
    } catch (cause) {
      if (!active) return;
      // A registration or sign-in response can be lost after the cookie is set.
      // Recover only our own session. The server owns name reservation and uniqueness.
      const interrupted =
        !(cause instanceof ApiError) ||
        cause.status >= 500 ||
        (cause.status >= 200 && cause.status < 300);
      if (mode === "join" && interrupted) uncertainUsername = username;
      if (interrupted || (cause instanceof ApiError && cause.status === 409)) {
        checking = true;
        try {
          const { account } = await request<{ account: Account | null }>("/me");
          if (account?.username === username.toLowerCase()) {
            // A matching session proves sign-in, not that this attempt created
            // the account. Do not offer blank first-run settings to a returning user.
            completed(account, "signed-in");
            return;
          }
        } catch {
          // Preserve the initial error and the user’s input.
        } finally {
          checking = false;
        }
      }
      await fail(
        registrationUnconfirmed
          ? registrationUnconfirmedMessage
          : message(cause),
      );
    } finally {
      busy = false;
    }
  }

  // These are additions only. A late guest catalog is not a read of the
  // viewer’s interests, and skipping never means replacing a saved set.
  let confirmed = $state<string[]>([]);
  let exitIssue = $state<"changed" | "offline" | null>(null);
  const bioChange = $derived(
    Boolean(bio.trim() && bio.trim() !== created?.bio),
  );
  const pending = $derived(
    selected.filter((slug) => !confirmed.includes(slug)),
  );

  function chooseInterest(slug: string) {
    if (busy || confirmed.includes(slug)) return;
    selected = selected.includes(slug)
      ? selected.filter((value) => value !== slug)
      : [...selected, slug];
  }

  function matches(account: Account | null) {
    return Boolean(
      created?.id &&
      account?.id === created.id &&
      account?.username === created.username,
    );
  }

  // Registration confirmed a new identity, not that its cookie stayed in
  // this browser. Check again before sending optional data for this identity.
  async function currentViewer() {
    const { account } = await request<{ account: Account | null }>(
      "/me",
      "GET",
      undefined,
      AbortSignal.timeout(10000),
    );
    if (!active) return;
    if (account && matches(account)) return account;
    if (account !== null && !account?.id) throw Error();
    exitIssue = "changed";
    await fail(
      account
        ? "Your sign-in changed. Return to Decognito to check your session."
        : "You’re signed out. Return to Decognito to sign in again.",
    );
  }

  async function saveBio() {
    if (!created || busy) return;
    if (!bioChange) return move(5);
    const value = bio.trim();
    busy = true;
    error = "";
    try {
      const viewer = await currentViewer();
      if (!active || !viewer) return;
      let saved = viewer;
      if (viewer.bio !== value) {
        if (viewer.bio !== created.bio) {
          return await fail(
            "Your bio changed elsewhere. Skip this step to keep it. You can edit it in Settings.",
          );
        }
        try {
          const { account } = await request<{ account: Account }>(
            "/me",
            "PUT",
            { bio: value },
            AbortSignal.timeout(10000),
          );
          if (!matches(account) || account.bio !== value) throw Error();
          saved = account;
        } catch {
          // A missing response need not mean the bio was rejected.
          if (!active) return;
          const current = await currentViewer();
          if (!active || !current) return;
          if (current.bio !== value) throw Error();
          saved = current;
        }
      }
      if (!active) return;
      created = saved;
      bio = saved.bio;
      registered(saved);
      await move(5);
    } catch {
      await fail(
        "Couldn’t confirm your bio was saved. Try again or skip this step and check in Settings.",
      );
    } finally {
      busy = false;
    }
  }

  async function enter(skip = false) {
    if (!created || busy) return;
    // Even Skip needs an actual session: a successful registration response
    // cannot prove that the browser kept the new cookie.
    let checkingExit = skip || !pending.length;
    busy = true;
    error = "";
    try {
      let viewer = await currentViewer();
      if (!viewer || !active) return;
      if (checkingExit) return finish(viewer);
      const choices = [...pending];
      const receipts = await Promise.allSettled(
        choices.map((slug) =>
          request<{ ok: boolean }>(
            `/channels/${encodeURIComponent(slug)}`,
            "PUT",
            { subscribed: true },
            AbortSignal.timeout(10000),
          ),
        ),
      );
      if (!active) return;
      confirmed = [
        ...confirmed,
        ...choices.filter((_, i) => {
          const receipt = receipts[i];
          return receipt?.status === "fulfilled" && receipt.value.ok === true;
        }),
      ];
      checkingExit = !pending.length;
      if (checkingExit) {
        // Channel receipts confirm additions, not the current sign-in.
        viewer = await currentViewer();
        if (!viewer || !active) return;
      } else {
        // Do not repeat a confirmed addition or infer a rollback. Read back
        // only choices made here, never publish another session's set.
        const { interests } = await request<{ interests: string[] }>(
          "/me/interests",
          "GET",
          undefined,
          AbortSignal.timeout(10000),
        );
        if (!active) return;
        viewer = await currentViewer();
        if (!viewer || !active) return;
        if (!Array.isArray(interests)) throw Error();
        confirmed = selected.filter(
          (slug) => confirmed.includes(slug) || interests.includes(slug),
        );
        if (pending.length) throw Error();
      }
      finish(viewer);
    } catch {
      if (!active) return;
      if (checkingExit) {
        exitIssue = "offline";
        return await fail(
          "We couldn’t check your sign-in. Try again or reload Decognito.",
        );
      }
      const savedNames = channels
        .filter((c) => confirmed.includes(c.slug))
        .map((c) => c.name);
      await fail(
        (savedNames.length ? "Saved: " + savedNames.join(", ") + ". " : "") +
          "Couldn’t confirm all your interests. Try again or skip for now. Skipping won’t undo saved choices.",
      );
    } finally {
      busy = false;
    }
  }
</script>

<main
  id="main"
  class="auth-page"
  class:privacy-intro={mode === "join" && step === 0 && !completedEntry}
  class:setup-interests={step === 5}
  tabindex="-1"
>
  <header class="auth-top">
    {#if mode === "join" && step > 0 && (step < 4 || (step === 5 && !exitIssue))}
      <button
        type="button"
        class="icon-button"
        aria-label={step === 1
          ? "Review privacy"
          : step === 5
            ? "Back to profile"
            : "Previous step"}
        disabled={busy}
        onclick={() => move(step - 1)}
      >
        <ArrowLeft size={20} />
      </button>
    {:else}
      <a
        href="/"
        target={created || completedEntry ? "_self" : undefined}
        class="wordmark"
        aria-label="Decognito home"
      >
        decognito
      </a>
    {/if}
    {#if step === 5 && !exitIssue}
      <button
        type="button"
        class="text-button setup-skip"
        disabled={busy}
        onclick={() => enter(true)}
      >
        Skip for now
      </button>
    {/if}
  </header>

  {#if completedEntry}
    <section class="auth-step">
      <h1 class="expressive" bind:this={stageHeading} tabindex="-1">
        You’re signed in.
      </h1>
      <p class="auth-lede">
        You can update your profile and interests in Settings.
      </p>
      <div class="auth-actions">
        <button
          type="button"
          class="button primary"
          onclick={() => location.replace("/")}
        >
          Enter Decognito
        </button>
      </div>
    </section>
  {:else if created}
    <section class="auth-step">
      <div class="auth-progress">Step {step} of 5</div>
      <h1 class="expressive" bind:this={stageHeading} tabindex="-1">
        {step === 4 ? "Your profile" : "Your interests"}
      </h1>
      {#if !exitIssue}
        {#if step === 4}
          <div class="identity-name">
            <Avatar name={created.username} />
            <div>
              <p class="auth-hint">Identity created</p>
              <h2>@{created.username}</h2>
            </div>
          </div>
          <div class="auth-field">
            <div class="auth-label">
              <label for="setup-bio">Bio</label>
              <span class="auth-hint">Optional</span>
            </div>
            <textarea
              id="setup-bio"
              rows="3"
              maxlength="160"
              bind:value={bio}
              readonly={busy}
              aria-describedby="bio-notice"></textarea>
            <p class="auth-hint" id="bio-notice">
              Your bio is public. {created.bio
                ? "Leave it blank to keep the bio you saved."
                : "Leave it blank to skip."}
            </p>
          </div>
        {:else if channels.length}
          <div class="auth-setup">
            <p id="setup-discovery" class="auth-lede">
              Choose channels for your Interests feed. Other people can’t see
              your choices.
            </p>
            <div
              class="chip-list"
              role="group"
              aria-label="Interests"
              aria-describedby="setup-discovery"
            >
              {#each channels as channel (channel.slug)}
                {@const chosen = selected.includes(channel.slug)}
                {@const saved = confirmed.includes(channel.slug)}
                <button
                  type="button"
                  class="chip"
                  class:selected={chosen}
                  aria-pressed={chosen}
                  aria-disabled={busy || saved}
                  onclick={() => chooseInterest(channel.slug)}
                >
                  {#if chosen}<Check size={14} aria-hidden="true" />{/if}
                  {channel.name}
                </button>
              {/each}
            </div>
          </div>
        {:else}
          <p class="auth-lede" role="status">
            Channels aren’t available yet. You can choose interests later in
            Settings.
          </p>
        {/if}
      {/if}
      {#if error}<p
          class="error"
          role="alert"
          tabindex="-1"
          bind:this={errorElement}
        >
          {error}
        </p>{/if}
      <div class="auth-actions setup-actions">
        {#if exitIssue}
          {#if exitIssue === "offline"}
            <button
              type="button"
              class="button primary"
              disabled={busy}
              onclick={() => enter(true)}
            >
              {busy ? "Checking…" : "Try again"}
            </button>
          {/if}
          <button
            type="button"
            class={exitIssue === "offline" ? "text-button" : "button primary"}
            onclick={() => location.replace("/")}
          >
            {exitIssue === "offline"
              ? "Reload Decognito"
              : "Return to Decognito"}
          </button>
        {:else if step === 4}
          <button
            type="button"
            class="button primary"
            disabled={busy}
            onclick={saveBio}
          >
            {busy ? "Saving…" : bioChange ? "Save and continue" : "Continue"}
          </button>
          {#if bioChange}
            <button
              type="button"
              class="text-button"
              disabled={busy}
              onclick={() => move(5)}
            >
              Skip for now
            </button>
          {/if}
        {:else}
          <button
            type="button"
            class="button primary"
            disabled={busy}
            onclick={() => enter()}
          >
            {busy ? "Entering…" : "Enter Decognito"}
          </button>
        {/if}
      </div>
    </section>
  {:else if mode === "join" && step === 0 && registrationClosed}
    <section class="auth-step">
      <h1 class="expressive" bind:this={stageHeading} tabindex="-1">
        New registrations are closed right now.
      </h1>
      <p class="auth-lede">Existing identities can still sign in.</p>
      <div class="auth-actions">
        <a class="button primary" href="/sign-in">Sign in</a>
        <a class="text-button" href="/discussions">Browse discussions</a>
      </div>
    </section>
  {:else}
    <form
      class="auth-step"
      class:privacy-form={mode === "join" && step === 0}
      onsubmit={submit}
    >
      {#if mode === "join" && step > 0}
        <div class="auth-progress">Step {step} of 5</div>
      {/if}
      {#if mode === "signin"}
        <h1 class="expressive" bind:this={stageHeading} tabindex="-1">
          Welcome back.
        </h1>
        <div class="auth-field">
          <label for="signin-name">Username</label>
          <div class="auth-entry">
            <span aria-hidden="true">@</span>
            <input
              id="signin-name"
              name="username"
              autocomplete="username"
              autocapitalize="none"
              spellcheck="false"
              maxlength="24"
              required
              bind:value={username}
            />
          </div>
        </div>
        <div class="auth-field">
          <label for="signin-password">Password</label>
          <div class="auth-entry">
            <input
              id="signin-password"
              name="password"
              autocomplete="current-password"
              type={show ? "text" : "password"}
              maxlength="256"
              required
              bind:value={password}
            />
            <button
              type="button"
              class="icon-button"
              aria-label={show ? "Hide password" : "Show password"}
              aria-pressed={show}
              onclick={() => (show = !show)}
            >
              {#if show}<EyeOff size={19} />{:else}<Eye size={19} />{/if}
            </button>
          </div>
        </div>
      {:else if step === 0}
        <div class="auth-intro">
          <h1 class="expressive" bind:this={stageHeading} tabindex="-1">
            A little privacy goes a long way.
          </h1>
          <p class="auth-lede">
            Decognito gives you a place to communicate without requiring your
            real-world identity. But privacy also depends on what you choose to
            share.
          </p>
        </div>
        <div class="privacy-groups">
          <section>
            <h2>We don’t require:</h2>
            <ul>
              {#each privacyNo as item (item)}<li>
                  <Check size={16} />
                  {item}
                </li>{/each}
            </ul>
          </section>
          <section>
            <h2>Keep in mind:</h2>
            <ul class="privacy-limits">
              {#each privacyLimits as item (item)}<li>{item}</li>{/each}
            </ul>
          </section>
        </div>
        <div class="auth-callout">
          <strong>Keep your identities separate.</strong>
          <p>
            Using your usual username or sharing identifying details can make it
            easier for people to recognize you.
          </p>
        </div>
        <nav class="policy-links" aria-label="Decognito policies">
          <a href="/privacy" target="_blank" rel="noopener">Privacy policy</a>
          <a href="/terms" target="_blank" rel="noopener">Terms</a>
          <a href="/rules" target="_blank" rel="noopener">
            Community principles
          </a>
        </nav>
        <label class="check">
          <input type="checkbox" bind:checked={policy} required /> I’m 18 or older
          and I’ve read and understood the information above.
        </label>
      {:else if step === 1}
        <div class="auth-intro">
          <h1 class="expressive" bind:this={stageHeading} tabindex="-1">
            Who are you?<span>Actually, don’t tell us.</span>
          </h1>
          <p class="auth-lede">
            Choose a username you don’t use anywhere else. It’s how people will
            know you here.
          </p>
        </div>
        <div class="auth-field">
          <label for="join-name">Username</label>
          <div class="auth-entry">
            <span aria-hidden="true">@</span>
            <input
              id="join-name"
              name="username"
              type="text"
              autocomplete="username"
              autocapitalize="none"
              spellcheck="false"
              maxlength="24"
              required
              bind:value={username}
              oninput={() => (error = "")}
              aria-describedby="join-name-rules join-name-status"
              aria-invalid={Boolean(formatIssue)}
            />
          </div>
          <p class="auth-hint" id="join-name-rules">
            3–24 letters, numbers or single hyphens. We’ll save it in lowercase.
          </p>
          <p
            class="auth-hint"
            class:error={Boolean(formatIssue)}
            hidden={Boolean(error) && error === formatIssue}
            id="join-name-status"
            aria-live="polite"
          >
            {formatIssue ||
              "We’ll check availability when you create your identity."}
          </p>
        </div>
        <p class="auth-note">
          <Info size={17} /><span>Your username can’t be changed later.</span>
        </p>
      {:else if step === 2}
        <div class="auth-intro">
          <h1 class="expressive" bind:this={stageHeading} tabindex="-1">
            Got a pen?
          </h1>
          <p class="auth-lede">
            Your password is your way back into Decognito. If you lose it, we
            can’t recover your account.
          </p>
          <input
            type="text"
            name="username"
            autocomplete="username"
            value={username}
            hidden
          />
        </div>
        <div class="auth-field">
          <div class="auth-label">
            <label for="new-password">Create a password</label>
            <span class="auth-hint" id="password-rule">
              20 characters minimum
            </span>
          </div>
          <div class="auth-entry">
            <input
              id="new-password"
              name="new-password"
              type={show ? "text" : "password"}
              autocomplete="new-password"
              maxlength="256"
              required
              bind:value={password}
              oninput={() => {
                savedPassword = false;
              }}
              aria-describedby="password-rule password-advice password-strength"
            />
            <button
              type="button"
              class="icon-button"
              aria-label={show ? "Hide password" : "Show password"}
              aria-pressed={show}
              onclick={() => (show = !show)}
            >
              {#if show}<EyeOff size={18} />{:else}<Eye size={18} />{/if}
            </button>
          </div>
          <div class="auth-strength auth-hint">
            <meter
              aria-label="Local password strength estimate"
              min="0"
              max="4"
              value={strength.level}
            ></meter>
            <span id="password-strength" aria-live="polite">
              {strength.label}
            </span>
          </div>
          <p class="auth-hint" id="password-advice">
            Try a long passphrase you don’t use elsewhere.
          </p>
        </div>
        <div class="auth-note">
          <ShieldCheck size={20} />
          <div>
            <strong>Keep it somewhere safe.</strong>
            <p class="auth-hint">We recommend using a password manager.</p>
          </div>
        </div>
        <label class="check">
          <input type="checkbox" bind:checked={savedPassword} required /> I’ve saved
          my password and understand that Decognito cannot recover it for me.
        </label>
      {:else}
        <div class="auth-intro">
          <h1 class="expressive" bind:this={stageHeading} tabindex="-1">
            Once more.
          </h1>
          <p class="auth-lede">
            Let’s make sure you’ve got your password right.
          </p>
        </div>
        <input
          type="text"
          name="username"
          autocomplete="username"
          value={username}
          hidden
        />
        <div class="auth-field">
          <label for="confirm-password">Confirm your password</label>
          {#if error === mismatch}
            <p
              class="error"
              id="confirmation-error"
              role="alert"
              tabindex="-1"
              bind:this={errorElement}
            >
              The passwords don’t match.
            </p>
          {/if}
          <div class="auth-entry">
            <input
              id="confirm-password"
              name="confirm-password"
              type={showConfirmation ? "text" : "password"}
              autocomplete="new-password"
              maxlength="256"
              required
              bind:value={confirmation}
              aria-invalid={error === mismatch}
              aria-describedby={error === mismatch
                ? "confirmation-error"
                : undefined}
              oninput={() => {
                if (error === mismatch) error = "";
              }}
            />
            <button
              type="button"
              class="icon-button"
              aria-label={showConfirmation
                ? "Hide password confirmation"
                : "Show password confirmation"}
              aria-pressed={showConfirmation}
              onclick={() => (showConfirmation = !showConfirmation)}
            >
              {#if showConfirmation}<EyeOff size={18} />{:else}<Eye
                  size={18}
                />{/if}
            </button>
          </div>
        </div>
        <div class="identity-review">
          <div class="identity-name">
            <Avatar name={username} />
            <div>
              <p class="auth-hint">Permanent username</p>
              <h2 id="confirmation-name">@{username}</h2>
            </div>
          </div>
          <p class="auth-hint">
            This username is yours for as long as your account exists. It can’t
            be changed or reassigned.
          </p>
        </div>
        <label class="check">
          <input
            type="checkbox"
            bind:checked={permanentUsername}
            aria-describedby="confirmation-name"
            required
          /> I understand my username is permanent.
        </label>
      {/if}

      {#if error && error !== mismatch}<p
          class="error"
          role="alert"
          tabindex="-1"
          bind:this={errorElement}
        >
          {error}
        </p>{:else if registrationUnconfirmed && !busy}
        <p class="error" role="status">{registrationUnconfirmedMessage}</p>
      {/if}
      {#if registrationUnconfirmed}
        <div class="auth-actions">
          {#if !busy}
            <a class="button primary" href="/sign-in">Try signing in</a>
          {/if}
          <button
            type="button"
            class="button subtle"
            disabled={busy}
            onclick={submitCredentials}
          >
            {checking
              ? "Checking your session…"
              : busy
                ? "Trying again…"
                : "Retry creating identity"}
          </button>
        </div>
      {:else}
        <div class="auth-actions">
          <button class="button primary" disabled={busy}>
            {#if busy}
              {checking
                ? "Checking your session…"
                : mode === "signin"
                  ? "Signing in…"
                  : "Creating your identity…"}
            {:else if mode === "signin"}Sign in
            {:else if step === 3}Create identity
            {:else}Continue {#if step > 0}<ArrowRight size={17} />{/if}
            {/if}
          </button>
        </div>
      {/if}
      {#if mode === "signin"}
        <p class="auth-switch">
          New to Decognito? <a href="/join">Create an identity</a>
        </p>
      {:else if step <= 1}
        <p class="auth-switch">
          Already have an identity? <a href="/sign-in">Sign in</a>
        </p>
      {/if}
    </form>
  {/if}
</main>
