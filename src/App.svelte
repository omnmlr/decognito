<script lang="ts">
  import { onMount, tick } from "svelte";
  import {
    ArrowDownWideNarrow,
    ArrowLeft,
    ArrowRight,
    ArrowUpRight,
    Bookmark,
    ChevronDown,
    CircleHelp,
    Compass,
    Globe2,
    Hash,
    House,
    LockKeyhole,
    Menu,
    MessageCircle,
    Moon,
    Plus,
    Search,
    Settings as SettingsIcon,
    SlidersHorizontal,
    Sun,
    Users,
    X,
  } from "@lucide/svelte";
  import { usernamePattern, usernamePrefixPattern } from "./usernames";
  import Avatar from "./Avatar.svelte";
  import Modal from "./Modal.svelte";
  import PostCard from "./PostCard.svelte";
  import { message, request } from "./api";
  import {
    postTypes,
    type Account,
    type Channel,
    type Person,
    type Post,
    type View,
  } from "./model";

  let path = $state(location.pathname);
  let query = $state(new URLSearchParams(location.search).get("q") ?? "");
  let searchValue = $state(new URLSearchParams(location.search).get("q") ?? "");
  let view = $state<View>("interests");
  let type = $state("");
  let status = $state("");
  let sort = $state("");
  let filtersOpen = $state(false);
  let account = $state<Account | null>(null);
  let channels = $state<Channel[]>([]);
  let suggestions = $state<Person[]>([]);
  let matches = $state<Person[]>([]);
  let profile = $state<Person | null>(null);
  let posts = $state<Post[]>([]);
  let thread = $state<Post | null>(null);
  let error = $state("");
  let toast = $state("");
  let toastTimer: ReturnType<typeof setTimeout>;
  let ready = $state(false);
  let loading = $state(true);
  let demo = $state(false);
  let page = $state(1);
  let more = $state(false);
  let refresh = $state(0);
  let mobileNav = $state(false);
  let modal = $state<
    "join" | "signin" | "compose" | "edit" | "delete" | "report" | null
  >(null);
  let selectedPost = $state<Post | null>(null);
  let reportReason = $state("");
  let actionError = $state("");
  let actionBusy = $state(false);
  let theme = $state("dark");
  let searchBox = $state<HTMLInputElement>();
  let mainHeading = $state<HTMLElement>();
  let shouldFocus = false;

  const channelSlug = $derived(path.startsWith("/c/") ? path.slice(3) : "");
  const profileName = $derived(path.startsWith("/@") ? path.slice(2) : "");
  const postId = $derived(path.startsWith("/p/") ? path.slice(3) : "");
  const channel = $derived(channels.find((item) => item.slug === channelSlug));
  const feedOn = $derived(account?.feedEnabled ?? true);
  const home = $derived(path === "/");
  const discover = $derived(path === "/discover");
  const saved = $derived(path === "/saved");
  const messages = $derived(path === "/messages" || (!feedOn && home));
  const settings = $derived(path === "/settings");
  const info = $derived(
    path === "/about" ||
      path === "/privacy" ||
      path === "/rules" ||
      path === "/security",
  );
  const showFeed = $derived(
    feedOn && (home || saved || Boolean(channelSlug) || Boolean(profileName)),
  );
  const trending = $derived(channels.slice(0, 5));
  const visibleChannels = $derived(
    channels.filter(
      (item) =>
        !query ||
        `${item.name} ${item.slug} ${item.description}`
          .toLowerCase()
          .includes(query.toLowerCase()),
    ),
  );
  const tabs = [
    { key: "interests", label: "Interests", icon: Compass },
    { key: "friends", label: "Friends", icon: Users },
    { key: "world", label: "World", icon: Globe2 },
    { key: "latest", label: "Latest", icon: ArrowDownWideNarrow },
  ] as const;

  onMount(() => {
    updateLocation();
    try {
      const stored = localStorage.getItem("decognito-theme");
      if (stored && ["dark", "light", "system"].includes(stored))
        theme = stored;
    } catch {
      /* Storage may be disabled. */
    }
    void initialize();
    return () => clearTimeout(toastTimer);
  });

  $effect(() => {
    document.documentElement.dataset.theme = theme;
  });

  async function initialize() {
    try {
      const [viewer, status] = await Promise.all([
        request<{ account: Account | null }>("/me"),
        request<{ previewData: boolean }>("/status"),
      ]);
      account = viewer.account;
      demo = status.previewData;
    } catch (cause) {
      error = message(cause);
    } finally {
      ready = true;
    }
  }

  $effect(() => {
    if (!ready) return;
    void account?.id;
    void refresh;
    const controller = new AbortController();
    void Promise.all([
      request<{ channels: Channel[] }>(
        "/channels",
        "GET",
        undefined,
        controller.signal,
      ),
      request<{ people: Person[] }>(
        "/people",
        "GET",
        undefined,
        controller.signal,
      ),
    ])
      .then(([topics, users]) => {
        channels = topics.channels;
        suggestions = users.people
          .filter((person) => !person.added)
          .slice(0, 3);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) error = message(cause);
      });
    return () => controller.abort();
  });

  $effect(() => {
    const state = {
      path,
      query,
      view,
      type,
      status,
      sort,
      viewer: account?.id,
      feedOn,
      refresh,
      ready,
    };
    if (!state.ready) return;
    const controller = new AbortController();
    void load(state, controller.signal);
    return () => controller.abort();
  });

  function params(input: Record<string, string>) {
    const result = new URLSearchParams();
    for (const [key, value] of Object.entries(input))
      if (value) result.set(key, value);
    return result.toString();
  }

  function currentFeed() {
    return {
      view: saved ? "saved" : home ? view : "latest",
      channel: channelSlug,
      author: profileName,
      q: discover ? query : "",
      type: home || discover || channelSlug ? type : "",
      status: home || discover || channelSlug ? status : "",
      sort: home || discover || channelSlug ? sort : "",
    };
  }

  async function load(
    state: {
      path: string;
      query: string;
      feedOn: boolean;
      viewer?: string | undefined;
    },
    signal: AbortSignal,
  ) {
    loading = true;
    error = "";
    page = 1;
    more = false;
    try {
      if (state.path.startsWith("/p/")) {
        const result = await request<{ post: Post }>(
          `/posts/${encodeURIComponent(state.path.slice(3))}`,
          "GET",
          undefined,
          signal,
        );
        if (!signal.aborted) thread = result.post;
      } else if (state.feedOn) {
        if (state.path.startsWith("/@")) {
          if (!usernamePattern.test(state.path.slice(2))) {
            profile = null;
            error = "That identity is unavailable.";
            return;
          }
          const result = await request<{ person: Person }>(
            `/people/${encodeURIComponent(state.path.slice(2))}`,
            "GET",
            undefined,
            signal,
          );
          if (!signal.aborted) profile = result.person;
        }
        if (state.path === "/discover") {
          const name = state.query.replace(/^@/, "");
          const result = usernamePrefixPattern.test(name)
            ? await request<{ people: Person[] }>(
                `/people?${params({ q: name })}`,
                "GET",
                undefined,
                signal,
              )
            : { people: [] };
          if (!signal.aborted) matches = result.people;
        }
        const shouldLoad =
          ["/", "/saved"].includes(state.path) ||
          /^\/(?:c\/|@)/.test(state.path) ||
          (state.path === "/discover" && Boolean(state.query));
        if (
          shouldLoad &&
          (state.viewer ||
            (state.path !== "/saved" &&
              !(state.path === "/" && view === "friends")))
        ) {
          const result = await request<{ posts: Post[]; next: boolean }>(
            `/posts?${params(currentFeed())}`,
            "GET",
            undefined,
            signal,
          );
          if (!signal.aborted) {
            posts = result.posts;
            more = result.next;
          }
        } else if (!signal.aborted) posts = [];
      }
    } catch (cause) {
      if (!signal.aborted) {
        error = message(cause);
        posts = [];
        thread = null;
        profile = null;
      }
    } finally {
      if (!signal.aborted) {
        loading = false;
        await tick();
        if (location.hash)
          document.getElementById(location.hash.slice(1))?.scrollIntoView();
        else if (shouldFocus) {
          mainHeading?.focus();
          shouldFocus = false;
        }
      }
    }
  }

  function updateLocation() {
    let nextPath = location.pathname;
    if (nextPath.startsWith("/@") && usernamePattern.test(nextPath.slice(2))) {
      nextPath = nextPath.toLowerCase();
      if (nextPath !== location.pathname)
        history.replaceState(
          history.state,
          "",
          nextPath + location.search + location.hash,
        );
    }
    if (path !== nextPath) {
      posts = [];
      thread = null;
      profile = null;
      matches = [];
      type = "";
      status = "";
      sort = "";
      filtersOpen = false;
    }
    path = nextPath;
    query = new URLSearchParams(location.search).get("q") ?? "";
    searchValue = query;
    mobileNav = false;
  }

  function navigate(url: string) {
    if (url === location.pathname + location.search + location.hash) {
      mobileNav = false;
      return;
    }
    history.pushState({}, "", url);
    shouldFocus = !location.hash;
    updateLocation();
    if (!location.hash) window.scrollTo(0, 0);
    else
      void tick().then(() =>
        document.getElementById(location.hash.slice(1))?.scrollIntoView(),
      );
  }

  function intercept(event: MouseEvent) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    if (!(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>("a[href]");
    if (
      !link ||
      link.origin !== location.origin ||
      link.target ||
      link.hasAttribute("download") ||
      link.getAttribute("href")?.startsWith("#")
    )
      return;
    event.preventDefault();
    navigate(link.pathname + link.search + link.hash);
  }

  function setTheme(next: string) {
    theme = next;
    try {
      localStorage.setItem("decognito-theme", next);
    } catch {
      /* Theme still works. */
    }
  }

  function toggleTheme() {
    const light =
      theme === "light" ||
      (theme === "system" &&
        matchMedia("(prefers-color-scheme: light)").matches);
    setTheme(light ? "dark" : "light");
  }

  function announce(text: string) {
    toast = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast = "";
    }, 4500);
  }

  function open(next: NonNullable<typeof modal>, post: Post | null = null) {
    selectedPost = post;
    modal = null;
    actionError = "";
    reportReason = "";
    void tick().then(() => {
      modal = next;
    });
  }

  function close() {
    modal = null;
    selectedPost = null;
  }

  function gate(next: "compose" | "report", post: Post | null = null) {
    open(account ? next : "signin", post);
  }

  function authenticated(next: Account) {
    account = next;
    close();
    refresh++;
    announce(`You’re in, @${next.username}.`);
    if (!next.feedEnabled && (home || saved || discover)) navigate("/messages");
  }

  function signedOut() {
    account = null;
    refresh++;
    navigate("/");
    announce("Signed out.");
  }

  async function mutate(id: string, action: string, payload: unknown) {
    if (!account) {
      open("signin");
      return;
    }
    try {
      await request(`/posts/${id}/${action}`, "PUT", payload);
      if (
        action === "preferences" &&
        payload &&
        typeof payload === "object" &&
        ("muted" in payload || saved)
      ) {
        refresh++;
      } else {
        const result = await request<{ post: Post }>(`/posts/${id}`);
        posts = posts.map((post) => (post.id === id ? result.post : post));
        if (thread?.id === id) thread = result.post;
      }
    } catch (cause) {
      announce(message(cause));
    }
  }

  async function petition(event: SubmitEvent) {
    event.preventDefault();
    if (actionBusy || !selectedPost) return;
    actionBusy = true;
    actionError = "";
    try {
      if (modal === "delete") {
        await request(`/posts/${selectedPost.id}`, "DELETE");
        if (postId) navigate("/");
        announce("Discussion deleted.");
      } else {
        await request(`/posts/${selectedPost.id}/reports`, "POST", {
          reason: reportReason,
        });
        announce("Report recorded.");
      }
      close();
      refresh++;
    } catch (cause) {
      actionError = message(cause);
    } finally {
      actionBusy = false;
    }
  }

  async function channelAction(slug: string, values: Record<string, boolean>) {
    if (!account) {
      open("signin");
      return;
    }
    try {
      await request(`/channels/${slug}`, "PUT", values);
      refresh++;
    } catch (cause) {
      announce(message(cause));
    }
  }

  async function personAction(
    name: string,
    action: "friend" | "block",
    active: boolean,
  ) {
    if (!account) {
      open("signin");
      return;
    }
    try {
      await request(`/people/${name}/${action}`, "PUT", { active });
      refresh++;
      announce(
        action === "friend"
          ? active
            ? "Friend added."
            : "Friend removed."
          : active
            ? "Identity blocked."
            : "Identity unblocked.",
      );
    } catch (cause) {
      announce(message(cause));
    }
  }

  async function loadMore() {
    const start = path + location.search;
    try {
      const results = await request<{ posts: Post[]; next: boolean }>(
        `/posts?${params({ ...currentFeed(), page: String(page + 1) })}`,
      );
      if (start !== path + location.search) return;
      const loaded = new Set(posts.map((post) => post.id));
      posts = [
        ...posts,
        ...results.posts.filter((post) => !loaded.has(post.id)),
      ];
      more = results.next;
      page++;
    } catch (cause) {
      announce(message(cause));
    }
  }

  function search(event: SubmitEvent) {
    event.preventDefault();
    const value = searchValue.trim();
    navigate(value ? `/discover?${params({ q: value })}` : "/discover");
  }
</script>

<svelte:head>
  <title
    >{home
      ? "Decognito"
      : "Decognito · " +
        (thread?.title ??
          profile?.username ??
          channel?.name ??
          (discover
            ? "Discover"
            : messages
              ? "Messages"
              : settings
                ? "Settings"
                : "Public conversations"))}</title
  >
</svelte:head>
<svelte:window
  onclick={intercept}
  onpopstate={updateLocation}
  onkeydown={(event) => {
    if (
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === "k" &&
      feedOn &&
      !modal
    ) {
      event.preventDefault();
      searchBox?.focus();
    }
  }}
/>

<a class="skip" href="#main">Skip to content</a>

{#snippet lockup()}
  <picture>
    {#if theme === "system"}<source
        srcset="/brand/decognito-light.svg"
        media="(prefers-color-scheme: light)"
      />{/if}
    <img
      src={`/brand/decognito-${theme === "light" ? "light" : "dark"}.svg`}
      alt="Decognito"
      width="159"
      height="40"
    />
  </picture>
{/snippet}

{#snippet navItems()}
  {#if feedOn}
    <a href="/" class:active={home} aria-current={home ? "page" : undefined}>
      <House size={20} /> Feed
    </a>
    <a
      href="/discover"
      class:active={discover}
      aria-current={discover ? "page" : undefined}
    >
      <Compass size={20} /> Discover
    </a>
  {/if}
  <a
    href="/messages"
    class:active={messages}
    aria-current={messages ? "page" : undefined}
  >
    <MessageCircle size={20} /> Messages
  </a>
  {#if feedOn}<a
      href="/saved"
      class:active={saved}
      aria-current={saved ? "page" : undefined}
    >
      <Bookmark size={20} /> Saved
    </a>{/if}
  <a
    href="/settings"
    class:active={settings}
    aria-current={settings ? "page" : undefined}
  >
    <SettingsIcon size={20} /> Settings
  </a>
{/snippet}

{#snippet personRow(person: Person)}
  <a class="person-row" href={`/@${person.username}`}>
    <Avatar name={person.username} />
    <span class="person-detail">
      <strong>@{person.username}</strong>
      {#if person.channels.length}<small>
          #{person.channels[0]}
        </small>{:else if person.bio}<small>{person.bio}</small>{/if}
    </span>
    <ArrowUpRight size={15} />
  </a>
{/snippet}

{#snippet postCards()}
  <div class="posts">
    {#each posts as item (item.id)}
      <PostCard
        post={item}
        {account}
        {mutate}
        edit={(item) => open("edit", item)}
        remove={(item) => open("delete", item)}
        report={(item) => gate("report", item)}
        {announce}
      />
    {/each}
  </div>
  {#if more}<button
      class="button subtle load-more"
      disabled={loading}
      onclick={loadMore}
    >
      Load more <ChevronDown size={16} />
    </button>{/if}
{/snippet}

{#snippet filters()}
  {#if filtersOpen}
    <div class="filter-panel">
      <label>
        Post type <select bind:value={type}>
          <option value="">All types</option>{#each postTypes as item}<option>
              {item}
            </option>{/each}
        </select>
      </label>
      <label>
        Discussion <select bind:value={status}>
          <option value="">Any status</option><option value="solved">
            Solved
          </option><option value="unanswered">Unanswered</option>
        </select>
      </label>
      <label>
        Sort by <select bind:value={sort}>
          <option value="">Default</option><option value="recent">
            Newest
          </option><option value="popular">Most votes</option>
        </select>
      </label>
    </div>
  {/if}
{/snippet}

<div class="layout" class:quiet={!feedOn}>
  <aside class="sidebar">
    <a class="brand" href="/" aria-label="Decognito home">{@render lockup()}</a>
    <nav class="primary-nav" aria-label="Main navigation">
      {@render navItems()}
    </nav>
    {#if channels.some((item) => item.pinned) && feedOn}
      <div class="pinned">
        <p class="eyebrow">Pinned channels</p>
        {#each channels.filter((item) => item.pinned) as item (item.slug)}
          <a href={`/c/${item.slug}`}><Hash size={17} /> {item.name}</a>
        {/each}
      </div>
    {/if}
    <div class="sidebar-bottom">
      {#if account}
        <a
          class="sidebar-account"
          href={feedOn ? `/@${account.username}` : "/settings"}
        >
          <Avatar name={account.username} /><strong>@{account.username}</strong>
        </a>
      {:else}
        <div class="sidebar-join">
          <button class="button primary" onclick={() => open("join")}>
            Create identity <ArrowRight size={17} />
          </button>
          <button class="button subtle" onclick={() => open("signin")}>
            Sign in
          </button>
        </div>
      {/if}
      <div class="sidebar-footer">
        <button
          class="theme-button"
          onclick={toggleTheme}
          aria-label="Toggle light and dark theme"
          title="Toggle theme"
        >
          {#if theme === "light"}<Sun size={18} />{:else}<Moon
              size={18}
            />{/if}<span>Appearance</span>
        </button>
      </div>
    </div>
  </aside>

  <header class="mobile-header">
    <a class="brand" href="/" aria-label="Decognito home">{@render lockup()}</a>
    <div class="button-row">
      {#if feedOn}<a class="icon-button" href="/discover" aria-label="Search">
          <Search size={20} />
        </a>{/if}
      <button
        class="icon-button"
        aria-label={mobileNav ? "Close menu" : "Open menu"}
        aria-expanded={mobileNav}
        onclick={() => (mobileNav = !mobileNav)}
      >
        {#if mobileNav}<X size={22} />{:else}<Menu size={22} />{/if}
      </button>
    </div>
    {#if mobileNav}
      <nav class="primary-nav mobile-nav" aria-label="Mobile navigation">
        {@render navItems()}
        {#if !account}
          <button
            class="button primary"
            onclick={() => {
              mobileNav = false;
              open("join");
            }}
          >
            Create identity
          </button>
          <button
            class="button subtle"
            onclick={() => {
              mobileNav = false;
              open("signin");
            }}
          >
            Sign in
          </button>
        {/if}
      </nav>
    {/if}
  </header>

  <main id="main" class="main-column" tabindex="-1">
    {#if demo && !(home && feedOn)}<p class="eyebrow demo-note">
        Fictional preview data
      </p>{/if}
    {#if home && feedOn}
      <div class="page-heading feed-heading">
        <div>
          <p class="eyebrow">
            {demo ? "Public square · Fictional preview" : "Public square"}
          </p>
          <h1 tabindex="-1" bind:this={mainHeading}>The feed</h1>
          <p>Find a conversation worth having.</p>
        </div>
        <button
          class="button primary compose-button"
          onclick={() => gate("compose")}
        >
          <Plus size={19} /> New post
        </button>
      </div>
      <div class="feed-toolbar">
        <nav class="view-tabs" aria-label="Feed views">
          {#each tabs as tab (tab.key)}
            <button
              class:active={view === tab.key}
              aria-pressed={view === tab.key}
              onclick={() => {
                view = tab.key;
              }}
            >
              <tab.icon size={16} />
              {tab.label}
            </button>
          {/each}
        </nav>
        <button
          class="icon-button filter-button"
          aria-label="Filter posts"
          title="Filter posts"
          aria-expanded={filtersOpen}
          onclick={() => (filtersOpen = !filtersOpen)}
        >
          <SlidersHorizontal size={18} />
        </button>
      </div>
      {@render filters()}
    {:else if discover && feedOn}
      <div class="page-heading">
        <div>
          <h1 tabindex="-1" bind:this={mainHeading}>Discover</h1>
          <p>Find people, channels and public discussions.</p>
        </div>
      </div>
      <form class="search-form discover-search" onsubmit={search}>
        <Search size={18} /><input
          type="search"
          aria-label="Search Decognito"
          placeholder="Search discussions or @username"
          bind:this={searchBox}
          bind:value={searchValue}
          maxlength="100"
        /><button type="submit" class="button primary">Search</button>
      </form>
      {#if query}<button
          class="button subtle align-left discovery-filter"
          aria-expanded={filtersOpen}
          onclick={() => (filtersOpen = !filtersOpen)}
        >
          <SlidersHorizontal size={17} /> Filter discussions
        </button>{@render filters()}{/if}
    {:else if messages}
      <div class="page-heading">
        <div><h1 tabindex="-1" bind:this={mainHeading}>Messages</h1></div>
      </div>
      <div class="empty panel">
        <LockKeyhole size={28} />
        <h2>Private messaging is in development</h2>
        <p>
          Messages will be available once encrypted delivery and device
          verification have been tested.
        </p>
      </div>
    {:else if settings}
      <div class="page-heading">
        <div><h1 tabindex="-1" bind:this={mainHeading}>Settings</h1></div>
      </div>
      {#await import("./Settings.svelte") then { default: Settings }}
        <Settings
          {account}
          change={(updated) => (account = updated)}
          {signedOut}
          {theme}
          {setTheme}
        />
      {/await}
    {:else if saved && feedOn}
      <div class="page-heading">
        <div>
          <h1 tabindex="-1" bind:this={mainHeading}>Saved</h1>
          <p>Discussions you’d like to come back to.</p>
        </div>
      </div>
    {:else if channelSlug && feedOn}
      {#if channel}
        <div class="page-heading">
          <div>
            <p class="eyebrow">Channel</p>
            <h1 tabindex="-1" bind:this={mainHeading}>#{channel.slug}</h1>
            <p>{channel.description}</p>
          </div>
          <button class="button primary" onclick={() => gate("compose")}>
            <Plus size={18} /> New post
          </button>
        </div>
        <div class="button-row channel-controls">
          <button
            class="button subtle"
            aria-pressed={channel.subscribed}
            onclick={() =>
              channelAction(channel.slug, { subscribed: !channel.subscribed })}
          >
            {channel.subscribed ? "Subscribed" : "Subscribe"}
          </button>
          <button
            class="button subtle"
            aria-pressed={channel.pinned}
            onclick={() =>
              channelAction(channel.slug, { pinned: !channel.pinned })}
          >
            {channel.pinned ? "Unpin" : "Pin"}
          </button>
          <button
            class="button subtle"
            aria-pressed={channel.muted}
            onclick={() =>
              channelAction(channel.slug, { muted: !channel.muted })}
          >
            {channel.muted ? "Unmute" : "Mute"}
          </button>
          <button
            class="button subtle"
            aria-expanded={filtersOpen}
            onclick={() => (filtersOpen = !filtersOpen)}
          >
            <SlidersHorizontal size={16} /> Filter
          </button>
        </div>
        {@render filters()}
      {:else if ready && channels.length}<div class="empty panel">
          <Hash size={28} />
          <h1>Channel unavailable</h1>
        </div>{/if}
    {:else if profileName && feedOn}
      {#if profile}
        <div class="profile panel">
          <Avatar name={profile.username} large />
          <div>
            <p class="eyebrow">Public profile</p>
            <h1 tabindex="-1" bind:this={mainHeading}>@{profile.username}</h1>
            <p>{profile.bio}</p>
            <small>
              Joined {new Date(profile.joined).toLocaleDateString(undefined, {
                month: "long",
                year: "numeric",
                timeZone: "UTC",
              })}
            </small>
          </div>
          <div class="profile-stats">
            <span><strong>{profile.friends}</strong> friends</span><span>
              <strong>{profile.posts}</strong> posts
            </span><span><strong>{profile.upvotes}</strong> upvotes</span>
          </div>
          {#if account?.username !== profile.username}
            <div class="button-row profile-actions">
              {#if !profile.blocked}<button
                  class="button primary"
                  onclick={() =>
                    personAction(profile!.username, "friend", !profile!.added)}
                >
                  {profile.mutual
                    ? "Mutual friends"
                    : profile.added
                      ? "Remove friend"
                      : "Add friend"}
                </button>{/if}
              <button
                class="button subtle"
                onclick={() =>
                  personAction(profile!.username, "block", !profile!.blocked)}
              >
                {profile.blocked ? "Unblock" : "Block"}
              </button>
            </div>
          {/if}
        </div>
      {/if}
    {:else if postId}
      <a class="return-link text-button" href={feedOn ? "/" : "/messages"}>
        <ArrowLeft size={17} />
        {feedOn ? "Back to feed" : "Messages"}
      </a>
      {#if thread}
        <PostCard
          post={thread}
          full
          {account}
          {mutate}
          edit={(item) => open("edit", item)}
          remove={(item) => open("delete", item)}
          report={(item) => gate("report", item)}
          {announce}
        />
        {#key thread.id}
          {#await import("./Thread.svelte") then { default: Thread }}
            <Thread
              id={thread.id}
              {account}
              signin={() => open("signin")}
              changed={() => {
                refresh++;
              }}
            />
          {/await}
        {/key}
      {/if}
    {:else if info}
      <div class="page-heading">
        <div>
          <h1 tabindex="-1" bind:this={mainHeading}>
            {path === "/privacy"
              ? "Privacy"
              : path === "/rules"
                ? "Community principles"
                : path === "/security"
                  ? "Security"
                  : "About Decognito"}
          </h1>
        </div>
      </div>
      <section class="panel stack prose">
        {#if path === "/privacy"}
          <p>
            This is a development instance. Your username, bio, posts and
            replies are public. Other people may save or share copies.
          </p>
          <p>
            Your saved posts, interests, blocks and individual votes stay
            private from other users. The service stores these, along with
            password hashes and session records. A service or hosting operator
            can see connection metadata and public content.
          </p>
          <p>
            We don’t ask for contact details. Delete your identity in Settings
            to remove your profile and posts. The username stays retired.
          </p>
        {:else if path === "/rules"}
          <p>
            Decognito is intended for adults 18 and over. Speak for yourself and
            respect other people’s boundaries.
          </p>
          <p>
            Serious harassment, credible threats, fraud, exploitation and spam
            can be reported from a post’s menu. Blocking and muting are
            available to anyone with an identity.
          </p>
          <p>
            This preview is for testing. Release terms and review procedures are
            still in development.
          </p>
        {:else if path === "/security"}
          <p>
            Use a unique password and save it somewhere safe. We have no
            password reset.
          </p>
          <p>
            Private messaging remains unavailable while encryption, device
            verification and storage are evaluated.
          </p>
          <p>
            Report a security issue privately to the project owner. A public
            disclosure address has yet to be configured.
          </p>
        {:else}
          <p>
            Decognito is a place for public conversations and independent
            identities. You can read public posts without an account.
          </p>
          <p>
            Decognito is in development. If you see a preview label, the sample
            profiles and discussions are fictional.
          </p>
        {/if}
      </section>
    {:else}
      <div class="empty panel">
        <CircleHelp size={28} />
        <h1>This page is unavailable</h1>
        <a class="button subtle" href="/">Go home</a>
      </div>
    {/if}

    {#if error}
      <div class="empty panel" role="alert">
        <CircleHelp size={24} />
        <p>{error}</p>
        <button
          class="button subtle"
          onclick={() => {
            refresh++;
          }}
        >
          Try again
        </button>
      </div>
    {:else if showFeed && !(channelSlug && !channel) && !profile?.blocked}
      {#if loading && !posts.length}<p class="loading" role="status">
          Loading discussions…
        </p>
      {:else if posts.length}{@render postCards()}
      {:else}
        <div class="empty panel">
          {#if saved}<Bookmark size={27} />{:else}<MessageCircle
              size={27}
            />{/if}
          <h2>
            {saved
              ? account
                ? "Nothing saved yet"
                : "Keep the good ones"
              : view === "friends" && home
                ? "Posts from your friends go here"
                : "It’s quiet here"}
          </h2>
          <p>
            {saved
              ? "Save a discussion to find it here later."
              : view === "friends" && home
                ? "Find people to add in Discover."
                : "Start a conversation or explore another channel."}
          </p>
          {#if saved && !account}<button
              class="button primary"
              onclick={() => open("signin")}
            >
              Sign in
            </button>
          {:else if home && view === "friends"}<a
              class="button subtle"
              href="/discover"
            >
              Discover people
            </a>
          {:else if !profileName && !saved}<button
              class="button primary"
              onclick={() => gate("compose")}
            >
              New post
            </button>{/if}
        </div>
      {/if}
    {:else if discover && feedOn}
      {#if loading}<p class="loading" role="status">Loading results…</p>
      {:else}
        {#if matches.length}<section class="panel discovery-section">
            <h2>People</h2>
            {#each matches as person (person.username)}{@render personRow(
                person,
              )}{/each}
          </section>{/if}
        {#if visibleChannels.length}
          <section class="panel discovery-section">
            <h2>Channels</h2>
            {#each visibleChannels as item (item.slug)}
              <a class="channel-result" href={`/c/${item.slug}`}>
                <span class="channel-icon"><Hash size={17} /></span><span>
                  <strong>{item.name}</strong><small>{item.description}</small>
                </span><ArrowRight size={16} />
              </a>
            {/each}
          </section>
        {/if}
        {#if posts.length}<h2 class="section-title">Discussions</h2>
          {@render postCards()}{/if}
        {#if query && !matches.length && !visibleChannels.length && !posts.length}<div
            class="empty panel"
          >
            <Search size={26} />
            <h2>No results</h2>
            <p>Try a different word or an exact username.</p>
          </div>{/if}
      {/if}
    {:else if loading && postId}
      <p class="loading" role="status">Loading discussion…</p>
    {/if}
  </main>

  <footer class="rail-footer mobile-footer">
    <nav aria-label="About Decognito">
      <a href="/about">About</a><a href="/privacy">Privacy</a><a href="/rules">
        Principles
      </a><a href="/security">Security</a>
    </nav>
  </footer>
  {#if feedOn}
    <aside class="right-rail" aria-label="Discovery">
      {#if !discover}
        <form class="search-form" onsubmit={search}>
          <Search size={19} />
          <input
            type="search"
            bind:this={searchBox}
            bind:value={searchValue}
            placeholder="Search Decognito"
            aria-label="Search Decognito"
            maxlength="100"
          />
          <kbd>⌘ K</kbd>
        </form>
      {/if}
      {#if trending.length}
        <section class="rail-card">
          <header>
            <span class="rail-icon"><Hash size={17} /></span>
            <h2>Channels</h2>
          </header>
          {#each trending as item (item.slug)}
            <a class="rail-channel" href={`/c/${item.slug}`}>
              <span>#{item.slug}</span><small>
                {item.posts}
                {item.posts === 1 ? "post" : "posts"}
              </small>
            </a>
          {/each}
          <a class="rail-link" href="/discover">
            Explore channels <ArrowRight size={15} />
          </a>
        </section>
      {/if}
      {#if suggestions.length}
        <section class="rail-card">
          <header>
            <span class="rail-icon"><Users size={17} /></span>
            <h2>People to discover</h2>
          </header>
          {#each suggestions as person (person.username)}{@render personRow(
              person,
            )}{/each}
          <a class="rail-link" href="/discover">
            Find people <ArrowRight size={15} />
          </a>
        </section>
      {/if}
      <footer class="rail-footer">
        <nav aria-label="About Decognito">
          <a href="/about">About</a><a href="/privacy">Privacy</a><a
            href="/rules"
          >
            Principles
          </a><a href="/security">Security</a>
        </nav>
      </footer>
    </aside>
  {/if}
</div>

{#if toast}<div class="toast" role="status">{toast}</div>{/if}

{#if modal === "join" || modal === "signin"}
  {#key modal}
    <Modal
      title={modal === "join" ? "Well, hello stranger." : "Sign in"}
      {close}
    >
      {#await import("./Auth.svelte") then { default: Auth }}
        {#if modal === "join" || modal === "signin"}<Auth
            mode={modal}
            {channels}
            registered={(created) => {
              account = created;
              refresh++;
            }}
            finish={authenticated}
            switchMode={(mode) => open(mode)}
          />{/if}
      {/await}
    </Modal>
  {/key}
{:else if modal === "compose" || modal === "edit"}
  <Modal title={modal === "edit" ? "Edit post" : "New post"} {close}>
    {#await import("./Composer.svelte") then { default: Composer }}
      <Composer
        {channels}
        preset={channelSlug}
        {...selectedPost ? { existing: selectedPost } : {}}
        finish={(id) => {
          close();
          refresh++;
          navigate(`/p/${id}`);
        }}
      />
    {/await}
  </Modal>
{:else if modal === "delete" || modal === "report"}
  <Modal
    title={modal === "delete" ? "Delete discussion?" : "Report discussion"}
    {close}
  >
    <form class="dialog-body stack" onsubmit={petition}>
      {#if modal === "delete"}<p>
          Deleting this post also removes its replies from Decognito.
        </p>
      {:else}<label>
          What happened? <textarea
            required
            minlength="5"
            maxlength="500"
            rows="4"
            bind:value={reportReason}></textarea>
        </label>{/if}
      {#if actionError}<p class="error" role="alert">{actionError}</p>{/if}
      <div class="button-row align-right">
        <button type="button" class="button subtle" onclick={close}>
          Cancel
        </button>
        <button
          class="button primary"
          class:danger={modal === "delete"}
          disabled={actionBusy}
        >
          {modal === "delete" ? "Delete post" : "Send report"}
        </button>
      </div>
    </form>
  </Modal>
{/if}
