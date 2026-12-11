<script lang="ts">
  import { onMount, tick } from "svelte";
  import { request } from "./api";

  type State =
    | { phase: "loading" }
    | { phase: "ready"; hidden: boolean }
    | { phase: "saving"; hidden: boolean }
    | { phase: "unavailable"; writeUnconfirmed: boolean };

  const endpoint = "/me/profile-privacy";
  let privacy = $state<State>({ phase: "loading" });
  let report = $state("");
  let checking = $state(false);
  let control = $state<HTMLInputElement>();
  let recovery = $state<HTMLButtonElement>();
  let current: AbortController | undefined;
  let alive = false;

  onMount(() => {
    alive = true;
    void load();
    return () => {
      alive = false;
      current?.abort();
    };
  });

  async function load(moveFocus = false) {
    if (!alive || current) return;
    const operation = new AbortController();
    current = operation;
    if (!moveFocus) privacy = { phase: "loading" };
    checking = moveFocus;
    report = moveFocus ? "Checking your profile score setting…" : "";
    try {
      const { hideScore } = await request<{ hideScore?: unknown }>(
        endpoint,
        "GET",
        undefined,
        operation.signal,
      );
      if (operation.signal.aborted) return;
      if (typeof hideScore !== "boolean")
        throw new Error("Unconfirmed profile setting");
      const hadFocus = moveFocus && document.activeElement === recovery;
      privacy = { phase: "ready", hidden: hideScore };
      report = "";
      await tick();
      if (
        hadFocus &&
        !operation.signal.aborted &&
        document.activeElement === document.body
      )
        control?.focus({ preventScroll: true });
    } catch {
      if (operation.signal.aborted) return;
      const writeUnconfirmed =
        privacy.phase === "unavailable" && privacy.writeUnconfirmed;
      privacy = { phase: "unavailable", writeUnconfirmed };
      if (moveFocus) report = "Still couldn’t load your profile score setting.";
    } finally {
      if (current === operation) {
        checking = false;
        current = undefined;
      }
    }
  }

  async function update(checkbox: HTMLInputElement) {
    if (privacy.phase !== "ready" || current) {
      if (privacy.phase === "saving") checkbox.checked = privacy.hidden;
      return;
    }
    const hidden = privacy.hidden;
    const desired = checkbox.checked;
    checkbox.checked = hidden;
    if (hidden === desired || !alive) return;
    const operation = new AbortController();
    current = operation;
    privacy = { phase: "saving", hidden };
    report = "Saving your profile score setting…";
    try {
      const { hideScore } = await request<{ hideScore?: unknown }>(
        endpoint,
        "PUT",
        { hideScore: desired },
        operation.signal,
      );
      if (operation.signal.aborted) return;
      if (hideScore !== desired) throw new Error("Unconfirmed profile setting");
      privacy = { phase: "ready", hidden: desired };
      report = desired
        ? "Your profile score is hidden."
        : "Your profile score is visible.";
    } catch {
      if (operation.signal.aborted) return;
      const hadFocus = document.activeElement === control;
      report = "";
      privacy = { phase: "unavailable", writeUnconfirmed: true };
      await tick();
      if (
        hadFocus &&
        !operation.signal.aborted &&
        document.activeElement === document.body
      )
        recovery?.focus({ preventScroll: true });
    } finally {
      if (current === operation) current = undefined;
    }
  }
</script>

<section class="panel stack" aria-labelledby="profile-score-privacy-heading">
  <h2 id="profile-score-privacy-heading">Profile score</h2>
  <p class="muted" id="profile-score-privacy-note">
    This controls whether people can see the score on your profile and in
    discovery. It does not change your public posts or their scores.
  </p>
  {#if privacy.phase === "loading"}
    <p class="muted" role="status">Loading your profile score setting…</p>
  {:else if privacy.phase === "unavailable"}
    <p class="error" role="alert">
      {privacy.writeUnconfirmed
        ? "Couldn’t confirm whether your setting was saved. Check it before changing it again."
        : "Couldn’t load your profile score setting."}
    </p>
    <button
      class="button subtle align-left"
      type="button"
      bind:this={recovery}
      aria-disabled={checking ? "true" : undefined}
      onclick={() => void load(true)}
    >
      Check profile score setting
    </button>
  {:else}
    <label class="check score-toggle">
      <input
        bind:this={control}
        type="checkbox"
        checked={privacy.hidden}
        aria-disabled={privacy.phase === "saving" ? "true" : undefined}
        aria-describedby="profile-score-privacy-note"
        onchange={(event) => void update(event.currentTarget)}
      />
      Hide my profile score
    </label>
  {/if}
  <p role="status" class={report ? "muted" : "sr-only"}>{report}</p>
</section>

<style>
  .score-toggle {
    min-block-size: 44px;
    align-content: center;
  }
</style>
