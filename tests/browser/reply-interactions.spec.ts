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

test.describe("reply edit times", () => {
  test.use({ locale: "en-GB", timezoneId: "America/New_York" });

  test("only live edits show a local clock or an earlier date across midnight", async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date("2026-12-12T05:15:00Z"));
    await page.setViewportSize({ width: 320, height: 700 });
    const { replies } = await fixture(page);
    const created = "2026-12-12T04:00:00.000Z";
    const earlier = "2026-12-12T04:59:23.000Z";
    const today = "2026-12-12T05:09:02.000Z";
    for (const reply of replies) reply.createdAt = Date.parse(created);
    replies.push({ ...replies[0]!, id: "plain" });
    replies[0]!.editedAt = Date.parse(earlier);
    replies[1]!.editedAt = Date.parse(today);
    replies[2]!.editedAt = Date.parse(earlier);
    await page.goto("/p/thread");

    const named = page.locator("#reply-other time");
    const anonymous = page.locator("#reply-own time");
    await expect(named).toHaveCount(2);
    await expect(named.first()).toHaveAttribute("datetime", created);
    await expect(named.last()).toHaveAttribute("datetime", earlier);
    await expect(named.last().locator("[title]")).toHaveText(
      /Edited 11\/12\/2026,? 23:59/,
    );
    await expect(anonymous).toHaveCount(2);
    await expect(anonymous.last().locator("[title]")).toHaveText(
      "Edited 00:09",
    );
    await expect(anonymous.last()).toHaveAttribute("datetime", today);
    expect(await anonymous.last().ariaSnapshot()).toMatch(
      /Edited 12 December 2026.*00:09:02/,
    );
    await expect(page.locator("#reply-plain time")).toHaveCount(1);
    await expect(page.locator("#reply-deleted time")).toHaveCount(0);

    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    for (const stamps of [named, anonymous]) {
      expect(
        await stamps.last().evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return (
            rect.left >= 0 &&
            rect.right <= document.documentElement.clientWidth &&
            el.scrollWidth <= el.clientWidth
          );
        }),
      ).toBe(true);
    }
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

test("guests can fold a branch, follow a public excerpt and return without a write", async ({
  page,
}) => {
  const { replies, writes } = await fixture(page, false);
  const first = replies[0]!;
  replies.push(
    {
      ...first,
      id: "branch",
      parent: first.id,
      body: "The morning timetable.",
    },
    { ...first, id: "child", parent: "branch", body: "The evening timetable." },
    { ...first, id: "leaf", parent: "child", body: "Friday works for me." },
    { ...first, id: "sibling", parent: first.id, body: "Only Sundays here." },
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/p/thread");
  const root = page.locator("#reply-other");
  const leaf = page.locator("#reply-leaf");
  const fold = root.getByRole("button", {
    name: "Hide 4 replies in @river’s thread",
  });
  const nested = page.locator("#reply-branch [aria-expanded]");
  await nested.press("Enter");
  await expect(nested).toBeFocused();
  await expect(leaf).toBeHidden();
  await expect(page.locator("#reply-sibling")).toBeVisible();
  await fold.press("Enter");
  const open = root.getByRole("button", {
    name: "Show 4 replies in @river’s thread",
  });
  await expect(open).toBeFocused();
  await expect(page.locator("#reply-sibling")).toBeHidden();
  await expect(page.locator("#reply-own")).toBeVisible();
  await open.press("Space");
  await expect(fold).toBeFocused();
  await expect(leaf).toBeHidden();
  await fold.press("Space");
  await page.evaluate(() => {
    location.hash = "reply-leaf";
  });
  await expect(leaf).toBeFocused();
  await expect(leaf).toBeInViewport();
  await expect(nested).toHaveAttribute("aria-expanded", "true");
  await leaf
    .getByRole("button", { name: /In reply to @river The evening timetable/ })
    .press("Enter");
  const child = page.locator("#reply-child");
  await expect(child).toBeFocused();
  await child.getByRole("button", { name: /Hide 1 reply/ }).press("Enter");
  await expect(leaf).toBeHidden();
  await child.getByRole("button", { name: "Back to reply" }).press("Enter");
  await expect(leaf).toBeFocused();
  await expect(leaf).toBeInViewport();
  expect(writes).toEqual([]);
});

test.describe("reply navigation", () => {
  test.use({ hasTouch: true });

  test("the same control can switch between keyboard, click and tap without a sticky frame", async ({
    page,
  }) => {
    const { replies, writes } = await fixture(page, false);
    const root = replies[0]!;
    replies.push(
      { ...root, id: "first", parent: root.id },
      { ...root, id: "last", parent: root.id },
    );
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/p/thread#reply-other");
    const source = page.locator("#reply-other");
    const fold = source.locator(".branch-toggle");
    const last = page.locator("#reply-last");
    const quote = last.locator(".reply-origin");
    const line = () =>
      fold.locator(":scope > span").evaluate((label) => {
        const style = getComputedStyle(label, "::after");
        return style.content === "none"
          ? 0
          : parseFloat(style.borderBlockEndWidth);
      });
    await expect(source).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(fold).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(last).toBeHidden();
    await expect(fold).toHaveCSS("outline-style", "none");
    expect(await line()).toBe(2);

    for (const activate of [() => fold.click(), () => fold.tap()]) {
      await activate();
      await expect(fold).toBeFocused();
      await expect(last).toBeVisible();
      await expect(fold).toHaveCSS("outline-style", "none");
      await expect(fold).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      expect(await line()).toBe(0);
      await page.keyboard.press("Space");
      await expect(last).toBeHidden();
      expect(await line()).toBe(2);
    }
    await page.keyboard.press("Enter");
    await quote.tap();
    await expect(source).toBeFocused();
    expect(
      await source.evaluate((el) => getComputedStyle(el, "::after").content),
    ).toBe("none");
    await source.getByRole("button", { name: "Back to reply" }).click();
    await expect(last).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(last.locator("a.post-author")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(quote).toBeFocused();
    await expect(quote).toHaveCSS("outline-style", "none");
    await expect(quote.locator("span").first()).toHaveCSS(
      "text-decoration-line",
      "underline",
    );
    await page.emulateMedia({ forcedColors: "active" });
    if (
      await page.evaluate(() => matchMedia("(forced-colors: active)").matches)
    ) {
      await expect(quote).toHaveCSS("outline-width", "2px");
    }
    expect(writes).toEqual([]);
  });
});

test("long parent excerpts stay short; a small owner's score never displaces editing", async ({
  page,
}) => {
  const { replies } = await fixture(page);
  const root = replies[0]!,
    owner = replies[1]!;
  const long = "Friday at dusk.\n\n" + "🌕".repeat(990);
  replies.push(
    { ...root, id: "long", parent: root.id, body: long },
    { ...owner, id: "mine", parent: "long" },
    { ...owner, id: "another", parent: "long" },
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/p/thread");
  const origin = page.locator("#reply-another .reply-origin");
  await expect(origin).toContainText("Friday at dusk. 🌕");
  const text = await origin.innerText();
  expect(text).toContain("…");
  expect(text).not.toContain("�");
  expect(Array.from(text).length).toBeLessThan(130);
  await origin.press("Enter");
  await expect(page.locator("#reply-long")).toBeFocused();
  await expect(page.locator("#reply-long header")).toBeInViewport();
  await expect(
    page.getByRole("button", { name: "Back to reply" }),
  ).toBeInViewport();
  await page
    .locator("#reply-long")
    .getByRole("button", { name: "Reply", exact: true })
    .press("Enter");
  const preview = page.locator(".target-preview");
  expect(Array.from(await preview.innerText()).length).toBeLessThan(130);
  await preview.press("Enter");
  await expect(
    page.getByRole("button", { name: "Back to draft" }),
  ).toBeInViewport();
  await expect(page.locator("#reply-long > p")).toHaveText(long);
  const tools = page.locator("#reply-mine .reply-tools");
  await expect(
    tools.getByRole("button", { name: "Edit", exact: true }),
  ).toBeVisible();
  await expect(
    tools.getByRole("button", { name: "Delete", exact: true }),
  ).toBeVisible();
  for (const width of [320, 375, 380, 381, 390, 412, 413, 430]) {
    await page.setViewportSize({ width, height: 640 });
    expect(
      (await tools.boundingBox())?.height,
      "owner actions at " + width + "px",
    ).toBeLessThan(50);
  }
});
