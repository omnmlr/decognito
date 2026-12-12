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
    focusOnOpen,
    channels,
    registered,
    finish,
  }: {
    mode: "join" | "signin";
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
  let editingSetup = $state(false);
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
    created = account;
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

  async function saveSetup(event: SubmitEvent) {
    event.preventDefault();
    if (busy || !created) return;
    busy = true;
    error = "";
    try {
      const result = await request<{ account: Account }>("/me", "PUT", { bio });
      created = result.account;
      registered(result.account);
      await Promise.all(
        selected.map((slug) =>
          request(`/channels/${slug}`, "PUT", { subscribed: true }),
        ),
      );
      finish(result.account);
    } catch (cause) {
      await fail(message(cause));
    } finally {
      busy = false;
    }
  }
</script>

<main
  id="main"
  class="auth-page"
  class:privacy-intro={mode === "join" && step === 0}
  tabindex="-1"
>
  <header class="auth-top">
    {#if mode === "join" && step > 0 && step < 4}
      <button
        type="button"
        class="icon-button"
        aria-label={step === 1 ? "Review privacy" : "Previous step"}
        disabled={busy}
        onclick={() => move(step - 1)}
      >
        <ArrowLeft size={20} />
      </button>
    {:else}
      <a href="/" class="wordmark" aria-label="Decognito home">decognito</a>
    {/if}
  </header>

  {#if created}
    <section class="auth-step">
      <h1 class="expressive" bind:this={stageHeading} tabindex="-1">
        {editingSetup ? "Your profile" : "You’re in!"}
      </h1>
      {#if !editingSetup}
        <div class="identity-name">
          <Avatar name={created.username} />
          <h2>@{created.username}</h2>
        </div>
        <div class="auth-actions">
          <button
            type="button"
            class="button primary"
            onclick={() => created && finish(created)}
          >
            Continue to Home
          </button>
          <button
            type="button"
            class="button subtle"
            onclick={async () => {
              editingSetup = true;
              await tick();
              arrive();
            }}
          >
            Set up your profile
          </button>
        </div>
      {:else}
        <form class="auth-setup" onsubmit={saveSetup}>
          <div class="auth-field">
            <label>
              Bio <textarea rows="3" maxlength="160" bind:value={bio}
              ></textarea>
            </label>
            <p class="auth-hint">Your bio is public. You can add it later.</p>
          </div>
          {#if channels.length}
            <fieldset class="stack">
              <legend>Interests</legend>
              <p class="muted">
                Your interests help you find discussions. Other people can’t see
                the interests you select here.
              </p>
              <div class="chip-list">
                {#each channels as channel (channel.slug)}
                  <button
                    type="button"
                    class="chip"
                    class:selected={selected.includes(channel.slug)}
                    aria-pressed={selected.includes(channel.slug)}
                    onclick={() =>
                      (selected = selected.includes(channel.slug)
                        ? selected.filter((slug) => slug !== channel.slug)
                        : [...selected, channel.slug])}
                  >
                    {channel.name}
                  </button>
                {/each}
              </div>
            </fieldset>
          {/if}
          {#if error}<p
              class="error"
              role="alert"
              tabindex="-1"
              bind:this={errorElement}
            >
              {error}
            </p>{/if}
          <div class="auth-actions">
            <button class="button primary" disabled={busy}>
              {busy ? "Saving…" : "Save and continue"}
            </button>
            <button
              type="button"
              class="button subtle"
              disabled={busy}
              onclick={() => created && finish(created)}
            >
              Skip for now
            </button>
          </div>
        </form>
      {/if}
    </section>
  {:else}
    <form
      class="auth-step"
      class:privacy-form={mode === "join" && step === 0}
      onsubmit={submit}
    >
      {#if mode === "join" && step > 0}
        <div class="auth-progress">Step {step} of 3</div>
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
