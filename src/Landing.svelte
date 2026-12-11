<script lang="ts">
  const reassurance = "No email. No phone number. No real name required.";
</script>

<main class="landing" id="main" tabindex="-1">
  <a href="/" class="wordmark landing-brand" aria-label="Decognito home">
    decognito
  </a>
  <section class="landing-hero" aria-labelledby="landing-title">
    <h1 id="landing-title" class="expressive">
      Who are you?
      <span>Actually, don’t tell us.</span>
    </h1>
    <p class="landing-lede">
      Meet interesting people, connect with friends and speak your mind without
      sharing your real-world identity.
    </p>
    <a href="/join" class="button signature">
      <span aria-hidden="true">[</span> Go decognito
      <span aria-hidden="true">]</span>
    </a>
    <p class="landing-reassurance">
      {reassurance}
    </p>
    <p class="landing-signin">
      Already have an identity? <a href="/sign-in">Sign in</a>
    </p>
  </section>
  <nav class="landing-footer" aria-label="About Decognito">
    <a href="/privacy">Privacy</a>
    <a href="/terms">Terms</a>
    <a href="/rules">Community principles</a>
    <a href="/support">Support us</a>
    <a href="/discussions">Public discussions</a>
  </nav>
</main>
