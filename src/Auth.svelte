<script lang="ts">
  import {
    ArrowLeft,
    ArrowRight,
    Copy,
    Eye,
    EyeOff,
    Shuffle,
  } from "@lucide/svelte";
  import { message, request } from "./api";
  import { usernamePattern, type Account, type Channel } from "./model";

  let {
    mode,
    channels,
    registered,
    finish,
    switchMode,
  }: {
    mode: "join" | "signin";
    channels: Channel[];
    registered: (account: Account) => void;
    finish: (account: Account) => void;
    switchMode: (mode: "join" | "signin") => void;
  } = $props();

  let step = $state(0);
  let username = $state("");
  let password = $state("");
  let confirmation = $state("");
  let policy = $state(false);
  let permanentUsername = $state(false);
  let savedPassword = $state(false);
  let show = $state(false);
  let busy = $state(false);
  let error = $state("");
  let notice = $state("");
  let bio = $state("");
  let selected = $state<string[]>([]);
  let created = $state<Account | null>(null);
  const stages = [
    "Before you begin",
    "Pick a name",
    "Protect your identity",
    "One last check",
    "Make it yours",
    "What are you into?",
  ];

  function draw(max: number) {
    const range = 2 ** 32;
    const ceiling = range - (range % max);
    const bytes = new Uint32Array(1);
    do {
      crypto.getRandomValues(bytes);
    } while (bytes[0]! >= ceiling);
    return bytes[0]! % max;
  }

  function generate() {
    const groups = [
      "ABCDEFGHJKLMNPQRSTUVWXYZ",
      "abcdefghijkmnopqrstuvwxyz",
      "23456789",
      "!@#$%&*+-?",
    ];
    const all = groups.join("");
    const chars = groups.flatMap((group) =>
      Array.from({ length: 3 }, () => group[draw(group.length)]!),
    );
    while (chars.length < 28) chars.push(all[draw(all.length)]!);
    for (let index = chars.length - 1; index > 0; index--) {
      const other = draw(index + 1);
      [chars[index], chars[other]] = [chars[other]!, chars[index]!];
    }
    password = chars.join("");
    savedPassword = false;
    show = true;
    notice = "Password generated on this device.";
    error = "";
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(password);
      notice = "Copied. Save it in your password manager.";
    } catch {
      notice = "Clipboard unavailable. Select the password to copy it.";
    }
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    error = "";
    notice = "";
    if (mode === "join") {
      if (step === 0 && !policy) return;
      if (step === 1) {
        username = username.trim().toLowerCase();
        if (!usernamePattern.test(username)) {
          error =
            "Use 3 to 24 characters. Start with a letter, then use letters, digits or underscores.";
          return;
        }
        if (!permanentUsername) return;
      }
      if (step === 2) {
        if (
          Array.from(password).length < 20 ||
          (password.match(/\p{Lu}/gu)?.length ?? 0) < 3 ||
          (password.match(/\p{Ll}/gu)?.length ?? 0) < 3 ||
          (password.match(/[0-9]/g)?.length ?? 0) < 3 ||
          (password.match(/[\p{P}\p{S}]/gu)?.length ?? 0) < 2
        ) {
          error =
            "Use at least 20 characters, including three uppercase letters, three lowercase letters, three digits and two symbols.";
          return;
        }
        if (!savedPassword) return;
        confirmation = "";
      }
      if (step < 3) {
        step++;
        show = false;
        return;
      }
      if (step === 3 && password !== confirmation) {
        error = "The passwords don’t match.";
        return;
      }
    }
    busy = true;
    try {
      if (mode === "signin") {
        await request("/auth/login", "POST", { username, password });
        const result = await request<{ account: Account | null }>("/me");
        if (!result.account) {
          error = "This browser couldn’t keep the sign-in cookie.";
          return;
        }
        password = "";
        finish(result.account);
      } else if (step === 3) {
        const result = await request<{ account: Account }>(
          "/auth/register",
          "POST",
          { username, password, policy, permanentUsername, savedPassword },
        );
        created = result.account;
        registered(result.account);
        password = "";
        confirmation = "";
        step = 4;
      } else if (step === 4 && created) {
        const result = await request<{ account: Account }>("/me", "PUT", {
          bio,
        });
        created = result.account;
        step = 5;
      } else if (step === 5 && created) {
        await Promise.all(
          selected.map((slug) =>
            request(`/channels/${slug}`, "PUT", { subscribed: true }),
          ),
        );
        finish(created);
      }
    } catch (cause) {
      error = message(cause);
    } finally {
      busy = false;
    }
  }
</script>

<form class="dialog-body stack" onsubmit={submit}>
  {#if mode === "join"}
    <div aria-live="polite">
      <p class="eyebrow">Step {step + 1} of {stages.length}</p>
      <h3>{stages[step]}</h3>
    </div>
    {#if step === 0}
      <p>
        One username and one password. We don’t ask for your email, phone
        number, or real name.
      </p>
      <ul class="policy-list">
        <li>
          Decognito is for adults 18 and over. Take responsibility for what you
          share and respect others’ boundaries.
        </li>
        <li>
          Your public posts and profile can be copied or indexed by anyone. A
          pseudonym helps, but your own words can identify you.
        </li>
        <li>
          Your name is permanent. If you lose your password, we can’t get your
          account back.
        </li>
        <li>
          Private messaging is unavailable here. When available, message history
          will live on devices and could be lost if you clear site data or lose
          your device.
        </li>
        <li>
          Use the report option for serious abuse. You can block an identity
          from their profile.
        </li>
      </ul>
      <nav class="policy-links" aria-label="Decognito policies">
        <a href="/privacy" target="_blank" rel="noopener">Privacy</a>
        <a href="/rules" target="_blank" rel="noopener">Community principles</a>
        <a href="/security" target="_blank" rel="noopener">Security</a>
      </nav>
      <label class="check">
        <input type="checkbox" bind:checked={policy} required />
        <span>I’m 18 or older and I understand how this works.</span>
      </label>
    {:else if step === 1}
      <p>
        Pick a name that belongs here. We recommend using something different
        from your real name and usernames you use elsewhere.
      </p>
      <label>
        Username <input
          autocomplete="username"
          autocapitalize="none"
          spellcheck="false"
          required
          minlength="3"
          maxlength="24"
          bind:value={username}
        />
      </label>
      <small>
        3 to 24 characters. Start with a letter. Letters, numbers and
        underscores are welcome.
      </small>
      <label class="check">
        <input type="checkbox" bind:checked={permanentUsername} required />
        <span>I know I can’t change this username once I join.</span>
      </label>
    {:else if step === 2}
      <p>
        Got a pen? Better yet, use a password manager. We don’t have a magic
        button for lost passwords.
      </p>
      <label>
        Password <input
          autocomplete="new-password"
          type={show ? "text" : "password"}
          maxlength="256"
          required
          bind:value={password}
          oninput={() => {
            savedPassword = false;
          }}
        />
      </label>
      <div class="button-row">
        <button class="button subtle" type="button" onclick={generate}>
          <Shuffle size={15} /> Generate
        </button>
        <button
          class="button subtle"
          type="button"
          onclick={() => (show = !show)}
        >
          {#if show}<EyeOff size={15} /> Hide{:else}<Eye size={15} /> Show{/if}
        </button>
        {#if password}<button
            class="button subtle"
            type="button"
            onclick={copy}
          >
            <Copy size={15} /> Copy
          </button>{/if}
      </div>
      <small>
        At least 20 characters, with 3 uppercase letters, 3 lowercase letters, 3
        numbers and 2 symbols. Use a unique password.
      </small>
      <label class="check">
        <input type="checkbox" bind:checked={savedPassword} required /><span>
          I’ve saved my password safely. Decognito can’t recover it. Anyone who
          gets it may be able to use my account.
        </span>
      </label>
    {:else if step === 3}
      <p>
        You’ll join as <strong>@{username}</strong>. Go back if you’d like to
        change it.
      </p>
      <label>
        Enter your password again <input
          autocomplete="new-password"
          type="password"
          required
          maxlength="256"
          bind:value={confirmation}
        />
      </label>
    {:else if step === 4}
      <p>
        You’re in, @{username}. You can add a short bio now or come back to it
        later. Your bio is public.
      </p>
      <label>
        Bio <textarea maxlength="160" rows="3" bind:value={bio}></textarea>
      </label>
    {:else}
      <p>
        Pick a few channels to shape your feed. Your choices are private and you
        can change them anytime.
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
    {/if}
  {:else}
    <p>Welcome back.</p>
    <label>
      Username <input
        autocomplete="username"
        autocapitalize="none"
        spellcheck="false"
        required
        maxlength="24"
        bind:value={username}
      />
    </label>
    <label>
      Password <input
        autocomplete="current-password"
        type={show ? "text" : "password"}
        required
        maxlength="256"
        bind:value={password}
      />
    </label>
    <label class="check">
      <input type="checkbox" bind:checked={show} /> Show password
    </label>
  {/if}

  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if notice}<p class="muted" role="status">{notice}</p>{/if}
  <div class="button-row split">
    {#if mode === "join" && step > 0 && step < 4}
      <button
        type="button"
        class="button subtle"
        onclick={() => {
          step--;
          error = "";
        }}
      >
        <ArrowLeft size={16} /> Back
      </button>
    {:else if mode === "join" && step === 4}
      <button
        type="button"
        class="button subtle"
        disabled={busy}
        onclick={() => {
          step = 5;
          error = "";
        }}
      >
        Skip
      </button>
    {:else if mode === "join" && step === 5}
      <button
        type="button"
        class="button subtle"
        disabled={busy}
        onclick={() => {
          if (created) finish(created);
        }}
      >
        Skip
      </button>
    {:else}
      <button
        type="button"
        class="button subtle"
        onclick={() => switchMode(mode === "join" ? "signin" : "join")}
      >
        {mode === "join" ? "Sign in instead" : "Create an identity"}
      </button>
    {/if}
    <button class="button primary" disabled={busy}>
      {busy
        ? "One moment…"
        : mode === "signin"
          ? "Sign in"
          : step === 3
            ? "Create identity"
            : step === 5
              ? "Enter Decognito"
              : "Continue"}
      <ArrowRight size={16} />
    </button>
  </div>
</form>
