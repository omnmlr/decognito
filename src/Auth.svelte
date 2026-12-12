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
  let error = $state("");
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

  async function move(next: number) {
    step = next;
    show = false;
    showConfirmation = false;
    error = "";
    await tick();
    stageHeading?.focus();
  }

  async function fail(text: string) {
    if (!active) return;
    error = text;
    await tick();
    if (active) errorElement?.focus();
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
      if (password !== confirmation) return fail("The passwords don’t match.");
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
      <span>{step} of 3</span>
    {:else}
      <a href="/" class="wordmark" aria-label="Decognito home">decognito</a>
    {/if}
  </header>

  {#if created}
    <section class="auth-step stack">
      <h1 class="expressive" bind:this={stageHeading} tabindex="-1">
        You’re in!
      </h1>
      <p>A name of your own. See what’s happening.</p>
      {#if !editingSetup}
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
          onclick={() => (editingSetup = true)}
        >
          Set up your profile
        </button>
      {:else}
        <form class="stack" onsubmit={saveSetup}>
          <label>
            Bio <textarea rows="3" maxlength="160" bind:value={bio}></textarea>
          </label>
          <p class="muted">Your bio is public. You can add it later.</p>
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
        </form>
      {/if}
    </section>
  {:else}
    <form
      class="auth-step stack"
      class:privacy-form={mode === "join" && step === 0}
      onsubmit={submit}
    >
      {#if mode === "signin"}
        <h1 class="expressive" bind:this={stageHeading} tabindex="-1">
          Welcome back.
        </h1>
        <label>
          Username <input
            name="username"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            maxlength="24"
            required
            bind:value={username}
          />
        </label>
        <label>
          Password <input
            name="password"
            autocomplete="current-password"
            type={show ? "text" : "password"}
            maxlength="256"
            required
            bind:value={password}
          />
        </label>
        <label class="check">
          <input type="checkbox" bind:checked={show} /> Show password
        </label>
      {:else if step === 0}
        <div class="privacy-heading">
          <EyeOff size={29} />
          <h1 bind:this={stageHeading} tabindex="-1">
            A little privacy goes a long way.
          </h1>
        </div>
        <p class="auth-lede">
          Decognito gives you a place to communicate without requiring your
          real-world identity. But privacy also depends on what you choose to
          share.
        </p>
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
            <ul>
              {#each privacyLimits as item (item)}<li>
                  <Info size={16} />
                  {item}
                </li>{/each}
            </ul>
          </section>
        </div>
        <div class="auth-callout stack">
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
        <h1 class="expressive" bind:this={stageHeading} tabindex="-1">
          Who are you?<span>Actually, don’t tell us.</span>
        </h1>
        <p class="auth-lede">
          Pick a name that belongs to this part of your life. Preferably one you
          don’t use anywhere else.
        </p>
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
            placeholder="Choose a username"
          />
        </div>
        <p class="auth-hint" id="join-name-rules">
          3–24 characters. Letters, numbers and hyphens.
        </p>
        <p class="auth-hint" id="join-name-status" aria-live="polite">
          {formatIssue ||
            "We’ll check availability when you create your identity."}
        </p>
        <p class="auth-callout">
          <Info size={16} /><span>
            Choose carefully. Your username can’t be changed later.
          </span>
        </p>
      {:else if step === 2}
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
        <label for="new-password">Create a password</label>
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
            aria-describedby="password-advice password-strength"
            placeholder="Enter a password or passphrase"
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
        <meter
          aria-label="Local password strength estimate"
          min="0"
          max="4"
          value={strength.level}
        ></meter>
        <div class="auth-strength auth-hint">
          <span id="password-strength" aria-live="polite">
            {strength.label}
          </span><span>20 characters minimum</span>
        </div>
        <p class="auth-hint" id="password-advice">
          A long passphrase works too. Avoid using passwords you use elsewhere.
        </p>
        <div class="auth-divider auth-safe">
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
        <h1 class="expressive" bind:this={stageHeading} tabindex="-1">
          Once more.
        </h1>
        <p class="auth-lede">Let’s make sure you’ve got your password right.</p>
        <input
          type="text"
          name="username"
          autocomplete="username"
          value={username}
          hidden
        />
        <label for="confirm-password">Confirm your password</label>
        <div class="auth-entry">
          <input
            id="confirm-password"
            name="confirm-password"
            type={showConfirmation ? "text" : "password"}
            autocomplete="new-password"
            maxlength="256"
            required
            bind:value={confirmation}
            placeholder="Enter your password again"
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
        <div class="auth-divider stack">
          <p class="auth-hint">Your new identity</p>
          <h2>@{username}</h2>
          <p class="auth-hint">
            This username is yours for as long as your account exists. It can’t
            be changed or reassigned.
          </p>
          <label class="check">
            <input type="checkbox" bind:checked={permanentUsername} required /> I
            understand my username is permanent.
          </label>
        </div>
      {/if}

      {#if error}<p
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
        <div
          class="auth-actions"
          class:confirmation={mode === "join" && step === 3}
        >
          <button
            class="button"
            class:primary={mode === "signin" || step === 1 || step === 2}
            class:subtle={mode === "join" && step === 0}
            class:signature={mode === "join" && step === 3}
            disabled={busy}
          >
            {#if busy}
              {checking
                ? "Checking your session…"
                : mode === "signin"
                  ? "Signing in…"
                  : "Creating your identity…"}
            {:else if mode === "signin"}Sign in
            {:else if step === 3}<span aria-hidden="true">[</span> Go decognito
              <span aria-hidden="true">]</span>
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
