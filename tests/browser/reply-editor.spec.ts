import { expect, test, type Page } from "@playwright/test";
import type { Account, Post, ReplyPageItem as Reply } from "../../src/model";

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
          json: fail ? { error: "Temporary test interruption" } : { ok: true },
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
    await route.fulfill({ json: { ok: true } });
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
    await expect(editor).toHaveAttribute("readonly", "");
    await expect(
      page.locator(".reply").getByRole("button", { name: "Edit", exact: true }),
    ).toBeDisabled();
    await page.keyboard.press("Enter");
    expect(mutations).toBe(1);
    release.resolve();
    await expect(editor).toHaveValue("");
    await expect(submit).toHaveAttribute("aria-disabled", "false");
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
  expect(api.submitted).toEqual([{ body: "Updated while replying" }]);
});
