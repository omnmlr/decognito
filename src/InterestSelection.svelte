<script lang="ts">
  import { onDestroy } from "svelte";
  import { ApiError, message, request } from "./api";

  let { changed }: { changed: () => void } = $props();
  type Phase =
    | "idle"
    | "loading"
    | "unavailable"
    | "ready"
    | "saving"
    | "checking"
    | "unknown";
  let phase = $state<Phase>("idle");
  let channels = $state<{ slug: string; name: string }[]>([]);
  let saved = $state<string[]>([]);
  let draft = $state<string[]>([]);
  let notice = $state("");
  let error = $state("");
  const controller = new AbortController();
  const { signal } = controller;
  onDestroy(() => controller.abort());

  function same(left: string[], right: string[]) {
    return (
      left.length === right.length && left.every((slug) => right.includes(slug))
    );
  }
  function selection(payload: unknown, options = channels): string[] {
    if (!payload || typeof payload !== "object" || !("interests" in payload))
      throw Error();
    const values = payload.interests;
    if (
      !Array.isArray(values) ||
      values.length > 24 ||
      new Set(values).size !== values.length ||
      !values.every((slug) => options.some((channel) => channel.slug === slug))
    )
      throw Error();
    return [...values].sort();
  }

  async function load() {
    if (phase !== "idle" && phase !== "unavailable") return;
    phase = "loading";
    error = "";
    try {
      const [catalog, own] = await Promise.all([
        request<{ channels: { slug: string; name: string }[] }>(
          "/channels",
          "GET",
          undefined,
          signal,
        ),
        request<unknown>("/me/interests", "GET", undefined, signal),
      ]);
      if (signal.aborted) return;
      if (
        !Array.isArray(catalog.channels) ||
        !catalog.channels.length ||
        !catalog.channels.every(
          (c) =>
            c &&
            typeof c.slug === "string" &&
            typeof c.name === "string" &&
            c.name.trim(),
        ) ||
        new Set(catalog.channels.map((c) => c.slug)).size !==
          catalog.channels.length
      )
        throw Error();
      saved = selection(own, catalog.channels);
      draft = [...saved];
      channels = catalog.channels;
      phase = "ready";
    } catch {
      if (signal.aborted) return;
      phase = "unavailable";
      error = "Couldn’t load your interests. Try again.";
    }
  }

  function edit(slug: string) {
    if (phase !== "ready") return;
    draft = draft.includes(slug)
      ? draft.filter((s) => s !== slug)
      : [...draft, slug];
    notice = "";
    error = "";
  }

  function confirm(payload: unknown) {
    const actual = selection(payload);
    saved = actual;
    phase = "ready";
    if (same(actual, draft)) {
      draft = [...actual];
      notice = "Interests saved.";
    } else {
      const names = channels
        .filter((c) => actual.includes(c.slug))
        .map((c) => c.name);
      error = `Your saved interests differ: ${names.join(", ") || "none"}. Your choices are still here. Save again to replace the saved set.`;
    }
    changed();
  }

  async function checkSaved() {
    phase = "checking";
    error = "";
    try {
      const payload = await request<unknown>(
        "/me/interests",
        "GET",
        undefined,
        signal,
      );
      if (!signal.aborted) confirm(payload);
    } catch {
      if (signal.aborted) return;
      phase = "unknown";
      error =
        "Couldn’t confirm the save. Your choices are still here. Check again before saving.";
    }
  }

  async function act() {
    if (phase === "unavailable") return load();
    if (phase === "unknown") return checkSaved();
    if (phase !== "ready" || same(saved, draft)) return;
    phase = "saving";
    error = "";
    notice = "";
    try {
      const payload = await request<unknown>("/me/interests", "PUT", {
        interests: [...draft].sort(),
      });
      // Navigation can remove this editor, but cannot undo a submitted write.
      // Only invalidate the shell's read cache; never copy the old owner's data.
      if (signal.aborted) changed();
      else confirm(payload);
    } catch (cause) {
      if (signal.aborted) {
        changed();
        return;
      }
      if (
        cause instanceof ApiError &&
        [400, 401, 403, 415, 422, 429].includes(cause.status)
      ) {
        phase = "ready";
        error = message(cause);
      } else await checkSaved(); // A write may have committed before the response was lost.
    }
  }
</script>

<details
  class="panel"
  ontoggle={(event) => {
    if (event.currentTarget.open && phase === "idle") void load();
  }}
>
  <summary>Private interests</summary>
  <div class="stack settings-form">
    <p class="muted" id="interests-description">
      Choose channels for your Interests feed. Other people can’t see your
      choices.
    </p>
    {#if channels.length}
      <fieldset
        aria-describedby="interests-description"
        disabled={phase !== "ready"}
      >
        <legend>Channels</legend>
        <div class="choices">
          {#each channels as channel (channel.slug)}
            <label>
              <input
                type="checkbox"
                checked={draft.includes(channel.slug)}
                onchange={() => edit(channel.slug)}
              />{channel.name}
            </label>
          {/each}
        </div>
      </fieldset>
    {/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <p role="status" class="muted">
      {phase === "loading"
        ? "Loading interests…"
        : phase === "saving"
          ? "Saving interests…"
          : phase === "checking"
            ? "Checking saved interests…"
            : notice}
    </p>
    <button
      type="button"
      class="button primary align-left"
      aria-disabled={phase !== "unknown" &&
        phase !== "unavailable" &&
        (phase !== "ready" || same(saved, draft))}
      onclick={act}
    >
      {phase === "unknown" || phase === "checking"
        ? "Check saved interests"
        : phase === "unavailable" || phase === "loading"
          ? "Load interests"
          : "Save interests"}
    </button>
  </div>
</details>

<style>
  summary {
    min-height: 44px;
    align-content: center;
  }
  .choices {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 8.5rem), 1fr));
    column-gap: 12px;
  }
  label {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    font-weight: 450;
    overflow-wrap: anywhere;
  }
  input[type="checkbox"] {
    margin: 0;
  }
  p[role="status"]:empty {
    margin: 0;
    display: none;
  }
  button[aria-disabled="true"] {
    opacity: 0.65;
    cursor: not-allowed;
  }
</style>
