import { expect, test } from "@playwright/test";

const credential = "A".repeat(43);
const at = Date.parse("2026-12-16T00:00:00Z");

test("the moderation entry does not mount the public account shell", async ({
  page,
}) => {
  const requests: string[] = [];
  await page.route("**/api/v1/**", (route) => {
    requests.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 404, json: { error: "Unavailable" } });
  });
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Moderation" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText(
    "Moderation isn’t available on this server.",
  );
  await expect(page.getByLabel("Moderation credential")).toHaveCount(0);
  expect(requests).toEqual(["/api/v1/admin/session"]);
});

test("reviews limited evidence and confirms each sensitive action separately at mobile width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });

  let authenticated = false;
  let removed = false;
  let restricted = false;
  let registrationPaused = false;
  let expired = false;
  const mutations: Array<{ path: string; method: string; body: unknown }> = [];
  await page.route("**/api/v1/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1\/admin/, "");
    const method = request.method();
    const body = request.postDataJSON() as Record<string, unknown> | null;
    if (method !== "GET") mutations.push({ path, method, body });
    if (path === "/session" && method === "POST") {
      authenticated = body?.secret === credential;
      return route.fulfill({ json: { authenticated } });
    }
    if (path === "/session" && method === "DELETE") {
      authenticated = false;
      return route.fulfill({ json: { authenticated } });
    }
    if (path === "/session") return route.fulfill({ json: { authenticated } });
    if (!authenticated || expired)
      return route.fulfill({ status: 401, json: { error: "Not authorized" } });

    if (path === "/reports") {
      const older = url.searchParams.get("before");
      return route.fulfill({
        json: {
          reports: [
            {
              id: older ? "report-2" : "report-1",
              state: !older && removed ? "removed" : "pending",
              reason: "Harassment",
              createdAt: at,
              post: {
                title: older ? "Another discussion" : "Reported discussion",
                body: "<b>Literal markup</b>",
                byline: older ? "nobody" : "river",
                removed: !older && removed,
                accountRestricted: older ? null : restricted,
              },
            },
          ],
          next: older ? null : "report-1",
        },
      });
    }
    if (path === "/controls" && method === "GET")
      return route.fulfill({ json: { registrationPaused } });
    if (path === "/controls/registration" && method === "PUT") {
      registrationPaused = body?.paused === true;
      return route.fulfill({ json: { registrationPaused } });
    }
    if (path === "/reports/report-1/decision" && method === "POST") {
      removed = body?.action === "remove";
      return route.fulfill({ json: { ok: true, state: "removed" } });
    }
    if (path === "/reports/report-1/restrict-account" && method === "POST") {
      restricted = true;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/accounts/river/reinstate" && method === "POST") {
      restricted = false;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/restricted-accounts")
      return route.fulfill({
        json: {
          accounts: restricted ? [{ username: "river", restrictedAt: at }] : [],
        },
      });
    if (path === "/summary")
      return route.fulfill({
        json: {
          activeAccounts: 7,
          restrictedAccounts: 0,
          postCount: 13,
          removedPosts: 1,
          pendingReports: 2,
          logicalDatabaseBytes: 8192,
        },
      });
    if (path === "/history")
      return route.fulfill({
        json: {
          actions: [
            {
              id: 1,
              action: "remove",
              createdAt: at,
              reason: "Reviewed a rule violation",
              postId: "post-1",
              postRemoved: removed,
            },
          ],
        },
      });
    if (path === "/posts/post-1/restore" && method === "POST") {
      removed = false;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ status: 404, json: { error: "Unavailable" } });
  });

  await page.goto("/admin");
  const credentialField = page.getByLabel("Moderation credential");
  await credentialField.fill(credential);
  await page.getByRole("button", { name: "Sign in to moderation" }).click();
  await expect(
    page.getByRole("heading", { name: "Reported discussion" }),
  ).toBeVisible();
  await expect(page.getByText("<b>Literal markup</b>")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
  await page.getByRole("button", { name: "Load older reports" }).click();
  await expect(
    page.getByRole("heading", { name: "Another discussion" }),
  ).toBeVisible();
  const older = page.locator("article", { hasText: "Another discussion" });
  await expect(
    older.getByRole("button", { name: "Restrict account" }),
  ).toHaveCount(0);

  const reported = page.locator("article", { hasText: "Reported discussion" });
  await reported.getByRole("button", { name: "Remove discussion" }).click();
  const reason = page.getByLabel("Reason for the audit record");
  await expect(reason).toBeFocused();
  expect(mutations).toHaveLength(1);
  async function confirm(name: string, note: string) {
    await reason.fill(note);
    await credentialField.fill(credential);
    await page
      .locator("form")
      .filter({ has: reason })
      .getByRole("button", { name, exact: true })
      .click();
    await expect(credentialField).toHaveCount(0);
  }
  await confirm("Remove discussion", "Reviewed a rule violation");
  await expect(reported.getByText("This discussion is hidden.")).toBeVisible();
  await page.getByRole("button", { name: "Load history" }).click();
  await page.getByRole("button", { name: "Restore discussion" }).click();
  await confirm("Restore discussion", "Review after an appeal");
  await expect(reported.getByText("This discussion is hidden.")).toHaveCount(0);

  await reported.getByRole("button", { name: "Restrict account" }).click();
  await confirm("Restrict account", "Named account safety concern");
  await expect(
    page.getByRole("button", { name: "Reinstate account" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Reinstate account" }).click();
  await confirm("Reinstate account", "Restriction successfully appealed");
  await expect(page.getByText("No restricted accounts.")).toBeVisible();

  await page.getByRole("button", { name: "Pause registration" }).click();
  await confirm("Pause registration", "Moderation capacity");
  await expect(page.getByText("New identities are paused.")).toBeVisible();
  await page.getByRole("button", { name: "Load service totals" }).click();
  await expect(
    page.getByText("Logical database size", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/8[,. ]?192 bytes/)).toBeVisible();
  const storage = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage]),
  );
  expect(storage).not.toContain(credential);
  expect(mutations.map(({ path }) => path)).toEqual([
    "/session",
    "/reports/report-1/decision",
    "/posts/post-1/restore",
    "/reports/report-1/restrict-account",
    "/accounts/river/reinstate",
    "/controls/registration",
  ]);
  expect(mutations[1]?.body).toEqual({
    action: "remove",
    reason: "Reviewed a rule violation",
    secret: credential,
  });

  await page.getByRole("button", { name: "Sign out of moderation" }).click();
  await expect(
    page.getByRole("heading", { name: "Reported discussion" }),
  ).toHaveCount(0);
  await credentialField.fill(credential);
  await page.getByRole("button", { name: "Sign in to moderation" }).click();
  await expect(
    page.getByRole("heading", { name: "Reported discussion" }),
  ).toBeVisible();
  expired = true;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Moderation access couldn’t be confirmed. Sign in again.",
  );
  await expect(
    page.getByRole("heading", { name: "Reported discussion" }),
  ).toHaveCount(0);
});

test("reply and account reports have a separate review queue without unmasking or reply removal", async ({
  page,
}) => {
  let replyState: "pending" | "dismissed" = "pending";
  let accountRestricted = false;
  const decisions: Array<[string, string]> = [];
  await page.route("**/api/v1/admin/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1\/admin/, "");
    if (path === "/session")
      return route.fulfill({ json: { authenticated: true } });
    if (path === "/controls")
      return route.fulfill({ json: { registrationPaused: false } });
    if (path === "/reports")
      return route.fulfill({ json: { reports: [], next: null } });
    if (path === "/subject-reports") {
      const older = url.searchParams.has("before");
      return route.fulfill({
        json: {
          reports: older
            ? [
                {
                  id: "account-case",
                  kind: "account",
                  state: "pending",
                  reason: "Safety concern",
                  createdAt: at,
                  target: {
                    title: "Public profile",
                    body: "Public fixture bio",
                    byline: "river",
                    accountRestricted,
                  },
                },
              ]
            : [
                {
                  id: "reply-case",
                  kind: "reply",
                  state: replyState,
                  reason: "Safety concern",
                  createdAt: at,
                  target: {
                    title: "Discussion with a reported reply",
                    body: "Anonymous fixture reply",
                    byline: "nobody",
                    accountRestricted: null,
                  },
                },
              ],
          next: older ? null : "reply-case",
        },
      });
    }
    if (path === "/subject-reports/reply-case/decision") {
      const { action } = request.postDataJSON();
      decisions.push([path, action]);
      replyState = action === "dismiss" ? "dismissed" : "pending";
      return route.fulfill({ json: { ok: true, state: replyState } });
    }
    if (path === "/subject-reports/account-case/restrict-account") {
      decisions.push([path, "restrict"]);
      accountRestricted = true;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/restricted-accounts") {
      return route.fulfill({
        json: {
          accounts: accountRestricted
            ? [{ username: "river", restrictedAt: at }]
            : [],
        },
      });
    }
    return route.fulfill({ status: 404, json: { error: "Unavailable" } });
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "Replies and accounts" }).click();
  await expect(
    page.getByRole("button", { name: "Replies and accounts" }),
  ).toHaveAttribute("aria-pressed", "true");

  const reply = page.locator("article", { hasText: "Anonymous fixture reply" });
  await expect(reply.getByText("@nobody", { exact: true })).toBeVisible();
  await expect(
    reply.getByRole("button", { name: /Remove|Restrict/ }),
  ).toHaveCount(0);
  async function confirm(name: string, report: typeof reply) {
    await report.getByRole("button", { name, exact: true }).click();
    const form = report.locator("form");
    await form
      .getByLabel("Reason for the audit record")
      .fill("Checked the synthetic public evidence.");
    await form.getByLabel("Moderation credential").fill(credential);
    await form.getByRole("button", { name, exact: true }).click();
    await expect(form).toHaveCount(0);
    await expect(page.getByRole("status")).toHaveText(
      "Moderation decision recorded.",
    );
  }
  await confirm("Dismiss report", reply);
  await confirm("Reopen report", reply);
  await page.getByRole("button", { name: "Load older reports" }).click();
  const account = page.locator("article", { hasText: "Public fixture bio" });
  await expect(account.getByText("@river", { exact: true })).toBeVisible();
  await expect(account.getByRole("button", { name: /Remove/ })).toHaveCount(0);
  await confirm("Restrict account", account);
  await page.getByRole("button", { name: "Discussions" }).click();
  await expect(reply).toHaveCount(0);
  expect(decisions).toEqual([
    ["/subject-reports/reply-case/decision", "dismiss"],
    ["/subject-reports/reply-case/decision", "reopen"],
    ["/subject-reports/account-case/restrict-account", "restrict"],
  ]);
});
