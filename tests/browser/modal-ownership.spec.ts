import { expect, test, type Page } from "@playwright/test";
import type { AttributedPost } from "../../src/model";

async function fixture(page: Page) {
  const mine: AttributedPost = {
    id: "mine",
    author: "maple",
    authorKind: "named",
    canManage: true,
    title: "My reading list",
    body: "What I read last week.",
    type: "Discussion",
    context: "",
    createdAt: Date.now(),
    editedAt: null,
    solved: false,
    closesAt: null,
    channels: ["art"],
    score: 0,
    replies: 0,
    vote: 0,
    saved: false,
    muted: false,
    reactions: [],
    poll: [],
  };
  const other = {
    ...mine,
    id: "other",
    author: "oak",
    canManage: false,
    title: "A different discussion",
  };
  let posts = [mine, other];
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<number>();
  const writes: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname.slice(7);
    if (request.method() !== "GET") {
      writes.push(request.method() + " " + path);
      started.resolve();
      const status = await release.promise;
      if (status === 200 && path === "/posts/mine") posts = [other];
      return route.fulfill({
        status,
        json:
          status === 200 ? { ok: true } : { error: "Earlier request failed." },
      });
    }
    if (path === "/me")
      return route.fulfill({
        json: {
          account: {
            id: "reader",
            username: mine.author,
            feedEnabled: true,
            bio: "",
          },
        },
      });
    if (path === "/status")
      return route.fulfill({ json: { anonymousPublishing: false } });
    if (path === "/channels") return route.fulfill({ json: { channels: [] } });
    if (path === "/posts")
      return route.fulfill({ json: { posts, next: false } });
    if (path.endsWith("/replies"))
      return route.fulfill({ json: { replies: [], next: false } });
    const post = posts.find((item) => path === "/posts/" + item.id);
    if (post) return route.fulfill({ json: { post } });
    if (path === "/posts/mine")
      return route.fulfill({
        status: 404,
        json: { error: "That discussion is unavailable." },
      });
    throw new Error("Unexpected fixture path: " + path);
  });
  const dialog = page.getByRole("dialog");
  async function open(kind: "report" | "delete") {
    const card = page
      .locator("article.post-card")
      .filter({ hasText: kind === "report" ? other.title : mine.title });
    await card.getByLabel("Discussion options").click();
    await card
      .getByRole("button", {
        name: kind === "report" ? "Report post" : "Delete post",
      })
      .click();
  }
  async function submit(kind: "report" | "delete") {
    await open(kind);
    if (kind === "report")
      await dialog.getByRole("textbox").fill("Please review this discussion.");
    await dialog
      .getByRole("button", {
        name: kind === "report" ? "Send report" : "Delete post",
      })
      .click();
    await started.promise;
  }
  async function finish(status = 200) {
    const done = page.waitForResponse(
      (response) => response.request().method() !== "GET",
    );
    release.resolve(status);
    await (await done).finished();
    // Give the client the response and a render before checking the new editor.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  }
  return { open, submit, finish, dialog, writes };
}

test("a dismissed report cannot close an unrelated new post", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { submit, finish, dialog, writes } = await fixture(page);
  await page.goto("/");
  await submit("report");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "New post", exact: true }).click();
  const title = dialog.getByRole("textbox", { name: "Title" });
  await title.fill("A fresh thought");
  await finish();
  await expect(title).toBeFocused();
  await page.keyboard.type("!");
  await expect(title).toHaveValue("A fresh thought!");
  expect(writes).toEqual(["POST /posts/other/reports"]);
});

test("a dismissed deletion cannot navigate away from a different discussion", async ({
  page,
}) => {
  const { submit, finish, dialog, writes } = await fixture(page);
  await page.goto("/p/mine");
  await submit("delete");
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await page.getByRole("link", { name: "Back to discussions" }).click();
  await page.getByRole("link", { name: "A different discussion" }).click();
  const editor = page.getByRole("textbox", { name: "Your reply" });
  await editor.fill("A different draft");
  await finish();
  await expect(page).toHaveURL(/\/p\/other$/);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue("A different draft");
  expect(writes).toEqual(["DELETE /posts/mine"]);
});

test("a reopened report cannot receive the old error or repeat the pending write", async ({
  page,
}) => {
  const { submit, open, finish, dialog, writes } = await fixture(page);
  await page.goto("/");
  await submit("report");
  await page.keyboard.press("Escape");
  await open("report");
  const send = dialog.getByRole("button", { name: "Send report" });
  await expect(send).toBeDisabled();
  await dialog.getByRole("textbox").fill("This is a new report.");
  await dialog
    .locator("form")
    .evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await finish(503);
  await expect(send).toBeEnabled();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByRole("textbox")).toHaveValue(
    "This is a new report.",
  );
  expect(writes).toEqual(["POST /posts/other/reports"]);
});

for (const kind of ["report", "delete"] as const)
  test(`a current ${kind} still confirms its own action`, async ({ page }) => {
    const { submit, finish, dialog } = await fixture(page);
    await page.goto(kind === "delete" ? "/p/mine" : "/p/other");
    await submit(kind);
    await finish();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByText(
        kind === "delete" ? "Discussion deleted." : "Report recorded.",
      ),
    ).toBeVisible();
    await expect(page).toHaveURL(kind === "delete" ? /\/$/ : /\/p\/other$/);
    if (kind === "delete")
      await expect(
        page.getByRole("link", { name: "My reading list" }),
      ).toHaveCount(0);
  });

for (const kind of ["report", "delete"] as const)
  test(`Back dismisses a pending ${kind} and Forward cannot revive it`, async ({
    page,
  }) => {
    const { submit, finish, dialog, writes } = await fixture(page);
    await page.goto("/?view=latest");
    const deleting = kind === "delete";
    const title = deleting ? "My reading list" : "A different discussion";
    await page.getByRole("link", { name: title }).click();
    await submit(kind);
    await page.goBack();
    await expect(page).toHaveURL("/?view=latest");
    const dismissed = await dialog.count();
    if (!deleting) {
      // Return to the exact same route while the response is still pending.
      await page.goForward();
      await expect(page).toHaveURL("/p/other");
    }
    await finish();
    expect(dismissed).toBe(0);
    await expect(dialog).toHaveCount(0);
    if (deleting) {
      await expect(page.getByRole("link", { name: title })).toHaveCount(0);
      await page.goForward();
      await expect(page).toHaveURL("/p/mine");
      await expect(
        page.getByText("That discussion is unavailable."),
      ).toBeVisible();
    }
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByText(/Discussion deleted\.|Report recorded\./),
    ).toHaveCount(0);
    expect(writes).toHaveLength(1);
  });

for (const key of ["Enter", "Space"]) {
  test(`keyboard Report Cancel returns to the invoking discussion options (${key})`, async ({
    page,
  }) => {
    const { dialog, writes } = await fixture(page);
    await page.goto(key === "Enter" ? "/" : "/p/other");
    const post = page
      .locator("article.post-card")
      .filter({ hasText: "A different discussion" });
    const trigger = post.getByLabel("Discussion options");
    await trigger.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(
      post.getByRole("button", { name: "Report post" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await dialog
      .getByRole("button", { name: "Cancel", exact: true })
      .press(key);
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(
      post.getByRole("button", { name: "Report post" }),
    ).toBeHidden();
    expect(writes).toEqual([]);
  });
}

test("Back while Cancel is held leaves the next editor in control", async ({
  page,
}) => {
  const { open, dialog, writes } = await fixture(page);
  await page.goto("/");
  await page.getByRole("link", { name: "A different discussion" }).click();
  await expect(page).toHaveURL("/p/other");
  await open("report");
  await dialog.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.down("Space");
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "New post", exact: true }).click();
  const title = dialog.getByRole("textbox", { name: "Title" });
  await title.fill("An unrelated draft");
  await page.keyboard.up("Space");
  await page.keyboard.type("!");
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("An unrelated draft!");
  expect(writes).toEqual([]);
});
