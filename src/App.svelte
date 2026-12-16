<script lang="ts">
  import "./settings.css";
  import { onMount, tick } from "svelte";
  import {
    ArrowLeft,
    Bookmark,
    ChevronDown,
    ChevronRight,
    CircleHelp,
    Hash,
    House,
    MessageCircle,
    Plus,
    Search,
    SlidersHorizontal,
    UserRoundPlus,
  } from "@lucide/svelte";
  import Landing from "./Landing.svelte";
  import Avatar from "./Avatar.svelte";
  import Modal from "./Modal.svelte";
  import LazyPanel from "./LazyPanel.svelte";
  import LocalChatPrivacy from "./LocalChatPrivacy.svelte";
  import DiscoveryFeedback from "./DiscoveryFeedback.svelte";
  import { mobileNavigation } from "./mobile-navigation";
  import PostCard from "./PostCard.svelte";
  import { message, request } from "./api";
  import { usernamePattern, usernamePrefixPattern } from "./usernames";
  import {
    feedViews,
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
  function viewFromLocation(): View {
    const requested = new URLSearchParams(location.search).get("view");
    return (
      feedViews.find((item) => item !== "saved" && item === requested) ??
      "interests"
    );
  }
  let view = $state<View>(viewFromLocation());
  let type = $state("");
  let status = $state("");
  let sort = $state("");
  let filtersOpen = $state(false);
  let account = $state<Account | null>(null);
  let signedOutKnown = $state(false);
  let sessionError = $state("");
  let sessionRevision = 0;
  let catalog = $state<{ viewer: string | null; rows: Channel[] }>({
    viewer: null,
    rows: [],
  });
  const channels = $derived(
    catalog.viewer === (account?.id ?? null) ? catalog.rows : [],
  );
  let matches = $state<Person[]>([]);
  let profile = $state<Person | null>(null);
  type ViewedPost = Post & { permissionViewer: string | null };
  function viewedPost(post: Post, viewer: string | undefined): ViewedPost {
    return { ...post, permissionViewer: viewer ?? null };
  }
  let posts = $state<ViewedPost[]>([]);
  let thread = $state<ViewedPost | null>(null);
  const loadThreadModule = () => import("./Thread.svelte");
  let selectedThreadModule = $state.raw<ReturnType<typeof loadThreadModule>>();
  let prepareRendererFor = "";
  let error = $state("");
  let toast = $state("");
  let toastTimer: ReturnType<typeof setTimeout>;
  let ready = $state(false);
  let loading = $state(true);
  let demo = $state(false);
  let registrationOpen = $state<boolean | null>(null);
  let page = $state(1);
  let more = $state(false);
  let refresh = $state(0);
  let accountMenu = $state<HTMLDetailsElement>();
  let authReturn = "/";
  let modal = $state<"compose" | "edit" | "delete" | "report" | null>(null);
  type ReportSubject =
    | { kind: "reply"; post: string; reply: string }
    | { kind: "account"; username: string };
  let selectedPost = $state<Post | null>(null);
  let selectedSubject = $state<ReportSubject | null>(null);
  let reportReason = $state("");
  let actionError = $state("");
  let modalVersion = 0;
  let pendingPetitions = $state(new Set<string>());
  const reportPath = $derived(
    selectedSubject?.kind === "reply"
      ? `/posts/${selectedSubject.post}/replies/${selectedSubject.reply}/reports`
      : selectedSubject?.kind === "account"
        ? `/people/${selectedSubject.username}/reports`
        : selectedPost
          ? `/posts/${selectedPost.id}/reports`
          : "",
  );
  const petitionKey = $derived(
    account && modal === "report" && reportPath
      ? `${account.id}:report:${reportPath}`
      : account && modal === "delete" && selectedPost
        ? `${account.id}:delete:${selectedPost.id}`
        : "",
  );
  const actionBusy = $derived(pendingPetitions.has(petitionKey));
  let pendingPosts = $state(new Set<string>());
  let pendingSocial = $state(new Set<string>());
  let paging = $state(false);
  let postList: HTMLDivElement;
  let feedEnd = $state<HTMLParagraphElement>();
  let feedSignal: AbortSignal | undefined;
  let theme = $state("dark");
  let searchBox = $state<HTMLInputElement>();
  let mainHeading = $state<HTMLElement>();
  let shouldFocus = false;
  let pendingListFocus: { from: Element | null } | null = channelDestination()
    ? { from: document.activeElement }
    : null;
  let focusAuthHeading = $state(false);
  let pendingDiscussionFocus: { href: string; from: Element | null } | null =
    null;

  const channelSlug = $derived(path.startsWith("/c/") ? path.slice(3) : "");
  const profileName = $derived(path.startsWith("/@") ? path.slice(2) : "");
  const postId = $derived(path.startsWith("/p/") ? path.slice(3) : "");
  const channel = $derived(channels.find((item) => item.slug === channelSlug));
  const feedOn = $derived(account?.feedEnabled ?? true);
  const home = $derived(path === "/");
  const publicFeed = $derived(path === "/discussions");
  const landing = $derived(home && !account);
  const authMode = $derived(
    path === "/join" ? "join" : path === "/sign-in" ? "signin" : null,
  );
  const credentialSignIn = $derived(authMode === "signin");
  const homeFeed = $derived((home && Boolean(account)) || publicFeed);
  const discover = $derived(path === "/discover");
  const saved = $derived(path === "/saved");
  const chatRoute = $derived(
    path.match(/^\/messages\/([0-9a-f-]{36})$/u)?.[1] ?? "",
  );
  const messages = $derived(
    path === "/messages" || Boolean(chatRoute) || (!feedOn && home),
  );
  let activeChat = $state(false);
  const settings = $derived(path === "/settings");
  const info = $derived(
    path === "/about" ||
      path === "/privacy" ||
      path === "/rules" ||
      path === "/security" ||
      path === "/terms" ||
      path === "/support",
  );
  const showFeed = $derived(
    feedOn &&
      (homeFeed || saved || Boolean(channelSlug) || Boolean(profileName)),
  );
  const showWelcome = $derived(
    home &&
      !!account &&
      view === "interests" &&
      !loading &&
      !error &&
      !posts.length,
  );
  const visibleChannels = $derived(
    channels.filter(
      (item) =>
        !query ||
        `${item.name} ${item.slug} ${item.description}`
          .toLowerCase()
          .includes(query.toLowerCase()),
    ),
  );
  const discussionOptions = $derived(
    [
      type,
      status === "solved"
        ? "Solved"
        : status === "unanswered"
          ? "Unanswered"
          : "",
      sort === "recent" ? "Newest" : sort === "popular" ? "Most votes" : "",
    ]
      .filter(Boolean)
      .join(" · "),
  );
  const tabs = [
    { key: "interests", label: "Interests" },
    { key: "friends", label: "Friends" },
    { key: "world", label: "World" },
    { key: "latest", label: "Latest" },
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
    void request<{ previewData: boolean; registrationOpen?: boolean }>(
      "/status",
    )
      .then((status) => {
        demo = status.previewData;
        registrationOpen =
          typeof status.registrationOpen === "boolean"
            ? status.registrationOpen
            : null;
      })
      .catch(() => {
        // Older or unavailable status must not decide session or signup state.
      });
    void initialize();
    return () => clearTimeout(toastTimer);
  });

  $effect(() => {
    document.documentElement.dataset.theme = theme;
  });

  async function initialize() {
    const revision = ++sessionRevision;
    sessionError = "";
    try {
      const viewer = await request<{ account: Account | null }>("/me");
      if (revision !== sessionRevision) return;
      account = viewer.account;
      signedOutKnown = viewer.account === null;
      ready = true;
    } catch (cause) {
      if (revision === sessionRevision) sessionError = message(cause);
    }
  }

  $effect(() => {
    // Only registration uses channels in the account form. Home reads the
    // authenticated viewer's subscriptions after sign-in succeeds.
    if (!ready || landing || credentialSignIn || (!feedOn && !authMode)) return;
    const viewer = account?.id ?? null;
    void refresh;
    const controller = new AbortController();
    void request<{ channels: Channel[] }>(
      "/channels",
      "GET",
      undefined,
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted && (account?.id ?? null) === viewer)
          catalog = { viewer, rows: result.channels };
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
    feedSignal = controller.signal;
    paging = false;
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
      view: saved ? "saved" : homeFeed ? view : "latest",
      channel: channelSlug,
      author: profileName,
      q: discover ? query : "",
      type: homeFeed || discover || channelSlug ? type : "",
      status: homeFeed || discover || channelSlug ? status : "",
      sort: homeFeed || discover || channelSlug ? sort : "",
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
    const anchor = pendingReturn;
    if (anchor)
      signal.addEventListener(
        "abort",
        () => {
          if (pendingReturn === anchor) cancelReturn();
        },
        { once: true },
      );
    loading = true;
    error = "";
    page = 1;
    more = false;
    let sameDiscussion = false;
    try {
      if (state.path.startsWith("/p/")) {
        const detail = request<{ post: Post }>(
          `/posts/${encodeURIComponent(state.path.slice(3))}`,
          "GET",
          undefined,
          signal,
        );
        // Only a deliberate selection from the visible list can start this
        // overlap. The detail request has priority; reply data still waits for it.
        if (prepareRendererFor === state.path) {
          prepareRendererFor = "";
          const module = loadThreadModule();
          selectedThreadModule = module;
          // If the post is denied or the reader leaves, no await block mounts.
          // Observe the rejection now, but keep the original visible error.
          void module.catch(() => {});
        }
        const result = await detail;
        if (!signal.aborted) {
          sameDiscussion = thread?.id === result.post.id;
          thread = viewedPost(result.post, state.viewer);
        }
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
        let people: Promise<{ people: Person[] }> | undefined;
        if (state.path === "/discover") {
          const name = state.query.replace(/^@/, "");
          if (usernamePrefixPattern.test(name))
            people = request(
              `/people?${params({ q: name })}`,
              "GET",
              undefined,
              signal,
            );
        }
        let discussions: Promise<{ posts: Post[]; next: boolean }> | undefined;
        const shouldLoad =
          (state.path === "/" && Boolean(state.viewer)) ||
          ["/discussions", "/saved"].includes(state.path) ||
          /^\/(?:c\/|@)/.test(state.path) ||
          (state.path === "/discover" && Boolean(state.query));
        if (
          shouldLoad &&
          (state.viewer ||
            (state.path !== "/saved" &&
              !(
                (state.path === "/" || state.path === "/discussions") &&
                view === "friends"
              )))
        ) {
          discussions = request(
            `/posts?${params(currentFeed())}`,
            "GET",
            undefined,
            signal,
          );
        }
        if (state.path === "/discover") {
          // Both reads are independent. Observe an early discussion failure,
          // but preserve the people lookup's error priority and atomic results.
          void discussions?.catch(() => {});
          const result = await people;
          if (signal.aborted) return;
          matches = result?.people ?? [];
        }
        if (discussions) {
          const result = await discussions;
          if (!signal.aborted) {
            posts = result.posts.map((post) => viewedPost(post, state.viewer));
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
        if (anchor && !signal.aborted)
          requestAnimationFrame(() => restoreTitle(anchor, signal));
        if (
          !signal.aborted &&
          !focusDiscussion(error ? "discussion-error" : undefined)
        ) {
          if (location.hash) {
            // A count refresh is not a new visit to an old reply link.
            if (!sameDiscussion) revealFragment();
          } else if (shouldFocus) {
            if (
              !pendingListFocus ||
              document.activeElement === pendingListFocus.from ||
              (document.activeElement === document.body &&
                !pendingListFocus.from?.isConnected)
            )
              mainHeading?.focus();
            shouldFocus = false;
            pendingListFocus = null;
          }
        }
      }
    }
  }

  // History holds an opaque handle, never a viewer or filter values.
  // Reloads and entries outside the last 16 edited use the defaults.
  const latestEntries = new Map<
    string,
    { type: string; status: string; sort: string; open: boolean }
  >();
  let latestOwner: string | undefined;
  let latestRevision = 0;

  function syncLatestOwner() {
    const viewer = account?.feedEnabled ? account.id : undefined;
    if (viewer !== latestOwner || latestRevision !== sessionRevision) {
      latestEntries.clear();
      latestOwner = viewer;
      latestRevision = sessionRevision;
    }
    return viewer;
  }

  // Forget old entries even away from Latest. Check again synchronously on
  // access: a navigation can precede the effect after a session transition.
  $effect(() => {
    syncLatestOwner();
  });

  function rememberLatestFilters() {
    if (!syncLatestOwner() || !home || view !== "latest") return;
    try {
      const entry = history.state;
      if (entry != null && Object.getPrototypeOf(entry) !== Object.prototype)
        return;
      let key = entry?.latestEntry;
      if (!latestEntries.has(key)) {
        key = crypto.randomUUID();
        history.replaceState({ ...entry, latestEntry: key }, "");
      }
      latestEntries.delete(key);
      latestEntries.set(key, { type, status, sort, open: filtersOpen });
      if (latestEntries.size > 16) {
        const oldest = latestEntries.keys().next().value;
        if (oldest) latestEntries.delete(oldest);
      }
    } catch {
      // Filtering still works if the browser declines a history update.
    }
  }

  // Restore only view intent before the ordinary page-one request. Never
  // replay cards, viewer permissions or a previous pagination depth.
  function restoreLatestFilters() {
    if (!syncLatestOwner() || !home || view !== "latest") return;
    let saved;
    try {
      saved = latestEntries.get(history.state?.latestEntry);
    } catch {
      // Use the default filters when history is unavailable.
    }
    type = saved?.type ?? "";
    status = saved?.status ?? "";
    sort = saved?.sort ?? "";
    filtersOpen = saved?.open ?? false;
  }

  function updateLocation(fromCard = false) {
    // Browser Back can change the route without firing the dialog's Cancel.
    // Invalidate this confirmation even if Forward returns to the same URL.
    closePetition();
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
      const connection = (
        navigator as Navigator & { connection?: { saveData?: boolean } }
      ).connection;
      selectedThreadModule = undefined;
      prepareRendererFor =
        fromCard &&
        account &&
        !connection?.saveData &&
        nextPath.startsWith("/p/") &&
        posts.some((post) => post.id === nextPath.slice(3))
          ? nextPath
          : "";
      posts = [];
      thread = null;
      profile = null;
      matches = [];
      type = "";
      status = "";
      sort = "";
      filtersOpen = false;
    }
    if (!nextPath.startsWith("/messages/")) activeChat = false;
    path = nextPath;
    query = new URLSearchParams(location.search).get("q") ?? "";
    searchValue = query;
    view = viewFromLocation();
    if (accountMenu) accountMenu.open = false;
  }

  // A single same-document round trip, never a stored position or card.
  type LatestAnchor = {
    path: string;
    top: number;
    keyboard: boolean;
    session: number;
    filters: string;
  };
  let latestOrigin: LatestAnchor | undefined;
  let pendingReturn: LatestAnchor | undefined;

  function latestIntent() {
    return home &&
      location.search === "?view=latest" &&
      !location.hash &&
      account?.feedEnabled
      ? JSON.stringify([type, status, sort, filtersOpen])
      : "";
  }

  function cancelReturn() {
    pendingReturn = undefined;
  }

  function restoreTitle(anchor: LatestAnchor, signal: AbortSignal) {
    if (pendingReturn !== anchor) return;
    cancelReturn();
    if (
      signal.aborted ||
      error ||
      document.hidden ||
      page !== 1 ||
      anchor.session !== sessionRevision ||
      latestIntent() !== anchor.filters ||
      document.activeElement !== document.body
    )
      return;
    const title = Array.from(
      document.querySelectorAll<HTMLAnchorElement>("article.post-card h2 a"),
    ).find((link) => link.pathname === anchor.path);
    if (!title) return;
    const rect = title.getBoundingClientRect();
    const padding = getComputedStyle(document.documentElement);
    const min = parseFloat(padding.scrollPaddingTop) || 8;
    const max =
      innerHeight -
      (parseFloat(padding.scrollPaddingBottom) || 8) -
      rect.height;
    const top = Math.max(min, Math.min(max, anchor.top));
    window.scrollBy(0, rect.top - top);
    if (anchor.keyboard) title.focus({ preventScroll: true });
  }

  function focusDiscussion(fallback?: string) {
    const pending = pendingDiscussionFocus;
    if (!pending || pending.href !== location.href) return false;
    const target = document.getElementById(
      fallback ??
        (location.hash === "#replies" ? "replies" : "discussion-title"),
    );
    if (!target) return false;
    pendingDiscussionFocus = null;
    // Respect focus the reader moved elsewhere during the fetch. Do not scroll
    // to the old target either.
    const active = document.activeElement;
    if (!active || active === document.body || active === pending.from)
      target.focus();
    return true;
  }

  function channelDestination() {
    return location.pathname === "/discover" && location.hash === "#channels";
  }

  // The catalog and people load independently. Honor a Channels visit once,
  // when the heading mounts or an existing list is selected, unless the
  // reader has since taken over Search (including caret or IME activity).
  function focusChannels(heading: HTMLElement) {
    // A cached catalog can mount briefly before the people read starts.
    void tick().then(() => {
      if (
        !heading.isConnected ||
        loading ||
        !channelDestination() ||
        !pendingListFocus
      )
        return;
      pendingListFocus = null;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView();
    });
  }

  function revealFragment() {
    const target = document.getElementById(location.hash.slice(1));
    if (!target) return;
    if (channelDestination()) focusChannels(target);
    else target.scrollIntoView();
  }

  function navigate(url: string, fromCard = false) {
    latestOrigin = undefined;
    cancelReturn();
    if (url === location.pathname + location.search + location.hash) {
      if (accountMenu) accountMenu.open = false;
      if (channelDestination()) {
        pendingListFocus = { from: document.activeElement };
        revealFragment();
      }
      if (location.pathname.startsWith("/p/") && location.hash === "#replies")
        document.getElementById("replies")?.focus();
      return;
    }
    const from = document.activeElement;
    // A native skip link creates an entry without copying our view intent.
    // Snapshot it only when actually leaving the filtered view.
    if (
      location.hash === "#main" &&
      url !== location.pathname + location.search &&
      history.state === null
    )
      rememberLatestFilters();
    history.pushState({}, "", url);
    const discussionNavigation =
      location.pathname.startsWith("/p/") &&
      (!location.hash || location.hash === "#replies");
    pendingDiscussionFocus = discussionNavigation
      ? { href: location.href, from }
      : null;
    shouldFocus = !location.hash && !discussionNavigation;
    // Feed tabs, like Search, can stay interactive while a route read is
    // pending. Only finish the heading move if the reader hasn't moved on.
    pendingListFocus =
      (shouldFocus &&
        ["/", "/discussions", "/discover"].includes(location.pathname)) ||
      channelDestination()
        ? { from }
        : null;
    focusAuthHeading = path !== location.pathname && shouldFocus;
    // Home tabs share live filters. Latest can inherit a selection without
    // the reader ever touching a control on that entry.
    const fromOtherTab = home && view !== "latest";
    updateLocation(fromCard);
    if (fromOtherTab && (type || status || sort || filtersOpen))
      rememberLatestFilters();
    if (!location.hash) window.scrollTo(0, 0);
    if (discussionNavigation || location.hash)
      void tick().then(() => {
        if (!focusDiscussion() && location.hash) revealFragment();
      });
  }

  // Editable controls also match :focus-visible after a click or tap.
  // Mark only the field directly targeted, not every subsequent focus.
  function pointField(event: PointerEvent) {
    cancelReturn();
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      !(event.target instanceof Element)
    )
      return;
    // A tap need not focus a button in every browser.
    if (homeFeed) cancelListFocus();
    const field =
      event.target.closest("input, textarea, select, button") ??
      event.target.closest("label")?.control;
    if (
      field?.matches(
        "textarea, select, input:not([type=checkbox], [type=radio])",
      )
    )
      field.setAttribute("data-pointer-focus", "");
  }

  function clearPointedField(event: Event) {
    if (event.target instanceof Element)
      event.target.removeAttribute("data-pointer-focus");
  }

  function intercept(event: MouseEvent) {
    if (event.target instanceof Element) {
      for (const menu of document.querySelectorAll<HTMLDetailsElement>(
        "details[data-dismissable][open]",
      )) {
        if (!menu.contains(event.target)) menu.open = false;
      }
    }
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
    const filters = latestIntent();
    const origin =
      filters &&
      !loading &&
      !link.hash &&
      !link.search &&
      link.matches("article.post-card h2 a") &&
      link.pathname.startsWith("/p/")
        ? {
            path: link.pathname,
            top: link.getBoundingClientRect().top,
            // Firefox reports detail=1 on Enter, with an empty pointer type.
            keyboard:
              event.detail === 0 ||
              ("pointerType" in event && event.pointerType === ""),
            session: sessionRevision,
            filters,
          }
        : undefined;
    navigate(
      link.pathname + link.search + link.hash,
      Boolean(link.closest("article.post-card")),
    );
    latestOrigin = origin;
  }

  function setTheme(next: string) {
    theme = next;
    try {
      localStorage.setItem("decognito-theme", next);
    } catch {
      /* Theme still works. */
    }
  }

  function announce(text: string) {
    toast = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast = "";
    }, 4500);
  }

  function open(
    next: NonNullable<typeof modal> | "join" | "signin",
    post: Post | null = null,
    subject: ReportSubject | null = null,
  ) {
    if (next === "join" || next === "signin") {
      if (!authMode)
        authReturn = location.pathname + location.search + location.hash;
      close();
      navigate(next === "join" ? "/join" : "/sign-in");
      return;
    }
    const version = ++modalVersion;
    selectedPost = post;
    selectedSubject = subject;
    modal = null;
    actionError = "";
    reportReason = "";
    void tick().then(() => {
      if (modalVersion === version) modal = next;
    });
  }

  function close() {
    modalVersion++;
    modal = null;
    selectedPost = null;
    selectedSubject = null;
  }

  function closePetition() {
    if (modal === "delete" || modal === "report") close();
  }

  function cancelPetition(event: MouseEvent) {
    const trigger = document.activeElement;
    // Match Escape for keyboard Cancel: let the browser restore this dialog's
    // opener before the dialog unmounts. Never schedule a later focus move.
    if (
      modal === "report" &&
      event.detail === 0 &&
      trigger === event.currentTarget
    )
      trigger?.closest("dialog")?.close();
    closePetition();
  }

  function gate(next: "compose" | "report", post: Post | null = null) {
    open(account ? next : "signin", post);
  }

  function reportSubject(subject: ReportSubject) {
    open(account ? "report" : "signin", null, subject);
  }

  function acceptAccount(next: Account) {
    closePetition();
    sessionRevision++;
    sessionError = "";
    account = next;
    signedOutKnown = false;
    ready = true;
  }

  function authenticated(next: Account) {
    acceptAccount(next);
    const destination =
      authMode === "signin" && next.feedEnabled ? authReturn : "/";
    authReturn = "/";
    navigate(destination);
    announce(`You’re in, @${next.username}.`);
    refresh++;
  }

  function signedOut() {
    closePetition();
    sessionRevision++;
    sessionError = "";
    ready = true;
    account = null;
    signedOutKnown = true;
    refresh++;
    navigate("/");
    announce("Signed out.");
  }

  async function mutate(id: string, action: string, payload: unknown) {
    if (!account) {
      open("signin");
      return;
    }
    if (pendingPosts.has(id)) return;
    const viewer = account.id;
    pendingPosts = new Set([...pendingPosts, id]);
    try {
      await request(`/posts/${id}/${action}`, "PUT", payload);
      if (account?.id !== viewer) return;
      if (
        action === "preferences" &&
        payload &&
        typeof payload === "object" &&
        ("muted" in payload || saved)
      ) {
        refresh++;
      } else {
        const result = await request<{ post: Post }>(`/posts/${id}`);
        if (account?.id !== viewer) return;
        posts = posts.map((post) =>
          post.id === id ? viewedPost(result.post, viewer) : post,
        );
        if (thread?.id === id) thread = viewedPost(result.post, viewer);
      }
    } catch (cause) {
      if (account?.id === viewer) announce(message(cause));
    } finally {
      pendingPosts = new Set([...pendingPosts].filter((item) => item !== id));
    }
  }

  async function petition(event: SubmitEvent) {
    event.preventDefault();
    if (!petitionKey || actionBusy || !account) return;
    const key = petitionKey;
    const post = selectedPost?.id;
    const endpoint = reportPath;
    const deleting = modal === "delete";
    if (deleting ? !post : !endpoint) return;
    const viewer = account.id;
    const session = sessionRevision;
    const version = modalVersion;
    const route = location.href;
    const sameViewer = () =>
      sessionRevision === session && account?.id === viewer;
    const stillOpen = () =>
      sameViewer() &&
      version === modalVersion &&
      key === petitionKey &&
      route === location.href;

    pendingPetitions = new Set(pendingPetitions).add(key);
    actionError = "";
    try {
      if (deleting) await request(`/posts/${post}`, "DELETE");
      else
        await request(endpoint, "POST", {
          reason: reportReason,
        });
      if (!sameViewer()) return;
      if (!stillOpen()) {
        // Dismissing the dialog does not undo a submitted write. Reconcile
        // only the removed discussion, never a newer editor or route.
        if (deleting) {
          if (postId === post && thread?.id === post) refresh++;
          else if (posts.some((item) => item.id === post))
            posts = posts.filter((item) => item.id !== post);
        }
        return;
      }
      close();
      if (deleting && postId === post) navigate("/");
      announce(deleting ? "Discussion deleted." : "Report recorded.");
      if (deleting || post) refresh++;
    } catch (cause) {
      if (stillOpen()) actionError = message(cause);
    } finally {
      const remaining = new Set(pendingPetitions);
      remaining.delete(key);
      pendingPetitions = remaining;
    }
  }

  // Public bios are one paragraph. WebKit can force a new line for
  // these separators even when ordinary whitespace collapses.
  function displayBio(bio: string) {
    return bio.replace(/[\u2028\u2029]+/gu, " ");
  }

  function socialPending(kind: "channel" | "friend", target: string) {
    return pendingSocial.has(`${kind}:${account?.id}:${target}`);
  }

  async function channelAction(slug: string, values: Record<string, boolean>) {
    if (!account) {
      open("signin");
      return;
    }
    const owner = account.id;
    const key = `channel:${owner}:${slug}`;
    const subscription = values.subscribed !== undefined;
    if (subscription && pendingSocial.has(key)) return;
    if (subscription) pendingSocial = new Set(pendingSocial).add(key);
    try {
      await request(`/channels/${slug}`, "PUT", values);
      if (account?.id !== owner) return;
      if (subscription) {
        if (catalog.viewer === owner)
          catalog.rows = catalog.rows.map((item) =>
            item.slug === slug
              ? { ...item, subscribed: Boolean(values.subscribed) }
              : item,
          );
        announce(
          values.subscribed ? "Channel subscribed." : "Channel unsubscribed.",
        );
      }
      refresh++;
    } catch (cause) {
      if (account?.id === owner) announce(message(cause));
    } finally {
      if (subscription) {
        const next = new Set(pendingSocial);
        next.delete(key);
        pendingSocial = next;
      }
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
    const owner = account.id;
    const key = `friend:${owner}:${name}`;
    if (action === "friend" && pendingSocial.has(key)) return;
    if (action === "friend") pendingSocial = new Set(pendingSocial).add(key);
    try {
      await request(`/people/${name}/${action}`, "PUT", { active });
      if (account?.id !== owner) return;
      if (action === "friend" && profile?.username === name)
        profile = {
          ...profile,
          added: active,
          mutual: active && profile.mutual,
        };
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
      if (account?.id === owner) announce(message(cause));
    } finally {
      if (action === "friend") {
        const next = new Set(pendingSocial);
        next.delete(key);
        pendingSocial = next;
      }
    }
  }

  async function loadMore(event: MouseEvent) {
    const signal = feedSignal;
    if (!signal || signal.aborted || paging || loading || !more) return;
    const viewer = account?.id;
    const nextPage = page + 1;
    const trigger = event.detail === 0 ? event.currentTarget : null;
    paging = true;
    try {
      const results = await request<{ posts: Post[]; next: boolean }>(
        `/posts?${params({ ...currentFeed(), page: String(nextPage) })}`,
        "GET",
        undefined,
        signal,
      );
      if (signal.aborted || account?.id !== viewer) return;
      const loaded = new Set(posts.map((post) => post.id));
      const firstNewIndex = posts.length;
      const added = results.posts
        .filter((post) => !loaded.has(post.id))
        .map((post) => viewedPost(post, viewer));
      const ownedFocus = document.activeElement === trigger;
      posts = [...posts, ...added];
      more = results.next;
      page = nextPage;
      await tick();
      // Keep keyboard readers with the results they requested, rather than
      // leaving them after the new cards or dropping focus when the last-page
      // button disappears. Never reclaim focus moved elsewhere during loading.
      if (
        !signal.aborted &&
        ownedFocus &&
        (document.activeElement === trigger ||
          document.activeElement === document.body)
      ) {
        if (added.length)
          postList
            .querySelectorAll<HTMLAnchorElement>(".post-card h2 a")
            [firstNewIndex]?.focus();
        else if (!more) feedEnd?.focus();
      }
    } catch (cause) {
      if (!signal.aborted) announce(message(cause));
    } finally {
      if (!signal.aborted) paging = false;
    }
  }

  function cancelListFocus() {
    if (!pendingListFocus) return;
    pendingListFocus = null;
    shouldFocus = false;
  }

  function onSearchKey(event: KeyboardEvent) {
    // Moving the caret or selecting text need not fire an input event.
    if (
      event.key.startsWith("Arrow") ||
      event.key === "Home" ||
      event.key === "End" ||
      ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a")
    )
      cancelListFocus();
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
            ? "Search"
            : messages
              ? "Chats"
              : settings
                ? "Settings"
                : "Public conversations"))}</title
  >
</svelte:head>
<svelte:window
  onclick={intercept}
  onpointerdown={pointField}
  onpointercancel={clearPointedField}
  onfocusout={clearPointedField}
  onwheel={cancelReturn}
  onpagehide={() => {
    latestOrigin = undefined;
    cancelReturn();
  }}
  onfocusin={(event) => {
    if (event.target !== document.body) cancelReturn();
    // A reader may move away and back before results arrive. Remember the
    // transfer; comparing only the final active element would lose that intent.
    if (
      pendingListFocus &&
      event.target instanceof HTMLElement &&
      event.target !== document.body &&
      event.target !== pendingListFocus.from
    )
      cancelListFocus();
  }}
  onpopstate={() => {
    const origin = latestOrigin;
    latestOrigin = undefined;
    cancelReturn();
    const returning = origin && path === origin.path && thread?.id === postId;
    const wasLatest = home && view === "latest";
    cancelListFocus();
    pendingDiscussionFocus = null;
    updateLocation();
    // Fragment-only traversal within Latest should only move browser focus.
    if (!wasLatest) restoreLatestFilters();
    if (returning && latestIntent() === origin.filters) pendingReturn = origin;
  }}
  onkeydown={(event) => {
    cancelReturn();
    // Tab can move between native date segments without blurring the input.
    // It can also follow a cancelled tap on a label.
    if (event.key === "Tab")
      document
        .querySelectorAll("[data-pointer-focus]")
        .forEach((field) => field.removeAttribute("data-pointer-focus"));
    if (event.key === "Escape") {
      const activeMenu = document.activeElement?.closest<HTMLDetailsElement>(
        "details[data-dismissable][open], details.inline-discovery[open]",
      );
      const menu = activeMenu ?? (accountMenu?.open ? accountMenu : null);
      if (menu) {
        menu.open = false;
        menu.querySelector("summary")?.focus();
      }
    }
    if (
      event.key.toLowerCase() === "k" &&
      event.ctrlKey !== event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      !event.isComposing &&
      !event.defaultPrevented &&
      feedOn &&
      !modal
    ) {
      event.preventDefault();
      if (!discover) navigate("/discover");
      // The shortcut starts typing, unlike a link to the Search page.
      // Focus as soon as the field mounts, without waiting for results.
      cancelListFocus();
      void tick().then(() => {
        searchBox?.removeAttribute("data-pointer-focus");
        searchBox?.focus();
      });
    }
  }}
/>

<a class="skip" href="#main">Skip to content</a>

{#snippet navigation()}
  {#if feedOn}<a
      href={account ? "/" : "/discussions"}
      aria-current={homeFeed ? "page" : undefined}
    >
      <House size={18} /> Home
    </a>{/if}
  <a href="/messages" aria-current={messages ? "page" : undefined}>
    <MessageCircle size={18} /> Chats
  </a>
{/snippet}

{#snippet findPeople()}
  <div class="find-people">
    <a href="/discover">
      <UserRoundPlus size={19} /><span>
        <strong>Find a friend</strong><small>Look up a username.</small>
      </span><ChevronRight size={16} />
    </a>
    <a href="/discover#channels">
      <Hash size={19} /><span>
        <strong>Shared interests</strong><small>Browse public channels.</small>
      </span><ChevronRight size={16} />
    </a>
    <a href="/messages">
      <MessageCircle size={19} /><span>
        <strong>Matchmaking</strong><small>Not available yet.</small>
      </span><ChevronRight size={16} />
    </a>
  </div>
{/snippet}

{#snippet policyLinks()}
  <nav aria-label="About Decognito">
    <a href="/about">About</a><a href="/privacy">Privacy</a><a href="/terms">
      Terms
    </a><a href="/rules">Community principles</a><a href="/security">
      Security
    </a><a href="/support">Support us</a>
  </nav>
{/snippet}

{#snippet personRow(person: Person)}
  <a class="person-row" href={`/@${person.username}`}>
    <Avatar name={person.username} />
    <span>
      <strong>@{person.username}</strong>
      {#if person.bio}<small dir="auto">
          {displayBio(person.bio)}
        </small>{:else if person.channels.length}<small>
          #{person.channels[0]}
        </small>{/if}
    </span>
    <ChevronRight size={16} />
  </a>
{/snippet}

{#snippet postCards()}
  <div class="posts" bind:this={postList}>
    {#each posts as item (item.id)}
      <PostCard
        post={item}
        permissionViewer={item.permissionViewer}
        pending={pendingPosts.has(item.id)}
        keepBookmarkFocus={home}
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
      aria-disabled={loading || paging}
      onclick={loadMore}
    >
      Load more <ChevronDown size={16} />
    </button>
  {:else if page > 1}
    <p class="muted" tabindex="-1" bind:this={feedEnd}>No more posts.</p>
  {/if}
{/snippet}

{#snippet filters(explainFeed = false)}
  {#if filtersOpen}
    <div class="filter-panel" onchange={rememberLatestFilters}>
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
      {#if explainFeed}
        <details class="feed-ranking-help">
          <summary>How your feed works</summary>
          <p>
            By default, World and Interests rank recent discussions using age
            and votes. Interests also gives a boost to channels you choose to
            follow. Your browsing history is not used to rank discussions.
            Latest puts new posts first.
          </p>
        </details>
      {/if}
    </div>
  {/if}
{/snippet}

{#if sessionError && !authMode}
  <main id="main" class="auth-page">
    <div class="panel stack">
      <h1>Couldn’t confirm your session.</h1>
      <p class="error" role="alert">{sessionError}</p>
      <button class="button primary" onclick={initialize}>Try again</button>
    </div>
  </main>
{:else if authMode}
  {#key authMode}
    {#await import("./Auth.svelte")}
      <main id="main" class="auth-page">
        <p class="loading" role="status">Loading…</p>
      </main>
    {:then { default: Auth }}
      <Auth
        mode={authMode}
        focusOnOpen={focusAuthHeading}
        signedIn={ready && Boolean(account?.id)}
        registrationClosed={signedOutKnown && registrationOpen === false}
        channels={catalog.viewer === null ? catalog.rows : channels}
        registered={acceptAccount}
        finish={authenticated}
      />
    {:catch}
      <main id="main" class="auth-page">
        <p class="error" role="alert">
          Couldn’t open the account form. Reload the page to try again.
        </p>
      </main>
    {/await}
  {/key}
{:else if landing}
  <Landing
    showCog={signedOutKnown}
    pending={!ready}
    registrationClosed={registrationOpen === false}
  />
{:else}
  <div class="product-shell">
    <header class="site-header">
      <div class="site-header-inner">
        <a class="wordmark" href="/" aria-label="Decognito home">decognito</a>
        <nav class="desktop-navigation" aria-label="Primary">
          {@render navigation()}
        </nav>
        {#if account}
          <details
            class="account-menu"
            data-dismissable
            bind:this={accountMenu}
          >
            <summary class="icon-button" aria-label="Profile and settings">
              <Avatar name={account.username} />
            </summary>
            <nav class="popup account-links" aria-label="Account">
              {#if feedOn}<a href={`/@${account.username}`}>Your profile</a><a
                  href="/saved"
                >
                  Saved
                </a><a href="/discover#channels">Channels</a>{/if}
              <a href="/settings">Settings</a><a href="/support">Support us</a>
            </nav>
          </details>
        {:else if signedOutKnown}
          <a href="/sign-in" class="text-button">Sign in</a>
        {/if}
      </div>
    </header>

    <div
      class="product-content"
      class:with-discovery={homeFeed && feedOn && posts.length > 0}
    >
      <main
        id="main"
        class="main-column"
        class:chats-page={messages}
        class:active-chat={messages && activeChat}
        tabindex="-1"
      >
        {#if demo}<p class="eyebrow demo-note">Fictional preview data</p>{/if}
        {#if homeFeed && feedOn}
          {#if showWelcome}
            <h1 class="home-welcome" tabindex="-1" bind:this={mainHeading}>
              Well, hello stranger.
            </h1>
            {@render findPeople()}
          {/if}
          <div class="page-heading feed-heading">
            {#if showWelcome}<h2>Discussions</h2>{:else}<h1
                tabindex="-1"
                bind:this={mainHeading}
              >
                Discussions
              </h1>{/if}
            <div class="button-row">
              <a
                href="/discover"
                class="icon-button"
                aria-label="Search"
                title="Search"
              >
                <Search size={19} />
              </a>
              <button
                class="icon-button"
                aria-label="New post"
                title="New post"
                disabled={!ready}
                onclick={() => gate("compose")}
              >
                <Plus size={21} />
              </button>
            </div>
          </div>
          <div class="feed-toolbar">
            <nav class="view-tabs" aria-label="Feed views">
              {#each tabs as tab (tab.key)}
                <a
                  href={`${publicFeed ? "/discussions" : "/"}?view=${tab.key}`}
                  aria-current={view === tab.key ? "page" : undefined}
                >
                  {tab.label}
                </a>
              {/each}
            </nav>
            <div class="feed-secondary">
              <button
                class="icon-button filter-button"
                aria-label="Filter posts"
                title="Filter posts"
                aria-expanded={filtersOpen}
                onclick={() => {
                  filtersOpen = !filtersOpen;
                  rememberLatestFilters();
                }}
              >
                <SlidersHorizontal size={18} />
              </button>
              {#if posts.length}<details class="inline-discovery">
                  <summary>
                    <ChevronRight size={16} aria-hidden="true" />Find people
                  </summary>{@render findPeople()}
                </details>{/if}
              <a class="text-button" href="/saved">
                <Bookmark size={17} /> Saved
              </a>
            </div>
          </div>
          {@render filters(true)}
        {:else if discover && feedOn}
          <div class="page-heading discovery-heading">
            <div>
              <h1 tabindex="-1" bind:this={mainHeading}>Search</h1>
              <p id="search-scope">People, channels and public discussions.</p>
            </div>
          </div>
          <form class="search-form" role="search" onsubmit={search}>
            <input
              type="search"
              aria-label="Search Decognito"
              aria-describedby="search-scope"
              placeholder="Try @username"
              bind:this={searchBox}
              onkeydown={onSearchKey}
              onpointerdown={cancelListFocus}
              oninput={cancelListFocus}
              oncompositionstart={cancelListFocus}
              bind:value={searchValue}
              maxlength="100"
            /><button
              type="submit"
              class="button primary"
              aria-label="Search"
              title="Search"
            >
              <Search size={20} />
            </button>
          </form>
          {#if query}
            <div class="discussion-tools">
              <button
                class="text-button discovery-filter"
                aria-expanded={filtersOpen}
                aria-describedby={!filtersOpen && discussionOptions
                  ? "active-options"
                  : undefined}
                onclick={() => (filtersOpen = !filtersOpen)}
              >
                <SlidersHorizontal size={17} /> Filter discussions
              </button>
              {#if !filtersOpen && discussionOptions}
                <span id="active-options">{discussionOptions}</span>
              {/if}
            </div>
            {@render filters()}
          {/if}
        {:else if messages}
          <div class="page-heading discovery-heading">
            <div><h1 tabindex="-1" bind:this={mainHeading}>Chats</h1></div>
          </div>
          {#if account && !demo}
            {@const chatAccount = account.id}
            {#key chatAccount}
              <LazyPanel
                load={() => import("./PrivateChats.svelte")}
                label="chats"
              >
                {#snippet children({ default: PrivateChats })}
                  <PrivateChats
                    accountId={chatAccount}
                    chatId={chatRoute}
                    {feedOn}
                    {navigate}
                    activeChange={(active) => (activeChat = active)}
                    reportAccount={(username) =>
                      reportSubject({ kind: "account", username })}
                  />
                {/snippet}
              </LazyPanel>
            {/key}
          {:else}
            <div class="discovery-notice">
              <h2>Private messaging is in development</h2>
              <p>Matchmaking isn’t available yet.</p>
              {#if feedOn}
                <a href="/discover" class="button primary">Find a friend</a>
              {:else}
                <a href="/settings" class="button subtle">Settings</a>
              {/if}
            </div>
          {/if}
          <LocalChatPrivacy />
        {:else if settings}
          <div class="page-heading settings-heading">
            <div><h1 tabindex="-1" bind:this={mainHeading}>Settings</h1></div>
          </div>
          <LazyPanel load={() => import("./Settings.svelte")} label="settings">
            {#snippet children({ default: Settings })}
              <Settings
                {account}
                change={(updated) => (account = updated)}
                {signedOut}
                {theme}
                {setTheme}
                interestsChanged={() => refresh++}
              />
            {/snippet}
          </LazyPanel>
        {:else if saved && feedOn}
          <div class="page-heading discovery-heading">
            <div>
              <h1 tabindex="-1" bind:this={mainHeading}>Saved</h1>
              <p>Discussions you’d like to come back to.</p>
            </div>
          </div>
        {:else if channelSlug && feedOn}
          {#if channel}
            <div class="page-heading discovery-heading channel-heading">
              <div>
                <h1 tabindex="-1" bind:this={mainHeading}>#{channel.slug}</h1>
                <p>{channel.description}</p>
              </div>
              <button
                class="button primary"
                aria-label="New post"
                title="New post"
                onclick={() => gate("compose")}
              >
                <Plus size={18} /> <span>New post</span>
              </button>
            </div>
            <div class="button-row channel-controls">
              <button
                class="button subtle"
                aria-pressed={channel.subscribed}
                aria-disabled={socialPending("channel", channel.slug)}
                aria-busy={socialPending("channel", channel.slug)}
                onclick={() =>
                  channelAction(channel.slug, {
                    subscribed: !channel.subscribed,
                  })}
              >
                {channel.subscribed ? "Subscribed" : "Subscribe"}
              </button>
              {#if socialPending("channel", channel.slug)}
                <span class="muted" role="status">Updating subscription…</span>
              {/if}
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
                aria-label="Filter"
                title="Filter"
                aria-expanded={filtersOpen}
                onclick={() => (filtersOpen = !filtersOpen)}
              >
                <SlidersHorizontal size={17} /> <span>Filter</span>
              </button>
            </div>
            {@render filters()}
          {:else if ready && channels.length}
            <div class="page-heading discovery-heading">
              <div>
                <h1 tabindex="-1" bind:this={mainHeading}>
                  Channel unavailable
                </h1>
              </div>
            </div>
            <a class="button subtle" href="/discover#channels">
              Browse channels
            </a>
          {/if}
        {:else if profileName && feedOn}
          {#if profile}
            <div class="profile">
              <div class="account-identity">
                <Avatar name={profile.username} />
                <div>
                  <h1 tabindex="-1" bind:this={mainHeading}>
                    @{profile.username}
                  </h1>
                  <small>
                    Joined {new Date(profile.joined).toLocaleDateString(
                      undefined,
                      { month: "long", year: "numeric", timeZone: "UTC" },
                    )}
                  </small>
                </div>
              </div>
              {#if profile.bio}<p class="profile-bio" dir="auto">
                  {displayBio(profile.bio)}
                </p>{/if}
              <div class="profile-stats">
                <span>
                  Added by {profile.friends}
                  {profile.friends === 1 ? "person" : "people"}
                </span>
                {#if profile.blocked}
                  <span>
                    {profile.posts}
                    {profile.posts === 1 ? "post" : "posts"}
                  </span>{/if}
                {#if typeof profile.upvotes === "number"}
                  <span>Profile score {profile.upvotes}</span>
                {/if}
              </div>
              {#if profile.mutual}<p class="relationship">
                  You added each other
                </p>{/if}
              {#if account?.username !== profile.username}
                <div class="button-row profile-actions">
                  {#if !profile.blocked}<button
                      class="button"
                      class:primary={!profile.added}
                      class:subtle={profile.added}
                      aria-disabled={socialPending("friend", profile.username)}
                      aria-busy={socialPending("friend", profile.username)}
                      onclick={() =>
                        personAction(
                          profile!.username,
                          "friend",
                          !profile!.added,
                        )}
                    >
                      {profile.added ? "Remove friend" : "Add friend"}
                    </button>{/if}
                  {#if socialPending("friend", profile.username)}
                    <span class="muted" role="status">
                      Updating friendship…
                    </span>
                  {/if}
                  <button
                    class="button profile-safety"
                    onclick={() =>
                      personAction(
                        profile!.username,
                        "block",
                        !profile!.blocked,
                      )}
                  >
                    {profile.blocked ? "Unblock" : "Block"}
                  </button>
                  {#if !profile.blocked}
                    <button
                      class="button subtle"
                      onclick={() =>
                        reportSubject({
                          kind: "account",
                          username: profile!.username,
                        })}
                    >
                      Report account
                    </button>
                  {/if}
                </div>
              {/if}
            </div>
            {#if !profile.blocked}
              <h2 class="profile-posts">
                Public posts <span>{profile.posts}</span>
              </h2>
            {/if}
          {/if}
        {:else if postId}
          <a
            class="return-link text-button"
            href={feedOn ? (account ? "/" : "/discussions") : "/messages"}
          >
            <ArrowLeft size={17} />
            {feedOn ? "Back to discussions" : "Chats"}
          </a>
          {#if thread}
            <PostCard
              post={thread}
              permissionViewer={thread.permissionViewer}
              pending={pendingPosts.has(thread.id)}
              full
              {account}
              {mutate}
              edit={(item) => open("edit", item)}
              remove={(item) => open("delete", item)}
              report={(item) => gate("report", item)}
              {announce}
            />
            <section class="thread panel stack" aria-labelledby="replies">
              <h2 id="replies" tabindex="-1">
                <MessageCircle size={19} /> Replies
              </h2>
              {#key thread.id}
                {#await selectedThreadModule ?? loadThreadModule()}
                  <p class="loading" role="status">Loading replies…</p>
                {:then { default: Thread }}
                  <Thread
                    id={thread.id}
                    {account}
                    signin={() => open("signin")}
                    report={(reply) =>
                      reportSubject({ kind: "reply", post: thread!.id, reply })}
                    changed={() => {
                      refresh++;
                    }}
                  />
                {:catch}
                  <p class="error" role="alert">
                    Couldn’t open replies. Reload the page to try again.
                  </p>
                {/await}
              {/key}
            </section>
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
                      : path === "/terms"
                        ? "Terms"
                        : path === "/support"
                          ? "Help us keep the lights on."
                          : "About Decognito"}
              </h1>
            </div>
          </div>
          <section class="panel stack prose">
            {#if path === "/privacy"}
              <p>
                Your username, optional bio and named activity are public. If
                this instance offers anonymous publishing, the shared anonymous
                byline does not link to your public profile. The service still
                links the contribution to your account for ownership, blocks and
                review. Timing, writing style and public copies can still
                identify you.
              </p>
              <p>
                Your individual votes, saved posts, interests, blocks and
                reports aren’t visible to other users. The service stores them
                with password hashes and session records. How you connect may
                also be visible to the operator and hosting providers.
              </p>
              <p>
                We don’t ask for an email address or phone number. Delete your
                identity in Settings to remove your profile and content from
                Decognito. Your username stays retired. Replies may leave a
                blank place in the thread; others’ copies and backups are
                separate.
              </p>
              <p>Private messaging is not available on this instance.</p>
            {:else if path === "/rules"}
              <p>
                Decognito is intended for adults 18 and over. Speak for yourself
                and respect other people’s boundaries.
              </p>
              <p>
                Serious harassment, credible threats, fraud, exploitation and
                spam can be reported from the relevant post, reply or profile
                menu. Only submit the context needed to explain the problem.
                Blocking and muting are available to anyone with an identity.
              </p>
              <p>
                A report is not a penalty. A moderator reviews it before taking
                action. Private contact details and how to appeal will be
                published before registration opens for the beta.
              </p>
            {:else if path === "/terms"}
              <p>
                Decognito is for adults 18 and over. Keep your password
                somewhere safe and choose a username you can keep permanently.
              </p>
              <p>
                You’re responsible for what you share and for getting permission
                before sharing someone else’s personal information.
              </p>
              <p>
                These development terms are pending qualified review before
                launch.
              </p>
            {:else if path === "/support"}
              <p>
                Decognito is free and open source. Voluntary contributions help
                cover hosting and running costs.
              </p>
              <p>Contributions aren’t open yet.</p>
              <a
                class="text-button align-left"
                href="https://github.com/omnmlr/decognito"
              >
                View source
              </a>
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
                Decognito is in development. If you see a preview label, the
                sample profiles and discussions are fictional.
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

        {#if error && !(discover && feedOn)}
          <div
            class="empty panel"
            role="alert"
            id={postId ? "discussion-error" : undefined}
            tabindex="-1"
          >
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
          {:else if profileName}
            <p class="profile-empty">No public posts to show.</p>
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
                    : "It’s a little quiet around here."}
              </h2>
              <p>
                {saved
                  ? "Save a discussion to find it here later."
                  : view === "friends" && home
                    ? "Find a friend by username."
                    : "Someone has to start the conversation."}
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
                  Find a friend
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
          {#key query}
            <DiscoveryFeedback
              {loading}
              {error}
              retry={() => {
                refresh++;
              }}
              focusTarget={mainHeading}
            />
          {/key}
          {#if !loading && !error}
            {#if matches.length}<section class="discovery-section">
                <h2>People</h2>
                {#each matches as person (person.username)}{@render personRow(
                    person,
                  )}{/each}
              </section>{/if}
            {#if visibleChannels.length}
              <section class="discovery-section">
                <h2 id="channels" tabindex="-1" use:focusChannels>Channels</h2>
                {#each [...visibleChannels].sort((a, b) => Number(b.pinned) - Number(a.pinned)) as item (item.slug)}
                  <a class="channel-result" href={`/c/${item.slug}`}>
                    <Hash size={18} /><span>
                      <strong>{item.name}</strong><small>
                        {item.description}
                      </small>
                    </span><ChevronRight size={16} />
                  </a>
                {/each}
              </section>
            {/if}
            {#if posts.length}<h2 class="section-title">Discussions</h2>
              {@render postCards()}{/if}
            {#if query && !matches.length && !visibleChannels.length && !posts.length}<div
                class="discovery-notice"
              >
                <h2>No results</h2>
                <p>
                  {#if type || status}
                    Try another word or change the discussion filters.
                  {:else if query.startsWith("@")}
                    Check the username or try the first few letters.
                  {:else}
                    Try a different word or a username.
                  {/if}
                </p>
              </div>{/if}
          {/if}
        {:else if loading && postId}
          <p class="loading" role="status">Loading discussion…</p>
        {/if}
      </main>

      {#if homeFeed && feedOn && posts.length}
        <aside class="feed-discovery" aria-label="Discovery">
          <h2>Find people</h2>
          {@render findPeople()}
        </aside>
      {/if}
    </div>
    <footer class="product-footer">{@render policyLinks()}</footer>
    {#if !(messages && activeChat)}
      <nav class="bottom-navigation" aria-label="Primary" use:mobileNavigation>
        {@render navigation()}
      </nav>
    {/if}
  </div>
{/if}

{#if toast}<div class="toast" role="status">{toast}</div>{/if}

{#if modal === "compose" || modal === "edit"}
  <Modal title={modal === "edit" ? "Edit post" : "New post"} {close}>
    <LazyPanel
      load={() => import("./Composer.svelte")}
      label="post editor"
      dialog
    >
      {#snippet children({ default: Composer })}
        <Composer
          {channels}
          {account}
          preset={channelSlug}
          {...selectedPost ? { existing: selectedPost } : {}}
          finish={(id) => {
            close();
            refresh++;
            navigate(`/p/${id}`);
          }}
        />
      {/snippet}
    </LazyPanel>
  </Modal>
{:else if modal === "delete" || modal === "report"}
  <Modal
    title={modal === "delete"
      ? "Delete discussion?"
      : selectedSubject?.kind === "reply"
        ? "Report reply"
        : selectedSubject?.kind === "account"
          ? "Report account"
          : "Report discussion"}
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
        <button type="button" class="button subtle" onclick={cancelPetition}>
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

<style>
  .chats-page:has(:global(.chats)) {
    max-width: 940px;
  }
  @media (max-width: 799px) {
    .active-chat > .page-heading {
      position: absolute;
      width: 1px;
      height: 1px;
      clip-path: inset(50%);
      overflow: hidden;
    }
  }
  .feed-ranking-help {
    flex: 0 0 100%;
    min-width: 0;
    font-size: 14px;
  }
  .feed-ranking-help summary {
    box-sizing: border-box;
    min-height: 44px;
    padding-block: 11px;
    cursor: pointer;
  }
  .feed-ranking-help p {
    margin: 0 0 6px;
    color: var(--muted);
  }
  :global(.byline-choice) {
    border: 0;
    padding: 0;
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 10px 20px;
  }
  :global(.byline-choice .check) {
    min-height: 44px;
    align-items: center;
  }
  :global(.byline-choice legend) {
    font-weight: 570;
    margin-bottom: 8px;
  }
  :global(.byline-choice p) {
    width: 100%;
    font-size: 14px;
  }
  :global(.byline-choice input) {
    width: 17px;
    height: 17px;
    min-height: 0;
    margin: 2px 0 0;
    accent-color: var(--primary);
  }
  @media (max-width: 420px) {
    :global(.dialog-body .form-columns) {
      flex-direction: column;
      align-items: stretch;
    }
  }
</style>
