import { expect, test, type Page } from "@playwright/test";
import type { ReplyPageItem } from "../../src/model";

async function fixture(page: Page, signedIn = true) {
  const replies: ReplyPageItem[] = [
    {
      id: "other",
      parent: null,
      author: "river",
      authorKind: "named",
      canManage: false,
      body: "A good place to start is with a smaller, quieter conversation.",
      createdAt: Date.now(),
      editedAt: null,
      interactions: {
        score: 2,
        vote: 0,
        reactions: [{ emoji: "👍", count: 1, active: false }],
      },
    },
    {
      id: "own",
      parent: null,
      author: "nobody",
      authorKind: "anonymous",
      canManage: true,
      body: "Some room to think before replying helps too.",
      createdAt: Date.now(),
      editedAt: null,
      interactions: { score: 0, vote: 0, reactions: [] },
    },
    {
      id: "deleted",
      parent: null,
      author: null,
      authorKind: "deleted",
      canManage: false,
      body: "",
      createdAt: Date.now(),
      editedAt: null,
    },
  ];
  let failWrite = false;
  let failRead = false;
  let delay: Promise<void> | undefined;
  const writes: unknown[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    const method = route.request().method();
    if (path === "/me")
      return route.fulfill({
        json: {
          account: signedIn
            ? { id: "reader", username: "reader", bio: "", feedEnabled: true }
            : null,
        },
      });
    if (path === "/status")
      return route.fulfill({ json: { previewData: false } });
    if (path === "/channels") return route.fulfill({ json: { channels: [] } });
    if (path === "/posts/thread")
      return route.fulfill({
        json: {
          post: {
            id: "thread",
            author: "river",
            title: "What makes a conversation comfortable?",
            body: "Small details matter. What works for you?",
            type: "Discussion",
            context: "",
            channels: [],
            createdAt: Date.now(),
            editedAt: null,
            solved: false,
            closesAt: null,
            score: 3,
            vote: 0,
            replies: replies.length,
            saved: false,
            muted: false,
            reactions: [],
            poll: [],
          },
        },
      });
    if (path === "/posts/thread/replies")
      return route.fulfill(
        failRead
          ? { status: 503, json: { error: "Read unavailable" } }
          : { json: { replies, next: false } },
      );
    if (path.includes("/replies/") && method === "PUT") {
      const body = route.request().postDataJSON();
      writes.push(body);
      if (delay) await delay;
      if (failWrite)
        return route.fulfill({
          status: 503,
          json: { error: "Couldn’t save this change. Try again." },
        });
      const reply = replies.find((item) => path.includes(`/${item.id}/`))!;
      if (path.endsWith("/vote")) {
        reply.interactions!.score += body.value - reply.interactions!.vote;
        reply.interactions!.vote = body.value;
      } else {
        const reactions = reply.interactions!.reactions;
        const reaction = reactions.find((item) => item.emoji === body.emoji);
        if (reaction) {
          reaction.count += body.active ? 1 : -1;
          reaction.active = body.active;
        } else reactions.push({ emoji: body.emoji, count: 1, active: true });
        reply.interactions!.reactions = reactions.filter(
          (item) => item.count > 0,
        );
      }
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({
      status: 404,
      json: { error: "Unexpected test endpoint" },
    });
  });
  return {
    writes,
    replies,
    failWrite: (value: boolean) => (failWrite = value),
    failRead: (value: boolean) => (failRead = value),
    delay: (value: Promise<void> | undefined) => (delay = value),
  };
}

test("reply votes and reactions preserve focus and drafts, with explicit failed refresh recovery", async ({
  page,
}) => {
  const api = await fixture(page);
  await page.goto("/p/thread");
  const reply = page.locator("#reply-other");
  const up = reply.getByRole("button", { name: "Upvote reply" });
  await page
    .getByRole("textbox", { name: "Your reply" })
    .fill("Keep this unfinished thought");
  let release!: () => void;
  api.delay(new Promise<void>((resolve) => (release = resolve)));
  await up.click();
  await expect(up).toBeFocused();
  await expect(up).toHaveAttribute("aria-disabled", "true");
  await up.dispatchEvent("click");
  expect(api.writes).toHaveLength(1);
  release();
  api.delay(undefined);
  await expect(up).toHaveAttribute("aria-pressed", "true");
  await expect(up).toBeFocused();
  await up.click();
  await expect(up).toHaveAttribute("aria-pressed", "false");
  api.failWrite(true);
  await up.click();
  await expect(reply.getByRole("alert")).toContainText("Couldn’t save");
  await expect(up).toHaveAttribute("aria-pressed", "false");
  api.failWrite(false);
  api.failRead(true);
  await up.click();
  await expect(reply.getByRole("alert")).toContainText("Saved, but");
  const count = api.writes.length;
  await up.dispatchEvent("click");
  expect(api.writes).toHaveLength(count);
  api.failRead(false);
  await reply.getByRole("button", { name: "Refresh counts" }).click();
  await expect(up).toHaveAttribute("aria-pressed", "true");
  await expect(reply.getByLabel("Add reply reaction")).toBeFocused();
  await reply.getByLabel("Add reply reaction").click();
  await reply.getByRole("button", { name: "React ❤️", exact: true }).click();
  await expect(
    reply.getByRole("button", { name: "❤️, 1 reaction" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(reply.getByLabel("Add reply reaction")).toBeFocused();
  await reply.getByRole("button", { name: "❤️, 1 reaction" }).click();
  await expect(
    reply.getByRole("button", { name: "❤️, 1 reaction" }),
  ).toHaveCount(0);
  await expect(reply.getByLabel("Add reply reaction")).toBeFocused();
  await expect(page.getByRole("textbox", { name: "Your reply" })).toHaveValue(
    "Keep this unfinished thought",
  );
});

test("ownership, anonymous attribution and deleted placeholders remain correct at phone widths", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/p/thread");
  await expect(
    page.locator("#reply-own").getByRole("button", { name: "Upvote reply" }),
  ).toBeDisabled();
  await expect(page.locator("#reply-own").getByRole("link")).toHaveCount(0);
  await expect(
    page
      .locator("#reply-own")
      .getByRole("button", { name: "Edit", exact: true }),
  ).toBeVisible();
  await expect(page.locator("#reply-deleted").getByRole("button")).toHaveCount(
    0,
  );
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.locator("#reply-other").getByLabel("Add reply reaction").click();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
    await page.keyboard.press("Escape");
  }
  await page.screenshot({
    path: "/tmp/decognito-reply-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "/tmp/decognito-reply-mobile.png",
    fullPage: true,
  });
});

test("signed-out reply interaction asks for sign in without a write", async ({
  page,
}) => {
  const api = await fixture(page, false);
  await page.goto("/p/thread");
  await page
    .locator("#reply-other")
    .getByRole("button", { name: "Upvote reply" })
    .click();
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeVisible();
  expect(api.writes).toEqual([]);
});

test("separated and deeply nested replies show only their public parent", async ({
  page,
}) => {
  const { replies, writes } = await fixture(page);
  const [first, anonymous, deleted] = replies;
  if (!first || !anonymous || !deleted)
    throw new Error("Missing reply fixture.");
  const handle = "woodwork-museum-member-2";
  replies.push(
    { ...first, id: "branch", parent: first.id, author: handle },
    { ...anonymous, id: "private", parent: "branch" },
    { ...first, id: "child", parent: "private" },
    { ...deleted, id: "removed", parent: "child" },
    { ...first, id: "grandchild", parent: "removed" },
    { ...first, id: "cousin", parent: "branch" },
    { ...first, id: "sibling", parent: first.id },
    { ...first, id: "unloaded", parent: "elsewhere" },
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/p/thread");
  const row = (id: string) => page.locator("#reply-" + id);
  await expect(
    row("child").getByText("In reply to @nobody", { exact: true }),
  ).toBeVisible();
  await expect(row("child")).not.toContainText("@reader");
  await expect(row("private").getByRole("link")).toHaveCount(0);
  await expect(
    row("branch").getByRole("link", { name: "@" + handle }),
  ).toHaveAttribute("href", "/@" + handle);
  await expect(row("removed")).toHaveText("Deleted reply");
  await expect(row("cousin")).toContainText("In reply to @" + handle);
  await expect(row("sibling")).toContainText("In reply to @river");
  for (const name of ["grandchild", "unloaded", "branch"])
    await expect(row(name)).not.toContainText("In reply to");
  const focusTargets = await row("child")
    .locator("a,summary,button:visible")
    .evaluateAll((nodes) =>
      nodes.map((el) => {
        const r = el.getBoundingClientRect();
        return Math.min(r.width, r.height);
      }),
    );
  expect(Math.min(...focusTargets)).toBeGreaterThanOrEqual(44);
  await page.evaluate(() => (document.documentElement.style.fontSize = "32px"));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
  expect(writes).toEqual([]);
});

test("reply reactions stay clear of the bottom bar and preserve keyboard focus", async ({
  page,
}) => {
  const { writes } = await fixture(page);
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto("/p/thread");
  const row = page.locator("#reply-other");
  const add = row.getByLabel("Add reply reaction");
  await add.waitFor();
  await add.evaluate((el) => {
    const edge = document
      .querySelector(".bottom-navigation")!
      .getBoundingClientRect().top;
    window.scrollBy(0, el.getBoundingClientRect().bottom - edge + 12);
    el.focus({ preventScroll: true });
  });
  await page.keyboard.press("Enter");
  const choices = row.getByRole("button", { name: /^React / });
  await expect(choices).toHaveCount(6);
  await expect
    .poll(() =>
      choices.evaluateAll((buttons) => {
        const edge = document
          .querySelector(".bottom-navigation")!
          .getBoundingClientRect().top;
        return buttons.every((el) => {
          const r = el.getBoundingClientRect();
          return (
            r.top >= 0 &&
            r.bottom <= edge &&
            r.left >= 0 &&
            r.right <= innerWidth &&
            el.contains(
              document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
            )
          );
        });
      }),
    )
    .toBe(true);
  await page.keyboard.press("Tab");
  await expect(choices.first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();
  await expect(choices).toHaveCount(0);
  expect(writes).toEqual([]);
});
