import { expect, test, type Page } from "@playwright/test";
import type { Account, Post, ReplyPageItem as Reply } from "../../src/model";

const receipt = { id: "a690efa8-e443-46a1-9916-1c88225284a8" };

async function fixture(page: Page, feedEnabled = true) {
  let account: Account | null = {
    id: "draft-owner",
    username: "draft-reader",
    bio: "",
    feedEnabled,
  };
  let fail = false;
  const submitted: unknown[] = [];
  const posts: Post[] = ["one", "two"].map((id) => ({
    id,
    type: "Discussion",
    author: "draft-reader",
    title: `Draft discussion ${id}`,
    body: "A public discussion.",
    context: "",
    createdAt: Date.now(),
    editedAt: null,
    solved: false,
    closesAt: null,
    channels: [],
    score: 0,
    replies: 1,
    vote: 0,
    saved: false,
    muted: false,
    reactions: [],
    poll: [],
  }));
  const replies: Reply[] = [
    {
      id: "existing-reply",
      authorKind: "named",
      canManage: true,
      parent: null,
      author: "draft-reader",
      body: "Original published text",
      createdAt: Date.now(),
      editedAt: null,
    },
  ];
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    const method = route.request().method();
    if (path === "/me") {
      if (method === "PUT")
        account = { ...account!, ...route.request().postDataJSON() };
      return route.fulfill({ json: { account } });
    }
    if (path === "/status")
      return route.fulfill({ json: { previewData: false } });
    if (path === "/channels") return route.fulfill({ json: { channels: [] } });
    if (path === "/me/sessions")
      return route.fulfill({ json: { sessions: [] } });
    if (path === "/auth/login") {
      account = {
        id: "draft-owner",
        username: "draft-reader",
        bio: "",
        feedEnabled: true,
      };
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/auth/logout") {
      account = null;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/posts")
      return route.fulfill({ json: { posts, next: false } });
    if (/^\/posts\/[^/]+$/.test(path))
      return route.fulfill({
        json: { post: posts.find((post) => path.endsWith(post.id)) },
      });
    if (path.includes("/replies")) {
      if (method !== "GET") {
        submitted.push(route.request().postDataJSON());
        return route.fulfill({
          status: fail ? 503 : 200,
          json: fail
            ? { error: "Temporary test interruption" }
            : method === "POST"
              ? receipt
              : { ok: true },
        });
      }
      return route.fulfill({ json: { replies, next: false } });
    }
    return route.fulfill({
      status: 404,
      json: { error: "Unexpected test endpoint" },
    });
  });
  return { submitted, fail: (value: boolean) => (fail = value) };
}

for (const feedEnabled of [true, false])
  test(`canceling and saving an edit restore the unsent reply with Feed ${feedEnabled ? "On" : "Off"}`, async ({
    page,
  }) => {
    const api = await fixture(page, feedEnabled);
    await page.goto("/p/one");
    const editor = page.getByRole("textbox", { name: "Your reply" });
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    await editor.fill("An ordinary reply not ready to post");
    const edit = page
      .locator(".reply")
      .getByRole("button", { name: "Edit", exact: true });
    await edit.click();
    await expect(editor).toBeFocused();
    await editor.fill("An unfinished edit");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue("An ordinary reply not ready to post");
    await expect(page.getByText("Replying to @draft-reader")).toBeVisible();
    expect(api.submitted).toEqual([]);
    await edit.click();
    await editor.fill("Updated published reply");
    api.fail(true);
    await page.getByRole("button", { name: "Save reply", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText(
      "Temporary test interruption",
    );
    await expect(editor).toHaveValue("Updated published reply");
    api.fail(false);
    await page.getByRole("button", { name: "Save reply", exact: true }).click();
    await expect(editor).toHaveValue("An ordinary reply not ready to post");
    await expect(page.getByText("Replying to @draft-reader")).toBeVisible();
    expect(api.submitted.at(-1)).toEqual({ body: "Updated published reply" });
    expect(api.submitted).not.toContainEqual({
      body: "An ordinary reply not ready to post",
    });
    await expect
      .poll(() =>
        page.evaluate(() =>
          JSON.stringify([
            Object.entries(localStorage),
            Object.entries(sessionStorage),
          ]),
        ),
      )
      .not.toContain("ordinary reply");
  });

test("pending reply submission retains keyboard focus and prevents mode changes", async ({
  page,
}) => {
  await fixture(page);
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let mutations = 0;
  await page.route("**/api/v1/posts/one/replies", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    mutations++;
    requested.resolve();
    await release.promise;
    await route.fulfill({ json: receipt });
  });
  try {
    await page.goto("/p/one");
    const editor = page.getByRole("textbox", { name: "Your reply" });
    await editor.fill("A reply being submitted");
    const submit = page.getByRole("button", {
      name: "Post reply",
      exact: true,
    });
    await editor.press("Tab");
    await expect(submit).toBeFocused();
    await page.keyboard.press("Enter");
    await requested.promise;
    await expect(submit).toBeFocused();
    await expect(submit).toHaveAttribute("aria-disabled", "true");
    await expect(submit).toHaveAttribute("aria-busy", "true");
    await expect(
      page.locator(".reply-publish").getByRole("status"),
    ).toContainText("Posting reply as @draft-reader…");
    await expect(editor).toHaveAttribute("readonly", "");
    await expect(
      page.locator(".reply").getByRole("button", { name: "Edit", exact: true }),
    ).toBeDisabled();
    await page.keyboard.press("Enter");
    expect(mutations).toBe(1);
    release.resolve();
    await expect(editor).toHaveValue("");
    await expect(submit).toHaveAttribute("aria-disabled", "false");
    await expect(submit).toHaveAttribute("aria-busy", "false");
    await expect(submit).toBeFocused();
  } finally {
    release.resolve();
  }
});

test("canceling a reply target keeps the draft and never submits it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const api = await fixture(page);
  await page.goto("/p/one");
  const editor = page.getByRole("textbox", { name: "Your reply" });
  const reply = page.getByRole("button", { name: "Reply", exact: true });
  const cancel = page.getByRole("button", { name: "Cancel", exact: true });
  const target = page.getByText("Replying to @draft-reader");
  await expect(reply).toBeVisible();
  await editor.fill("Starter draft");
  for (
    let i = 0;
    i < 12 && !(await reply.evaluate((el) => el.matches(":focus")));
    i++
  )
    await page.keyboard.press("Tab");
  await expect(reply).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(target).toBeVisible();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue("Starter draft");
  await page.keyboard.press("Shift+Tab");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(editor).toBeFocused();
  await expect(target).toHaveCount(0);
  await expect(editor).toHaveValue("Starter draft");
  expect(api.submitted).toEqual([]);

  await reply.click();
  await editor.fill("Updated while replying");
  await cancel.click();
  await expect(editor).toHaveValue("Updated while replying");
  expect(api.submitted).toEqual([]);
  await page.getByRole("button", { name: "Post reply", exact: true }).click();
  await expect(editor).toHaveValue("");
  expect(api.submitted).toEqual([
    { requestId: expect.any(String), body: "Updated while replying" },
  ]);
});

test("a missing named receipt stays bound to the same viewer, thread, parent, body and byline through later rejections", async ({
  page,
}) => {
  await fixture(page);
  await page.route("**/api/v1/status", (route) =>
    route.fulfill({ json: { anonymousPublishing: true } }),
  );
  const writes: unknown[] = [];
  await page.route("**/api/v1/**/replies", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    writes.push({
      path: new URL(route.request().url()).pathname,
      payload: route.request().postDataJSON(),
    });
    if (writes.length === 1) return route.fulfill({ json: { ok: true } });
    if (writes.length === 2)
      return route.fulfill({
        status: 422,
        json: { error: "That reply is unavailable." },
      });
    return route.fulfill({ json: receipt });
  });
  await page.goto("/p/one");
  const editor = page.getByRole("textbox", { name: "Your reply" });
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await editor.fill("  Keep my named reply  ");
  await editor.press("Tab");
  await page.keyboard.press("Enter");
  const retry = page.getByRole("button", { name: "Retry reply" });
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("couldn’t confirm");
  await expect(retry).toBeFocused();
  await expect(page.getByRole("radio", { name: "@nobody" })).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Edit", exact: true }),
  ).toBeDisabled();
  await expect(editor).toHaveAttribute("readonly", "");
  await page.route(
    "**/api/v1/me",
    (route) => route.fulfill({ json: { account: { id: "different" } } }),
    { times: 1 },
  );
  await retry.click();
  await expect(alert).toContainText("Your sign-in changed");
  expect(writes).toHaveLength(1);
  await retry.click();
  await expect(alert).toContainText("couldn’t confirm");
  await expect(editor).toHaveValue("  Keep my named reply  ");
  await expect(editor).toHaveAttribute("readonly", "");
  await retry.click();
  await expect(editor).toHaveValue("");
  expect(writes[0]).toEqual({
    path: "/api/v1/posts/one/replies",
    payload: {
      requestId: expect.any(String),
      body: "  Keep my named reply  ",
      parent: "existing-reply",
    },
  });
  expect(writes).toEqual([writes[0], writes[0], writes[0]]);
});

test("named retry checks receipt expiry again after the session lookup", async ({
  page,
}) => {
  await page.clock.install();
  const api = await fixture(page);
  await page.goto("/p/one");
  const editor = page.getByRole("textbox", { name: "Your reply" });
  await editor.fill("Keep this until I leave");
  api.fail(true);
  await page.getByRole("button", { name: "Post reply", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("couldn’t confirm");
  await page.route(
    "**/api/v1/me",
    async (route) => {
      await page.clock.fastForward(86_400_001);
      await route.fallback();
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Retry reply" }).click();
  await expect(page.getByRole("alert")).toContainText("retry window has ended");
  expect(api.submitted).toHaveLength(1);
  await expect(editor).toHaveValue("Keep this until I leave");
  await expect(editor).toHaveAttribute("readonly", "");
});

test("a failed reply list is not empty and its read-only retry respects the current focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const api = await fixture(page);
  let reads = 0;
  const release = Promise.withResolvers<void>();
  await page.route("**/api/v1/posts/one/replies?*", async (route) => {
    reads++;
    if (reads === 1) return route.abort("internetdisconnected");
    await release.promise;
    return route.fulfill({ json: { replies: [], next: false } });
  });
  try {
    await page.goto("/p/one");
    await expect(page.getByRole("alert")).toContainText(
      "Couldn’t load replies",
    );
    await expect(page.getByText("No replies yet.")).toHaveCount(0);
    const editor = page.getByRole("textbox", { name: "Your reply" });
    await editor.fill("Still thinking about this");
    const retry = page.getByRole("button", { name: "Reload replies" });
    await retry.focus();
    await page.keyboard.press("Enter");
    await expect(retry).toHaveAttribute("aria-disabled", "true");
    await expect(retry).toBeFocused();
    await page.keyboard.press("Enter");
    await editor.focus();
    release.resolve();
    await expect(page.getByText("No replies yet.")).toBeVisible();
    await expect(retry).toHaveCount(0);
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue("Still thinking about this");
    expect(reads).toBe(2);
    expect(api.submitted).toHaveLength(0);
  } finally {
    release.resolve();
  }
});

test("a confirmed publication and a failed list refresh are separate outcomes", async ({
  page,
}) => {
  const api = await fixture(page);
  let fails = false;
  await page.route("**/api/v1/posts/one/replies?*", (route) =>
    fails ? route.abort("internetdisconnected") : route.fallback(),
  );
  await page.goto("/p/one");
  const editor = page.getByRole("textbox", { name: "Your reply" });
  const target = page.getByRole("button", { name: "Reply", exact: true });
  await expect(target).toBeVisible();
  fails = true;
  await editor.fill("Published once");
  await page.getByRole("button", { name: "Post reply" }).click();
  await expect(page.getByRole("alert")).toContainText("Reply posted.");
  await expect(editor).toHaveValue("");
  await expect(page.getByRole("button", { name: "Retry reply" })).toHaveCount(
    0,
  );
  await expect(page.getByText("No replies yet.")).toHaveCount(0);
  await target.click();
  await editor.fill("New draft");
  const retry = page.getByRole("button", { name: "Reload replies" });
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(retry).toHaveAttribute("aria-disabled", "false");
  await expect(retry).toBeFocused();
  await expect(page.getByRole("alert")).toContainText("Reply posted.");
  fails = false;
  await page.keyboard.press("Enter");
  await expect(retry).toHaveCount(0);
  await expect(page.locator("#replies")).toBeFocused();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(editor).toHaveValue("New draft");
  await expect(page.getByText("Replying to @draft-reader")).toBeVisible();
  expect(api.submitted).toHaveLength(1);
});

test("list recovery can't clear an uncertain publication or write its contents again", async ({
  page,
}) => {
  const api = await fixture(page);
  await page.route(
    "**/api/v1/posts/one/replies?*",
    (route) => route.abort("internetdisconnected"),
    { times: 1 },
  );
  await page.goto("/p/one");
  const reload = page.getByRole("button", { name: "Reload replies" });
  await expect(reload).toBeVisible();
  const editor = page.getByRole("textbox", { name: "Your reply" });
  api.fail(true);
  await editor.fill("Do not re-send");
  await page.getByRole("button", { name: "Post reply" }).click();
  const retry = page.getByRole("button", { name: "Retry reply", exact: true });
  await expect(retry).toBeVisible();
  await reload.click();
  await expect(reload).toHaveCount(0);
  await expect(editor).toHaveValue("Do not re-send");
  await expect(editor).toHaveAttribute("readonly", "");
  await expect(page.getByRole("alert")).toContainText("couldn’t confirm");
  expect(api.submitted).toHaveLength(1);
  api.fail(false);
  await retry.click();
  await expect(editor).toHaveValue("");
  expect(api.submitted).toEqual([api.submitted[0], api.submitted[0]]);
});

test("access denied on a later page clears stale controls and restarts recovery at page one", async ({
  page,
}) => {
  const api = await fixture(page);
  const pages: string[] = [];
  await page.route("**/api/v1/posts/one/replies?*", async (route) => {
    const current = new URL(route.request().url()).searchParams.get("page")!;
    pages.push(current);
    if (current === "2")
      return route.fulfill({ status: 404, json: { error: "Unavailable." } });
    if (pages.length > 1) return route.fallback();
    return route.fulfill({
      json: {
        replies: [
          {
            id: "known",
            author: "draft-reader",
            authorKind: "named",
            parent: null,
            createdAt: Date.now(),
            editedAt: null,
            canManage: true,
            body: "My reply",
          },
        ],
        next: true,
      },
    });
  });
  await page.goto("/p/one");
  const edit = page.getByRole("button", { name: "Edit", exact: true });
  await expect(edit).toBeVisible();
  await page.getByRole("button", { name: "More replies" }).click();
  const reload = page.getByRole("button", { name: "Reload replies" });
  await expect(reload).toBeVisible();
  await expect(edit).toHaveCount(0);
  await expect(page.getByText("No replies yet.")).toHaveCount(0);
  await reload.click();
  await expect(edit).toBeVisible();
  expect(pages).toEqual(["1", "2", "1"]);
  expect(api.submitted).toHaveLength(0);
});

async function pagedThread(page: Page, pages: number) {
  const api = await fixture(page);
  const reads: number[] = [];
  const row = (n: number): Reply => ({
    id: `part-${n}`,
    author: "draft-reader",
    authorKind: "named",
    parent: null,
    createdAt: Date.now(),
    editedAt: null,
    canManage: true,
    body: `Part ${n}`,
  });
  await page.route("**/api/v1/posts/one/replies?*", (route) => {
    const n = Number(new URL(route.request().url()).searchParams.get("page"));
    reads.push(n);
    const replies = Array.from({ length: n === 1 ? 50 : 1 }, (_, i) =>
      row(n === 1 ? i + 1 : 49 + n),
    );
    if (api.submitted.length) {
      // Offset pages may overlap. Never render a duplicate keyed row.
      if (n === 2) replies.unshift(row(50));
      if (n === pages)
        replies.push({
          ...row(99),
          ...receipt,
          parent: (api.submitted[0] as { parent: string }).parent,
          body: "A nested reply",
        });
    }
    return route.fulfill({ json: { replies, next: n < pages } });
  });
  const editor = page.getByRole("textbox", { name: "Your reply" });
  const submit = page.getByRole("button", { name: "Post reply", exact: true });
  const more = page.getByRole("button", { name: "More replies", exact: true });
  const view = page.getByRole("button", { name: "View reply" });
  const child = page.locator(`#reply-${receipt.id}.depth-1`);
  async function publish(loaded = pages) {
    await page.goto(`/p/one#reply-part-${49 + loaded}`);
    for (let i = 1; i < loaded; i++) await more.click();
    const target = page.locator(`#reply-part-${49 + loaded}`);
    await expect(target).toBeInViewport();
    await target.getByRole("button", { name: "Reply", exact: true }).click();
    await editor.fill("A nested reply");
    await editor.press("Tab");
    await expect(submit).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(editor).toHaveValue("");
    await expect(submit).toHaveAttribute("aria-disabled", "false");
    expect(api.submitted).toEqual([
      {
        body: "A nested reply",
        parent: `part-${49 + loaded}`,
        requestId: expect.any(String),
      },
    ]);
  }
  return { ...api, reads, publish, editor, submit, more, view, child };
}

test("a paged reply stays nested and the reader chooses when to revisit its deep link", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { reads, publish, submit, editor, view, child } = await pagedThread(
    page,
    2,
  );
  await publish();
  await expect(page.locator("article.reply")).toHaveCount(52);
  expect(reads).toEqual([1, 2, 1, 2]);
  await expect(page.getByText("Reply posted.", { exact: true })).toBeVisible();
  await expect(child).toContainText("A nested reply");
  await expect(submit).toBeFocused();
  await expect(submit).toBeInViewport();
  await expect(child).not.toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(view).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(child).toBeFocused();
  await expect(child).toBeInViewport();
  await editor.fill("New draft");
  await expect(view).toHaveCount(0);
  await expect(page.getByText("Reply posted.", { exact: true })).toHaveCount(0);
});

for (const loaded of [1, 4])
  test(`automatic post refresh is bounded (${loaded} pages opened)`, async ({
    page,
  }) => {
    const { reads, publish, view, submit, child } = await pagedThread(page, 4);
    await publish(loaded);
    expect(reads).toEqual(loaded === 1 ? [1, 1] : [1, 2, 3, 4, 1, 2, 3]);
    await expect(
      page.getByText("Reply posted.", { exact: true }),
    ).toBeVisible();
    await expect(submit).toBeFocused();
    await expect(view).toHaveCount(0);
    await expect(child).toHaveCount(0);
    if (loaded === 4) {
      await page
        .getByRole("button", { name: "Load more replies", exact: true })
        .click();
      await expect(view).toBeVisible();
      await expect(child).toHaveCount(1);
      expect(reads).toEqual([1, 2, 3, 4, 1, 2, 3, 4]);
    }
  });

for (const denied of [false, true])
  test(`partial post refresh: ${denied ? "denial clears old controls" : "read retry resumes the failed page"} without resending`, async ({
    page,
  }) => {
    const { reads, publish, editor, view, submitted, child } =
      await pagedThread(page, 2);
    let failed = false;
    await page.route("**/api/v1/posts/one/replies?page=2", (route) => {
      if (reads.length !== 3 || failed) return route.fallback();
      failed = true;
      if (denied)
        return route.fulfill({ status: 403, json: { error: "Unavailable." } });
      return route.abort("internetdisconnected");
    });
    await publish();
    await expect(page.getByRole("alert")).toContainText(
      "Reply posted. Couldn’t refresh replies.",
    );
    await expect(view).toHaveCount(0);
    await expect(page.locator("article.reply")).toHaveCount(denied ? 0 : 50);
    await expect(page.getByText("No replies yet.")).toHaveCount(0);
    if (!denied)
      await page
        .locator("#reply-part-1")
        .getByRole("button", { name: "Reply", exact: true })
        .click();
    await editor.fill("Keep this draft");
    await page.getByRole("button", { name: "Reload replies" }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(editor).toHaveValue("Keep this draft");
    await expect(view).toHaveCount(0);
    expect(reads).toEqual([1, 2, 1, denied ? 1 : 2]);
    expect(submitted).toHaveLength(1);
    if (!denied) {
      await expect(page.getByText("Replying to @draft-reader")).toBeVisible();
      await expect(child).toHaveCount(1);
    }
  });

test("leaving during a paged refresh stops further reads and keeps the new discussion untouched", async ({
  page,
}) => {
  const { reads, editor, submit, more, view, submitted } = await pagedThread(
    page,
    2,
  );
  const pending = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  await page.route("**/api/v1/posts/one/replies?page=1", async (route) => {
    if (submitted.length) {
      pending.resolve();
      await release.promise;
    }
    await route.fallback();
  });
  try {
    await page.goto("/p/one");
    await more.click();
    await expect(page.locator("#reply-part-51")).toBeVisible();
    await editor.fill("First discussion");
    await submit.click();
    await pending.promise;
    await expect(
      page.getByText("Reply posted.", { exact: true }),
    ).toBeVisible();
    await expect(view).toHaveCount(0);
    await page.getByRole("link", { name: "Back to discussions" }).click();
    await page
      .getByRole("link", { name: "Draft discussion two", exact: true })
      .click();
    await editor.fill("Different discussion");
    release.resolve();
    await page.waitForLoadState("networkidle");
    await expect(editor).toHaveValue("Different discussion");
    await expect(editor).toBeFocused();
    await expect(page.getByText("Reply posted.", { exact: true })).toHaveCount(
      0,
    );
    await expect(view).toHaveCount(0);
    expect(submitted).toHaveLength(1);
    expect(reads).toEqual([1, 2, 1]);
  } finally {
    release.resolve();
  }
});

for (const included of [true, false])
  test(`a paged receipt survives a shorter returned list ${included ? "with" : "without"} its target`, async ({
    page,
  }) => {
    const { reads, publish, submitted, submit, view, more, child } =
      await pagedThread(page, 2);
    await page.route("**/api/v1/posts/one/replies?page=1", async (route) => {
      if (!submitted.length) return route.fallback();
      const parent: Reply = {
        id: "part-51",
        author: "reader",
        authorKind: "named",
        parent: null,
        body: "Part 51",
        createdAt: Date.now(),
        editedAt: null,
        canManage: false,
      };
      const current = {
        ...parent,
        ...receipt,
        parent: parent.id,
        body: "A nested reply",
        canManage: true,
        author: "draft-reader",
      };
      reads.push(1);
      return route.fulfill({
        json: { replies: included ? [parent, current] : [parent], next: false },
      });
    });
    await publish();
    expect(reads).toEqual([1, 2, 1]);
    await expect(submit).toBeFocused();
    await expect(
      page.getByText("Reply posted.", { exact: true }),
    ).toBeVisible();
    await expect(page.locator("article.reply")).toHaveCount(included ? 2 : 1);
    await expect(page.locator("#reply-part-50")).toHaveCount(0);
    await expect(view).toHaveCount(included ? 1 : 0);
    await expect(child).toHaveCount(included ? 1 : 0);
    await expect(more).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Load more replies" }),
    ).toHaveCount(0);
  });

test("Reply and Edit reveal the active destination and keep the draft on Cancel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await fixture(page);
  const rows: Reply[] = Array.from({ length: 12 }, (_, i) => ({
    id: "reply-" + i,
    authorKind: i === 1 ? "anonymous" : "named",
    author: i === 1 ? "nobody" : i === 4 ? "draft-reader" : "library-visitor",
    canManage: i === 4,
    parent: null,
    body: "A notice at the bus stop can be more useful than an app. " + i,
    createdAt: Date.now(),
    editedAt: null,
  }));
  await page.route("**/api/v1/posts/one/replies?*", (r) =>
    r.fulfill({ json: { replies: rows, next: false } }),
  );
  await page.goto("/p/one");
  const editor = page.getByRole("textbox", { name: "Your reply" });
  const row = page.locator("article.reply");
  const cancel = page.getByRole("button", { name: "Cancel", exact: true });
  const reply = (i: number) =>
    row.nth(i).getByRole("button", { name: "Reply", exact: true });
  const visible = async (description: string) => {
    await expect(editor).toBeFocused();
    await expect(page.getByText(description, { exact: true })).toBeInViewport({
      ratio: 1,
    });
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await expect(editor).toBeInViewport({ ratio: 1 });
    await expect(editor).toHaveAccessibleDescription(description);
  };
  await expect(row).toHaveCount(12);
  await page.evaluate(() => document.fonts.ready);
  await row
    .first()
    .evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 96));
  await reply(0).press("Enter");
  await visible("Replying to @library-visitor");
  const draft = "Leave a space for dates.";
  await page.keyboard.insertText(draft);
  await reply(1).click();
  await visible("Replying to @nobody");
  await page.setViewportSize({ width: 320, height: 280 });
  await row.nth(4).evaluate((el) => el.scrollIntoView({ block: "center" }));
  await row.nth(4).getByRole("button", { name: "Edit", exact: true }).click();
  await visible("Editing your reply");
  await expect(editor).toHaveValue(rows[4]!.body);
  await cancel.press("Enter");
  await visible("Replying to @nobody");
  await expect(editor).toHaveValue(draft);
  await cancel.press("Enter");
  await expect(editor).toHaveAccessibleDescription("");
  await expect(editor).toHaveValue(draft);
  expect(api.submitted).toEqual([]);
});

test("a short discussion keeps the exact parent through a folded draft and publication", async ({
  page,
}) => {
  const api = await fixture(page);
  const base: Reply = {
    id: "early",
    authorKind: "named",
    author: "draft-reader",
    canManage: true,
    parent: null,
    createdAt: Date.now(),
    editedAt: null,
    body: "Do you mean this Friday?",
  };
  const target = {
    ...base,
    id: "late",
    parent: "early",
    body: "Next Friday, after dusk.",
  };
  await page.route("**/api/v1/posts/one/replies?*", (route) =>
    route.fulfill({
      json: {
        replies: [
          base,
          target,
          ...(api.submitted.length
            ? [
                {
                  ...target,
                  ...receipt,
                  parent: "late",
                  body: "I can do that.",
                },
              ]
            : []),
        ],
        next: false,
      },
    }),
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/p/one");
  const late = page.locator("#reply-late");
  const earlyToggle = page.locator("#reply-early [aria-expanded]");
  const editor = page.getByRole("textbox", { name: "Your reply" });
  await late.getByRole("button", { name: "Reply", exact: true }).press("Enter");
  await editor.fill("I can do that.");
  await earlyToggle.press("Enter");
  await expect(late).toBeHidden();
  await page
    .getByRole("button", {
      name: "Replying to @draft-reader Next Friday, after dusk.",
    })
    .press("Enter");
  await expect(late).toBeFocused();
  await late.getByRole("button", { name: "Back to draft" }).press("Enter");
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue("I can do that.");
  await earlyToggle.press("Enter");
  await expect(late).toBeHidden();
  const submit = page.getByRole("button", { name: "Post reply", exact: true });
  await submit.press("Enter");
  await expect(page.getByText("Reply posted.", { exact: true })).toBeVisible();
  const child = page.locator("#reply-" + receipt.id);
  await expect(child).toBeVisible();
  await expect(submit).toBeFocused();
  await earlyToggle.press("Enter");
  await expect(child).toBeHidden();
  await page.getByRole("button", { name: "View reply" }).press("Enter");
  await expect(child).toBeFocused();
  await expect(child).toBeInViewport();
  expect(api.submitted).toEqual([
    { requestId: expect.any(String), body: "I can do that.", parent: "late" },
  ]);
});

test("More replies hands keyboard focus to a newly arrived target, never the footer", async ({
  page,
}) => {
  const { more, reads } = await pagedThread(page, 3);
  await page.goto("/p/one#reply-part-52");
  await more.press("Enter");
  await expect(page.locator("#reply-part-51")).toBeFocused();
  await more.press("Enter");
  await expect(page.locator("#reply-part-52")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("#reply-part-52 .post-author")).toBeFocused();
  expect(reads).toEqual([1, 2, 3]);
});

test.describe("reading another page", () => {
  test.use({ hasTouch: true });
  for (const input of ["tap", "keyboard"])
    test(`the receipt keeps the correct cue as Load becomes View by ${input}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 640 });
      const { publish, view, child, reads } = await pagedThread(page, 2);
      await publish(1);
      const load = page.getByRole("button", {
        name: "Load more replies",
        exact: true,
      });
      await page.keyboard.press("Tab");
      await expect(load).toBeFocused();
      await expect(load).toHaveCSS("outline-width", "2px");
      if (input === "tap") await load.tap();
      else await page.keyboard.press("Enter");
      await expect(view).toBeFocused();
      if (input === "tap") {
        await expect(view).toHaveCSS("outline-style", "none");
        await expect(view).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await view.tap();
      } else {
        await expect(view).toHaveCSS("outline-width", "2px");
        await page.keyboard.press("Enter");
      }
      await expect(child).toBeFocused();
      expect(
        await child.evaluate(
          (el) => getComputedStyle(el, "::after").content !== "none",
        ),
      ).toBe(input === "keyboard");
      expect(reads).toEqual([1, 1, 2]);
    });

  test("a click or tap on the focused More button does not transfer a keyboard cue", async ({
    page,
  }) => {
    const { more, reads } = await pagedThread(page, 4);
    await page.goto("/p/one#reply-part-52");
    const rail = async (n: number) => {
      const row = page.locator("#reply-part-" + n);
      await expect(row).toBeFocused();
      return row.evaluate((el) => {
        const style = getComputedStyle(el, "::after");
        return style.content === "none"
          ? 0
          : parseFloat(style.borderInlineStartWidth);
      });
    };
    const reachMore = async () => {
      await more.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(more).toBeFocused();
      await expect(more).toHaveCSS("outline-width", "2px");
    };
    await reachMore();
    await more.click();
    expect(await rail(51)).toBe(0);
    await reachMore();
    await more.tap();
    expect(await rail(52)).toBe(0);
    await reachMore();
    await page.keyboard.press("Enter");
    expect(await rail(53)).toBe(2);
    expect(reads).toEqual([1, 2, 3, 4]);
  });

  test("Tab away during a delayed click keeps the new keyboard destination", async ({
    page,
  }) => {
    const { more } = await pagedThread(page, 2);
    const pending = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route("**/api/v1/posts/one/replies?page=2", async (route) => {
      pending.resolve();
      await release.promise;
      await route.fallback();
    });
    try {
      await page.goto("/p/one");
      await more.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await more.click();
      await pending.promise;
      await expect(more).toBeFocused();
      await expect(more).toHaveCSS("outline-style", "none");
      await page.keyboard.press("Tab");
      await expect(more).not.toBeFocused();
      const next = await page.evaluateHandle(() => document.activeElement);
      release.resolve();
      const arrival = page.locator("#reply-part-51");
      await expect(arrival).toBeVisible();
      expect(
        await next.evaluate(
          (el) => el !== document.body && el === document.activeElement,
        ),
      ).toBe(true);
      await expect(arrival).not.toHaveAttribute("data-pointer-focus");
    } finally {
      release.resolve();
    }
  });
});

test("a deferred page neither claims complete totals nor steals editor focus", async ({
  page,
}) => {
  const { submitted } = await fixture(page);
  const root: Reply = {
    id: "first",
    authorKind: "named",
    author: "draft-reader",
    canManage: true,
    parent: null,
    createdAt: Date.now(),
    editedAt: null,
    body: "Which day?",
  };
  let release!: () => void;
  const delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/posts/one/replies?*", async (route) => {
    const more =
      new URL(route.request().url()).searchParams.get("page") === "2";
    if (more) await delay;
    return route.fulfill({
      json: {
        replies: more
          ? [{ ...root, id: "extra", parent: "first", body: "Sunday." }]
          : [root, { ...root, id: "second", parent: "first", body: "Friday." }],
        next: !more,
      },
    });
  });
  await page.goto("/p/one#reply-extra");
  const toggle = page.locator("#reply-first .branch-toggle");
  await expect(toggle).toContainText("1 loaded");
  await toggle.press("Enter");
  await page
    .getByRole("button", { name: "More replies", exact: true })
    .press("Enter");
  const editor = page.getByRole("textbox", { name: "Your reply" });
  await editor.fill("Actually, Saturday.");
  release();
  await expect(toggle).toContainText("2 replies");
  await expect(page.locator("#reply-extra")).toBeVisible();
  await expect(editor).toBeFocused();
  await expect(editor).toBeInViewport();
  await expect(editor).toHaveValue("Actually, Saturday.");
  expect(submitted).toEqual([]);
});

test("the same Reply control gives taps a quiet editor and keyboard a visible cue", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/p/one");
  const editor = page.getByRole("textbox", { name: "Your reply" });
  const reply = page.getByRole("button", { name: "Reply", exact: true });
  const rail = () =>
    page.locator(".reply-surface").evaluate((el) => {
      const style = getComputedStyle(el, "::before");
      return style.content === "none"
        ? 0
        : parseFloat(style.borderInlineStartWidth);
    });
  await reply.click();
  await expect(editor).toBeFocused();
  expect(await rail()).toBe(0);
  await page.keyboard.type("A note");
  expect(await rail()).toBe(0);
  await reply.press("Enter");
  await expect(editor).toBeFocused();
  expect(await rail()).toBe(2);
  await editor.click();
  expect(await rail()).toBe(0);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(editor).toBeFocused();
  expect(await rail()).toBe(2);
  await expect(editor).toHaveValue("A note");
});
