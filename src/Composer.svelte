<script lang="ts">
  import { Plus, X } from "@lucide/svelte";
  import { postTypes, type Channel, type Post, type PostType } from "./model";
  import { message, request } from "./api";

  let {
    channels,
    existing,
    preset = "",
    finish,
  }: {
    channels: Channel[];
    existing?: Post;
    preset?: string;
    finish: (id: string) => void;
  } = $props();
  const requestId = crypto.randomUUID();
  let title = $state("");
  let body = $state("");
  let context = $state("");
  let selected = $state<string[]>([]);
  let type = $state<PostType>("Discussion");
  let options = $state(["", ""]);
  let closesAt = $state("");
  let contextOpen = $state(false);
  let solved = $state(false);
  let error = $state("");
  let busy = $state(false);

  $effect.pre(() => {
    title = existing?.title ?? "";
    body = existing?.body ?? "";
    context = existing?.context ?? "";
    selected = existing?.channels ?? (preset ? [preset] : []);
    type = existing?.type ?? "Discussion";
    contextOpen = Boolean(existing?.context);
    solved = existing?.solved ?? false;
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    if (!selected.length) {
      error = "Choose at least one channel.";
      return;
    }
    busy = true;
    error = "";
    try {
      if (existing) {
        await request(`/posts/${existing.id}`, "PUT", {
          title,
          body,
          context,
          solved,
        });
        finish(existing.id);
      } else {
        const result = await request<{ id: string }>("/posts", "POST", {
          requestId,
          title,
          body,
          context,
          type,
          channels: selected,
          ...(type === "Poll"
            ? {
                options,
                ...(closesAt
                  ? { closesAt: new Date(closesAt).toISOString() }
                  : {}),
              }
            : {}),
        });
        finish(result.id);
      }
    } catch (cause) {
      error = message(cause);
    } finally {
      busy = false;
    }
  }
</script>

<form class="dialog-body stack" onsubmit={submit}>
  <p class="muted">Anyone with the link can read what you post here.</p>
  <label>
    {type === "Poll" ? "Poll question" : "Title"}
    <input
      required
      maxlength="120"
      bind:value={title}
      readonly={existing?.type === "Poll"}
    />
  </label>
  <label>
    Post <textarea rows="5" maxlength="2000" required bind:value={body}
    ></textarea>
  </label>
  {#if !existing}
    <div class="form-columns">
      <label>
        Post type <select bind:value={type}>
          {#each postTypes as item}<option>{item}</option>{/each}
        </select>
      </label>
      <label>
        Add channels
        <select
          value=""
          disabled={selected.length >= 3}
          onchange={(event) => {
            const item = event.currentTarget.value;
            if (item && !selected.includes(item))
              selected = [...selected, item];
            event.currentTarget.value = "";
          }}
        >
          <option value="">Choose up to three</option>
          {#each channels as channel (channel.slug)}
            {#if !selected.includes(channel.slug)}<option value={channel.slug}>
                {channel.name}
              </option>{/if}
          {/each}
        </select>
      </label>
    </div>
    {#if selected.length}<div class="chip-list">
        {#each selected as item (item)}
          <button
            type="button"
            class="chip selected"
            onclick={() =>
              (selected = selected.filter((slug) => slug !== item))}
            aria-label={`Remove ${item}`}
          >
            #{item}
            <X size={13} />
          </button>
        {/each}
      </div>{/if}
    {#if type === "Poll"}
      <fieldset class="stack">
        <legend>Poll options</legend>
        {#each options as _, index}
          <div class="option-row">
            <input
              aria-label={`Option ${index + 1}`}
              placeholder={`Option ${index + 1}`}
              required
              maxlength="80"
              bind:value={options[index]}
            />
            {#if options.length > 2}<button
                type="button"
                class="icon-button"
                aria-label={`Remove option ${index + 1}`}
                onclick={() =>
                  (options = options.filter(
                    (_, position) => position !== index,
                  ))}
              >
                <X size={17} />
              </button>{/if}
          </div>
        {/each}
        {#if options.length < 6}<button
            type="button"
            class="button subtle"
            onclick={() => (options = [...options, ""])}
          >
            <Plus size={16} /> Add option
          </button>{/if}
        <label>
          Closes on (optional) <input
            type="datetime-local"
            bind:value={closesAt}
          />
        </label>
      </fieldset>
    {/if}
  {/if}
  {#if contextOpen}
    <label>
      Context (optional) <textarea
        rows="3"
        maxlength="1000"
        bind:value={context}></textarea>
    </label>
  {:else}
    <button
      type="button"
      class="button subtle align-left"
      onclick={() => (contextOpen = true)}
    >
      <Plus size={16} /> Add context
    </button>
  {/if}
  {#if existing && ["Help", "Question"].includes(existing.type)}
    <label class="check">
      <input type="checkbox" bind:checked={solved} /> Mark as solved
    </label>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <button class="button primary align-right" disabled={busy}>
    {busy ? "Saving…" : existing ? "Save changes" : "Publish post"}
  </button>
</form>
