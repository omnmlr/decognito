<script lang="ts">
  import { onMount, tick } from "svelte";
  import { ApiError, request } from "./api";

  type State = "pending" | "dismissed" | "removed";
  type Decision = "dismiss" | "remove" | "reopen" | "restrict";
  type Queue = "discussions" | "subjects";
  type Target = {
    title: string;
    body: string;
    byline: string;
    accountRestricted: boolean | null;
  };
  type Report = {
    id: string;
    kind: "discussion" | "reply" | "account";
    state: State;
    reason: string;
    createdAt: number;
    target: Target;
    removed?: boolean;
  };
  type DiscussionReport = Omit<Report, "target" | "kind" | "removed"> & {
    post: Target & { removed: boolean };
  };
  type SubjectReport = Omit<Report, "kind" | "removed" | "state"> & {
    kind: "reply" | "account";
    state: "pending" | "dismissed";
  };
  type AuditEntry = {
    id: number;
    action: string;
    reason: string;
    createdAt: number;
    postId?: string | null;
    postRemoved?: boolean;
  };
  type AccountRestriction = { username: string; restrictedAt: number };
  type OtherAction = { kind: "reinstate" | "restore"; id: string };
  type Summary = {
    activeAccounts: number;
    restrictedAccounts: number;
    postCount: number;
    removedPosts: number;
    pendingReports: number;
    logicalDatabaseBytes: number;
  };
  const count = new Intl.NumberFormat();

  const decisionLabel: Record<Decision, string> = {
    dismiss: "Dismiss report",
    remove: "Remove discussion",
    reopen: "Reopen report",
    restrict: "Restrict account",
  };
  const auditLabel: Record<string, string> = {
    dismiss: "Report dismissed",
    remove: "Discussion removed",
    reopen: "Report reopened",
    "restore-post": "Discussion restored",
    "restrict-account": "Account restricted",
    "reinstate-account": "Account reinstated",
    "pause-registration": "Registration paused",
    "resume-registration": "Registration reopened",
  };
  const stateLabel: Record<State, string> = {
    pending: "Pending",
    dismissed: "Dismissed",
    removed: "Removed",
  };
  const clock = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

  let phase = $state<"checking" | "signed-out" | "ready" | "unavailable">(
    "checking",
  );
  let busy = $state(false);
  let notice = $state("");
  let error = $state("");
  let queue = $state<Queue>("discussions");
  let reports = $state<Report[]>([]);
  let cursor = $state<string | null>(null);
  let registrationPaused = $state<boolean | null>(null);
  let history = $state<AuditEntry[] | null>(null);
  let restrictedAccounts = $state<AccountRestriction[] | null>(null);
  let summary = $state<Summary | null>(null);
  let otherAction = $state<OtherAction | null>(null);
  let selected = $state<{ id: string; action: Decision } | null>(null);
  let changeRegistration = $state(false);
  let heading: HTMLHeadingElement;
  let active: AbortController | undefined;

  function clear() {
    queue = "discussions";
    reports = [];
    cursor = null;
    registrationPaused = null;
    history = null;
    restrictedAccounts = null;
    summary = null;
    otherAction = null;
    selected = null;
    changeRegistration = false;
  }

  async function focusHeading() {
    await tick();
    heading?.focus();
  }

  function failed(cause: unknown, fallback: string, signingIn: boolean) {
    if (cause instanceof ApiError) {
      if ([404, 503].includes(cause.status)) {
        clear();
        phase = "unavailable";
        error = "Moderation isn’t available on this server.";
        return;
      }
      if (cause.status === 401 || cause.status === 403) {
        clear();
        phase = "signed-out";
        error = signingIn
          ? "Couldn’t sign in. Check your moderation credential."
          : "Moderation access couldn’t be confirmed. Sign in again.";
        void focusHeading();
        return;
      }
      if (cause.status === 409) {
        error = "This report or setting changed. Refresh before trying again.";
        return;
      }
      if (cause.status === 429) {
        error = "Too many attempts. Wait before trying again.";
        return;
      }
    }
    error = fallback;
  }

  async function run(
    task: (signal: AbortSignal) => Promise<void>,
    fallback: string,
    signingIn = false,
  ) {
    if (active) return;
    const operation = new AbortController();
    active = operation;
    busy = true;
    error = "";
    notice = "";
    const timeout = window.setTimeout(() => {
      if (active !== operation) return;
      operation.abort();
      error = fallback;
    }, 15_000);
    try {
      await task(operation.signal);
    } catch (cause) {
      if (!operation.signal.aborted) {
        failed(cause, fallback, signingIn);
        operation.abort();
      }
    } finally {
      clearTimeout(timeout);
      if (active === operation) {
        active = undefined;
        busy = false;
      }
    }
  }

  function admin<T>(
    path: string,
    signal: AbortSignal,
    method = "GET",
    body?: unknown,
  ) {
    return request<T>(`/admin${path}`, method, body, signal);
  }

  async function fetchReports(signal: AbortSignal, before?: string) {
    const query = before ? `?before=${encodeURIComponent(before)}` : "";
    let rows: Report[];
    let next: string | null;
    if (queue === "discussions") {
      const result = await admin<{
        reports: DiscussionReport[];
        next: string | null;
      }>(`/reports${query}`, signal);
      rows = result.reports.map(({ post, ...report }) => ({
        ...report,
        kind: "discussion",
        target: post,
        removed: post.removed,
      }));
      next = result.next;
    } else {
      const result = await admin<{
        reports: SubjectReport[];
        next: string | null;
      }>(`/subject-reports${query}`, signal);
      rows = result.reports;
      next = result.next;
    }
    if (signal.aborted) return;
    reports = before ? [...reports, ...rows] : rows;
    cursor = next;
  }

  function selectQueue(value: Queue) {
    if (value === queue || busy) return;
    void run(async (signal) => {
      closeForms();
      reports = [];
      cursor = null;
      queue = value;
      await fetchReports(signal);
    }, "Couldn’t load this report queue. Try refreshing.");
  }

  async function fetchControls(signal: AbortSignal) {
    const result = await admin<{ registrationPaused: boolean }>(
      "/controls",
      signal,
    );
    if (!signal.aborted) registrationPaused = result.registrationPaused;
  }

  function refresh() {
    return run(async (signal) => {
      closeForms();
      await Promise.all([fetchReports(signal), fetchControls(signal)]);
      if (restrictedAccounts) await fetchRestrictions(signal);
      if (history) await fetchHistory(signal);
      if (summary) await fetchSummary(signal);
      if (!signal.aborted) notice = "Moderation refreshed.";
    }, "Couldn’t refresh moderation. Try again.");
  }

  function check() {
    return run(async (signal) => {
      const session = await admin<{ authenticated: boolean }>(
        "/session",
        signal,
      );
      if (signal.aborted) return;
      phase = session.authenticated ? "ready" : "signed-out";
      if (session.authenticated)
        await Promise.all([fetchReports(signal), fetchControls(signal)]);
    }, "Couldn’t check moderation access. Try again.");
  }

  function takeSecret(form: HTMLFormElement) {
    const input = form.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    const value = input?.value ?? "";
    if (input) input.value = "";
    return value;
  }

  function signIn(event: SubmitEvent) {
    event.preventDefault();
    const secret = takeSecret(event.currentTarget as HTMLFormElement);
    void run(
      async (signal) => {
        await admin("/session", signal, "POST", { secret });
        if (signal.aborted) return;
        phase = "ready";
        await focusHeading();
        await Promise.all([fetchReports(signal), fetchControls(signal)]);
      },
      "Couldn’t sign in. Try again.",
      true,
    );
  }

  function signOut() {
    clear();
    phase = "checking";
    void run(async (signal) => {
      await admin("/session", signal, "DELETE");
      if (signal.aborted) return;
      phase = "signed-out";
      await focusHeading();
    }, "Couldn’t confirm sign-out. Check access again or close this browser session.");
  }

  async function openForm(id: string) {
    await tick();
    document.getElementById(id)?.querySelector("textarea")?.focus();
  }

  function closeForms() {
    changeRegistration = false;
    selected = null;
    otherAction = null;
  }

  function openDecision(id: string, action: Decision) {
    closeForms();
    selected = { id, action };
    void openForm("mod-decision");
  }

  function openRegistration() {
    closeForms();
    changeRegistration = true;
    void openForm("mod-registration");
  }

  function openOther(action: OtherAction) {
    closeForms();
    otherAction = action;
    void openForm("mod-other");
  }

  function decisions(report: Report): Decision[] {
    const options: Decision[] =
      report.state === "pending" ? ["dismiss"] : ["reopen"];
    if (report.kind === "discussion" && report.state === "pending")
      options.push("remove");
    if (
      report.target.accountRestricted === false &&
      report.target.byline !== "nobody"
    )
      options.push("restrict");
    return options;
  }

  function submitDecision(
    event: SubmitEvent,
    report: Report,
    action: Decision,
  ) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const secret = takeSecret(form);
    const reason = String(new FormData(form).get("reason") ?? "").trim();
    if (reason.length < 5) {
      error = "Enter a reason of at least 5 characters.";
      return;
    }
    void run(async (signal) => {
      const endpoint = `${report.kind === "discussion" ? "/reports" : "/subject-reports"}/${encodeURIComponent(report.id)}`;
      if (action === "restrict")
        await admin(`${endpoint}/restrict-account`, signal, "POST", {
          reason,
          secret,
        });
      else
        await admin(`${endpoint}/decision`, signal, "POST", {
          action,
          reason,
          secret,
        });
      if (signal.aborted) return;
      selected = null;
      history = null;
      await fetchReports(signal);
      if (action === "restrict") await fetchRestrictions(signal);
      if (!signal.aborted) {
        notice = "Moderation decision recorded.";
        await focusHeading();
      }
    }, "Couldn’t confirm the decision. Refresh before trying again.");
  }

  function submitRegistration(event: SubmitEvent, paused: boolean) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const secret = takeSecret(form);
    const reason = String(new FormData(form).get("reason") ?? "").trim();
    if (reason.length < 5) {
      error = "Enter a reason of at least 5 characters.";
      return;
    }
    void run(async (signal) => {
      await admin("/controls/registration", signal, "PUT", {
        paused,
        reason,
        secret,
      });
      if (signal.aborted) return;
      changeRegistration = false;
      history = null;
      await fetchControls(signal);
      if (!signal.aborted) notice = "Registration updated.";
    }, "Couldn’t confirm the change. Refresh before trying again.");
  }

  async function fetchSummary(signal: AbortSignal) {
    const result = await admin<Summary>("/summary", signal);
    if (!signal.aborted) summary = result;
  }

  function loadSummary() {
    void run(fetchSummary, "Couldn’t load service totals. Try again.");
  }

  async function fetchHistory(signal: AbortSignal) {
    const result = await admin<{ actions: AuditEntry[] }>("/history", signal);
    if (!signal.aborted) history = result.actions;
  }

  function loadHistory() {
    void run(fetchHistory, "Couldn’t load moderation history. Try again.");
  }

  async function fetchRestrictions(signal: AbortSignal) {
    const result = await admin<{ accounts: AccountRestriction[] }>(
      "/restricted-accounts",
      signal,
    );
    if (!signal.aborted) restrictedAccounts = result.accounts;
  }

  function loadRestrictions() {
    void run(
      fetchRestrictions,
      "Couldn’t load restricted accounts. Try again.",
    );
  }

  function submitOther(event: SubmitEvent, item: OtherAction) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const secret = takeSecret(form);
    const reason = String(new FormData(form).get("reason") ?? "").trim();
    if (reason.length < 5) {
      error = "Enter a reason of at least 5 characters.";
      return;
    }
    void run(async (signal) => {
      const id = encodeURIComponent(item.id);
      const endpoint =
        item.kind === "restore"
          ? `/posts/${id}/restore`
          : `/accounts/${id}/reinstate`;
      await admin(endpoint, signal, "POST", { reason, secret });
      if (signal.aborted) return;
      otherAction = null;
      await Promise.all([
        fetchReports(signal),
        item.kind === "restore"
          ? fetchHistory(signal)
          : fetchRestrictions(signal),
      ]);
      if (!signal.aborted) {
        notice = "Moderation decision recorded.";
        await focusHeading();
      }
    }, "Couldn’t confirm the decision. Refresh before trying again.");
  }

  onMount(() => {
    document.title = "Moderation · Decognito";
    try {
      const theme = localStorage.getItem("decognito-theme");
      if (theme === "light" || theme === "dark" || theme === "system")
        document.documentElement.dataset.theme = theme;
    } catch {
      // The selected theme is optional. Moderation does not need browser storage.
    }
    function pageHide() {
      active?.abort();
      for (const field of document.querySelectorAll<HTMLInputElement>(
        '.moderation input[type="password"]',
      ))
        field.value = "";
      active = undefined;
      busy = false;
      clear();
      phase = "checking";
      error = notice = "";
    }
    function pageShow(event: PageTransitionEvent) {
      if (event.persisted) void check();
    }
    window.addEventListener("pagehide", pageHide);
    window.addEventListener("pageshow", pageShow);
    void check();
    return () => {
      active?.abort();
      window.removeEventListener("pagehide", pageHide);
      window.removeEventListener("pageshow", pageShow);
    };
  });
</script>

{#snippet credential()}
  <label class="field">
    Moderation credential
    <input
      type="password"
      autocomplete="off"
      spellcheck="false"
      autocapitalize="off"
      required
      minlength="43"
      maxlength="43"
      pattern={String.raw`[A-Za-z0-9_\-]{43}`}
    />
  </label>
{/snippet}

{#snippet reasonField()}
  <label class="field">
    Reason for the audit record
    <textarea name="reason" rows="2" required minlength="5" maxlength="500"
    ></textarea>
  </label>
{/snippet}

{#snippet actionForm(
  id: string,
  label: string,
  details: string,
  submit: (event: SubmitEvent) => void,
  danger = false,
)}
  <form
    {id}
    class="review-form"
    method="post"
    onsubmit={submit}
    autocomplete="off"
  >
    <h4>{label}</h4>
    {#if details}<p class="muted">{details}</p>{/if}
    {@render reasonField()}
    {@render credential()}
    <div class="button-row">
      <button
        class="button"
        class:danger
        class:primary={!danger}
        disabled={busy}
      >
        {label}
      </button>
      <button
        class="button subtle"
        type="button"
        disabled={busy}
        onclick={closeForms}
      >
        Cancel
      </button>
    </div>
  </form>
{/snippet}

<main class="moderation">
  <a class="wordmark" href="/" aria-label="Decognito home">decognito</a>
  <div class="heading">
    <h1 tabindex="-1" bind:this={heading}>Moderation</h1>
    {#if phase === "ready"}
      <button
        class="button subtle"
        type="button"
        disabled={busy}
        onclick={signOut}
      >
        Sign out of moderation
      </button>
    {/if}
  </div>

  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if notice}<p class="muted" role="status">{notice}</p>{/if}

  {#if phase === "checking"}
    {#if busy}
      <p class="muted" role="status">Checking moderation access…</p>
    {:else}
      <button class="button subtle" type="button" onclick={check}>
        Check access
      </button>
    {/if}
  {:else if phase === "unavailable"}
    <a class="button subtle" href="/">Back to Decognito</a>
  {:else if phase === "signed-out"}
    <p class="muted">
      Use the separate credential provided by the operator. Your Decognito
      password does not grant moderation access.
    </p>
    <form
      class="review-form"
      method="post"
      onsubmit={signIn}
      autocomplete="off"
    >
      {@render credential()}
      <button class="button primary" disabled={busy}>
        {busy ? "Signing in…" : "Sign in to moderation"}
      </button>
    </form>
  {:else}
    <section aria-labelledby="reports-heading">
      <div class="heading">
        <h2 id="reports-heading">Reports</h2>
        <button
          class="button subtle"
          type="button"
          disabled={busy}
          onclick={refresh}
        >
          Refresh
        </button>
      </div>
      <div class="button-row" role="group" aria-label="Report queue">
        <button
          class="button subtle"
          type="button"
          disabled={busy}
          aria-pressed={queue === "discussions"}
          onclick={() => selectQueue("discussions")}
        >
          Discussions
        </button>
        <button
          class="button subtle"
          type="button"
          disabled={busy}
          aria-pressed={queue === "subjects"}
          onclick={() => selectQueue("subjects")}
        >
          Replies and accounts
        </button>
      </div>
      {#if queue === "subjects"}
        <p class="muted">
          Review a reply or public profile. This queue does not remove replies
          or reveal anonymous authors.
        </p>
      {/if}
      {#if reports.length === 0}
        <p class="muted">
          {busy
            ? "Checking for reports…"
            : error
              ? "No reports loaded."
              : "No reports to review."}
        </p>
      {/if}
      {#each reports as report (report.id)}
        <article class="report">
          <p class="muted">
            {#if report.kind !== "discussion"}{report.kind === "reply"
                ? "Reply report"
                : "Account report"} ·
            {/if}{stateLabel[report.state]} · {clock.format(report.createdAt)}
          </p>
          <h3 dir="auto">{report.target.title}</h3>
          <p class="muted" dir="auto">@{report.target.byline}</p>
          <p class="body" dir="auto">{report.target.body}</p>
          <p>
            <strong>Reported reason:</strong>
            <span dir="auto">{report.reason}</span>
          </p>
          {#if report.removed}<p class="muted">
              This discussion is hidden.
            </p>{/if}
          {#if selected?.id === report.id}
            {@const action = selected.action}
            {@const details =
              action === "remove"
                ? "This hides the discussion from public view."
                : action === "restrict"
                  ? "This blocks public participation by the named account. The account can still sign in, report safety issues and delete its identity."
                  : action === "reopen" && report.state === "removed"
                    ? "This may make the discussion public again unless another moderation decision keeps it hidden."
                    : ""}
            {@render actionForm(
              "mod-decision",
              decisionLabel[action],
              details,
              (event) => submitDecision(event, report, action),
              action === "remove" || action === "restrict",
            )}
          {:else}
            <div class="button-row">
              {#each decisions(report) as action}
                <button
                  class="button subtle"
                  type="button"
                  disabled={busy}
                  onclick={() => openDecision(report.id, action)}
                >
                  {decisionLabel[action]}
                </button>
              {/each}
            </div>
          {/if}
        </article>
      {/each}
      {#if cursor}
        <button
          class="button subtle"
          type="button"
          disabled={busy}
          onclick={() => {
            const before = cursor;
            if (before)
              void run(
                (signal) => fetchReports(signal, before),
                "Couldn’t load more reports.",
              );
          }}
        >
          Load older reports
        </button>
      {/if}
    </section>

    <section aria-labelledby="registration-heading">
      <h2 id="registration-heading">Registration</h2>
      {#if registrationPaused === null}
        <p class="muted">Registration status isn’t available.</p>
      {:else}
        {@const next = !registrationPaused}
        <p>
          {registrationPaused
            ? "New identities are paused."
            : "Registration is not paused by moderation."}
        </p>
        {#if changeRegistration}
          {@render actionForm(
            "mod-registration",
            next ? "Pause registration" : "Reopen registration",
            "",
            (event) => submitRegistration(event, next),
          )}
        {:else}
          <button
            class="button subtle"
            type="button"
            disabled={busy}
            onclick={openRegistration}
          >
            {next ? "Pause registration" : "Reopen registration"}
          </button>
        {/if}
      {/if}
    </section>

    <section aria-labelledby="restrictions-heading">
      <div class="heading">
        <h2 id="restrictions-heading">Restricted accounts</h2>
        <button
          class="button subtle"
          type="button"
          disabled={busy}
          onclick={loadRestrictions}
        >
          {restrictedAccounts
            ? "Refresh restricted accounts"
            : "Load restricted accounts"}
        </button>
      </div>
      {#if restrictedAccounts}
        {#if restrictedAccounts.length === 0}<p class="muted">
            No restricted accounts.
          </p>{/if}
        {#each restrictedAccounts as account (account.username)}
          {@const item = { kind: "reinstate" as const, id: account.username }}
          <div class="report">
            <p>
              <strong>@{account.username}</strong>
              <span class="muted">· {clock.format(account.restrictedAt)}</span>
            </p>
            {#if otherAction?.kind === item.kind && otherAction.id === item.id}
              {@render actionForm(
                "mod-other",
                "Reinstate account",
                "This allows this account to participate again. It does not restore removed discussions.",
                (event) => submitOther(event, item),
              )}
            {:else}
              <button
                class="button subtle"
                type="button"
                disabled={busy}
                onclick={() => openOther(item)}
              >
                Reinstate account
              </button>
            {/if}
          </div>
        {/each}
      {/if}
    </section>

    <section aria-labelledby="summary-heading">
      <div class="heading">
        <h2 id="summary-heading">Service overview</h2>
        <button
          class="button subtle"
          type="button"
          disabled={busy}
          onclick={loadSummary}
        >
          {summary ? "Refresh service totals" : "Load service totals"}
        </button>
      </div>
      {#if summary}
        <dl class="totals">
          <dt>Active accounts</dt>
          <dd>{count.format(summary.activeAccounts)}</dd>
          <dt>Restricted accounts</dt>
          <dd>{count.format(summary.restrictedAccounts)}</dd>
          <dt>Discussions</dt>
          <dd>{count.format(summary.postCount)}</dd>
          <dt>Removed discussions</dt>
          <dd>{count.format(summary.removedPosts)}</dd>
          <dt>Pending reports</dt>
          <dd>{count.format(summary.pendingReports)}</dd>
          <dt>Logical database size</dt>
          <dd>{count.format(summary.logicalDatabaseBytes)} bytes</dd>
        </dl>
        <p class="muted">
          Database size excludes journals, backups and hosting limits.
        </p>
      {/if}
    </section>

    <section aria-labelledby="history-heading">
      <div class="heading">
        <h2 id="history-heading">Moderation history</h2>
        <button
          class="button subtle"
          type="button"
          disabled={busy}
          onclick={loadHistory}
        >
          {history ? "Refresh history" : "Load history"}
        </button>
      </div>
      {#if history}
        {#if history.length === 0}<p class="muted">
            No decisions recorded.
          </p>{/if}
        <ul>
          {#each history as action (action.id)}
            <li>
              <p>
                <strong>
                  {auditLabel[action.action] ?? "Moderation action"}
                </strong>
                <span class="muted">· {clock.format(action.createdAt)}</span>
              </p>
              <p dir="auto">{action.reason}</p>
              {#if action.action === "remove" && action.postId && action.postRemoved && history.find((entry) => entry.action === "remove" && entry.postId === action.postId)?.id === action.id}
                {@const item = { kind: "restore" as const, id: action.postId }}
                {#if otherAction?.kind === item.kind && otherAction.id === item.id}
                  {@render actionForm(
                    "mod-other",
                    "Restore discussion",
                    "This makes the discussion public again.",
                    (event) => submitOther(event, item),
                  )}
                {:else}
                  <button
                    class="button subtle"
                    type="button"
                    disabled={busy}
                    onclick={() => openOther(item)}
                  >
                    Restore discussion
                  </button>
                {/if}
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}
</main>

<style>
  .moderation {
    max-width: 720px;
    margin-inline: auto;
    padding: 24px var(--gutter) 64px;
    overflow-wrap: anywhere;
  }
  .heading {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .heading h1 {
    margin-block: 32px 16px;
    font-size: clamp(25px, 5vw, 40px);
  }
  h2 {
    font-size: 21px;
  }
  h3,
  h4 {
    margin-block: 6px;
  }
  section {
    margin-top: 28px;
  }
  .report {
    border-top: 1px solid var(--stroke);
    padding-block: 12px 16px;
  }
  .report p {
    margin-block: 4px 8px;
  }
  .body {
    white-space: pre-wrap;
  }
  .review-form {
    max-width: 430px;
    display: grid;
    gap: 12px;
    align-items: start;
    justify-items: start;
    margin-block: 12px;
  }
  .field {
    width: 100%;
    display: grid;
    gap: 4px;
    font-weight: 570;
  }
  .field :is(input, textarea) {
    width: 100%;
    min-height: 44px;
  }
  .totals {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 4px 12px;
    max-width: 430px;
  }
  .totals dd {
    margin: 0;
    text-align: end;
    font-variant-numeric: tabular-nums;
  }
  ul {
    padding-inline-start: 20px;
  }
</style>
