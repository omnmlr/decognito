<script lang="ts">
  let {
    showCog,
    pending,
    registrationClosed,
  }: {
    showCog: boolean;
    pending: boolean;
    registrationClosed: boolean;
  } = $props();

  const reassurance = "No email. No phone number. No real name required.";
</script>

<main class="landing" id="main" tabindex="-1">
  <a
    href="/"
    class="wordmark landing-brand"
    class:cog-lockup={showCog || pending}
    class:cog-asset={showCog}
    aria-label="Decognito home"
  >
    decognito
  </a>
  {#if pending}
    <p class="landing-hero loading" role="status">Checking your session…</p>
  {:else}
    <section class="landing-hero" aria-labelledby="landing-title">
      <h1 id="landing-title" class="expressive">
        Who are you?
        <span>Actually, don’t tell us.</span>
      </h1>
      <p class="landing-lede">
        {registrationClosed
          ? "Read public discussions without an account."
          : "Join public discussions under a name of your own."}
      </p>
      <a
        href={registrationClosed ? "/discussions" : "/join"}
        class="button signature"
      >
        <span aria-hidden="true">[</span>
        {registrationClosed ? "Browse discussions" : "Go decognito"}
        <span aria-hidden="true">]</span>
      </a>
      <p class="landing-reassurance">
        {registrationClosed
          ? "New registrations are closed right now."
          : reassurance}
      </p>
      <p class="landing-signin">
        Already have an identity? <a href="/sign-in">Sign in</a>
      </p>
    </section>
  {/if}
  <nav class="landing-footer" aria-label="About Decognito">
    <a href="/privacy">Privacy</a>
    <a href="/terms">Terms</a>
    <a href="/rules">Community principles</a>
    <a href="/support">Support us</a>
    <a href="/discussions">Public discussions</a>
  </nav>
</main>

<style>
  .cog-lockup {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }

  .cog-lockup::before {
    content: "";
    flex: none;
    inline-size: 20px;
    block-size: 20px;
  }

  .cog-asset::before {
    background: url("/brand/cog-dark.svg") center / contain no-repeat;
    transform: translateY(1px);
  }

  :global(:root[data-theme="light"]) .cog-asset::before {
    background-image: url("/brand/cog-light.svg");
  }

  @media (prefers-color-scheme: light) {
    :global(:root[data-theme="system"]) .cog-asset::before {
      background-image: url("/brand/cog-light.svg");
    }
  }

  @media (forced-colors: active) {
    .cog-lockup::before,
    :global(:root[data-theme]) .cog-asset::before {
      display: none;
      background-image: none;
    }
  }
</style>
