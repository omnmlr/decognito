import { expect, test, type Page } from "@playwright/test";
import type { AttributedPost } from "../../src/model";

const account = {
  id: "anonymous-owner",
  username: "quiet-reader",
  bio: "",
  feedEnabled: true,
};
const id = "11111111-1111-4111-8111-111111111111";
const channel = {
  slug: "books",
  name: "Books",
  description: "",
  posts: 1,
  subscribed: true,
  pinned: false,
  muted: false,
};
const post: AttributedPost = {
  id,
  author: "nobody",
  authorKind: "anonymous",
  canManage: true,
  title: "An anonymous discussion",
  body: "A thoughtful post",
  context: "",
  type: "Discussion",
  createdAt: Date.now(),
  editedAt: null,
  solved: false,
  closesAt: null,
  channels: ["books"],
  score: 0,
  replies: 0,
  vote: 0,
  saved: false,
  muted: false,
  reactions: [],
  poll: [],
};
async function setup(
  page: Page,
  capability: () => unknown,
  list: AttributedPost[] = [],
) {
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/me") return route.fulfill({ json: { account } });
    if (path === "/api/v1/status")
      return route.fulfill({
        json: { previewData: false, anonymousPublishing: capability() },
      });
    if (path === "/api/v1/channels")
      return route.fulfill({ json: { channels: [channel] } });
    if (path === "/api/v1/posts")
      return route.fulfill({ json: { posts: list, next: false } });
    if (path === `/api/v1/posts/${id}`)
      return route.fulfill({ json: { post } });
    if (path === `/api/v1/posts/${id}/replies`)
      return route.fulfill({ json: { replies: [], next: false } });
    if (path === "/api/v1/session" && route.request().method() === "DELETE")
      return route.fulfill({ json: { ok: true } });
    return route.fulfill({
      status: 404,
      json: { error: "Unavailable fixture route" },
    });
  });
  await page.goto("/discussions");
}
async function composer(page: Page) {
  await page
    .getByRole("button", { name: "New post", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "New post" });
  await dialog
    .getByRole("textbox", { name: "Title", exact: true })
    .fill("A draft to keep");
  await dialog
    .getByRole("textbox", { name: "Post", exact: true })
    .fill("The complete unsent text.");
  await dialog
    .getByRole("combobox", { name: "Add channels" })
    .selectOption("books");
  return dialog;
}

test("anonymous choice requires strict server capability and can be declined before sending", async ({
  page,
}) => {
  await setup(page, () => "true");
  let dialog = await composer(page);
  await expect(
    dialog.getByRole("radio", { name: "@nobody", exact: true }),
  ).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await setup(page, () => true);
  dialog = await composer(page);
  await dialog.getByRole("radio", { name: "@nobody", exact: true }).check();
  await expect(
    dialog.getByText("The service still knows", { exact: false }),
  ).toBeVisible();
  await dialog
    .getByRole("radio", { name: "@quiet-reader", exact: true })
    .check();
  await expect(
    dialog.getByRole("button", { name: "Publish post", exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("textbox", { name: "Post", exact: true }),
  ).toHaveValue("The complete unsent text.");
});

test("capability withdrawal preserves the selected byline and never uses named endpoint", async ({
  page,
}) => {
  let available = true;
  const writes: string[] = [];
  await setup(page, () => available);
  await page.route("**/api/v1/anonymous/posts", (route) => {
    writes.push("anonymous");
    return route.fulfill({ json: { id } });
  });
  await page.route("**/api/v1/posts", (route) => {
    if (route.request().method() === "POST") writes.push("named");
    return route.fulfill({ json: { posts: [], next: false } });
  });
  const dialog = await composer(page);
  await dialog.getByRole("radio", { name: "@nobody", exact: true }).check();
  available = false;
  await dialog.getByRole("button", { name: "Publish as @nobody" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Anonymous publishing is unavailable",
  );
  await expect(
    dialog.getByRole("radio", { name: "@nobody", exact: true }),
  ).toBeChecked();
  await expect(
    dialog.getByRole("textbox", { name: "Post", exact: true }),
  ).toHaveValue("The complete unsent text.");
  expect(writes).toEqual([]);
});

test("lost and unsupported anonymous responses retain every field and identical retry receipt", async ({
  page,
}) => {
  let available = true;
  const attempts: unknown[] = [];
  let named = 0;
  await setup(page, () => available);
  await page.route("**/api/v1/posts", (route) => {
    if (route.request().method() === "POST") named++;
    return route.fulfill({ json: { posts: [], next: false } });
  });
  await page.route("**/api/v1/anonymous/posts", (route) => {
    attempts.push(route.request().postDataJSON());
    if (attempts.length === 1) return route.abort("failed");
    if (attempts.length === 2)
      return route.fulfill({
        status: 404,
        json: { error: "Anonymous publishing unavailable" },
      });
    return route.fulfill({ json: { id } });
  });
  const dialog = await composer(page);
  await dialog.getByRole("radio", { name: "@nobody", exact: true }).check();
  await dialog
    .getByRole("combobox", { name: "Post type" })
    .selectOption("Poll");
  await dialog.getByRole("textbox", { name: "Option 1" }).fill("First");
  await dialog.getByRole("textbox", { name: "Option 2" }).fill("Second");
  await dialog.getByLabel("Closes on (optional)").fill("2030-01-01T12:00");
  await dialog.getByRole("button", { name: "Add context" }).click();
  await dialog
    .getByRole("textbox", { name: "Context (optional)" })
    .fill("More context stays too.");
  await dialog.getByRole("button", { name: "Publish as @nobody" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(
    dialog.getByRole("radio", { name: "@quiet-reader", exact: true }),
  ).toBeDisabled();
  await expect(
    dialog.getByRole("textbox", { name: "Poll question" }),
  ).toHaveValue("A draft to keep");
  available = false;
  await dialog.getByRole("button", { name: "Retry publication" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Anonymous publishing is unavailable",
  );
  expect(attempts).toHaveLength(1);
  available = true;
  await dialog.getByRole("button", { name: "Retry publication" }).click();
  await expect(dialog.getByRole("alert")).toContainText("unavailable");
  await expect(
    dialog.getByRole("textbox", { name: "Context (optional)" }),
  ).toHaveValue("More context stays too.");
  await dialog.getByRole("button", { name: "Retry publication" }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${id}$`));
  expect(attempts).toHaveLength(3);
  expect(attempts[0]).toEqual(attempts[1]);
  expect(attempts[1]).toEqual(attempts[2]);
  expect(named).toBe(0);
});

test("neutral byline is unlinked and ownership uses server capability rather than name", async ({
  page,
}) => {
  await setup(page, () => false, [
    post,
    {
      ...post,
      id: "22222222-2222-4222-8222-222222222222",
      author: account.username,
      authorKind: "named",
      canManage: false,
      title: "Not manageable",
    },
  ]);
  const first = page
    .getByRole("article")
    .filter({ hasText: "An anonymous discussion" });
  await expect(first.getByText("@nobody", { exact: true })).toBeVisible();
  await expect(first.locator('a[href="/@nobody"]')).toHaveCount(0);
  await first.getByLabel("Discussion options").click();
  await expect(
    first.getByRole("button", { name: "Edit post", exact: true }),
  ).toBeVisible();
  const second = page
    .getByRole("article")
    .filter({ hasText: "Not manageable" });
  await second.getByLabel("Discussion options").click();
  await expect(
    second.getByRole("button", { name: "Edit post", exact: true }),
  ).toHaveCount(0);
});

test("malformed success cannot clear the draft or change its retry identity", async ({
  page,
}) => {
  await setup(page, () => true);
  const writes: Record<string, unknown>[] = [];
  await page.route("**/api/v1/anonymous/posts", (route) => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: writes.length === 1 ? { ok: true } : { id } });
  });
  const dialog = await composer(page);
  await dialog.getByRole("radio", { name: "@nobody", exact: true }).check();
  await dialog.getByRole("button", { name: "Publish as @nobody" }).click();
  await expect(dialog.getByRole("alert")).toContainText("didn’t confirm");
  await expect(
    dialog.getByRole("textbox", { name: "Post", exact: true }),
  ).toHaveValue("The complete unsent text.");
  await dialog.getByRole("button", { name: "Retry publication" }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${id}$`));
  expect(writes[0]).toEqual(writes[1]);
});

test("validation rejection allows correction without changing attribution or request ID", async ({
  page,
}) => {
  await setup(page, () => true);
  const writes: Record<string, unknown>[] = [];
  await page.route("**/api/v1/anonymous/posts", (route) => {
    writes.push(route.request().postDataJSON());
    return route.fulfill(
      writes.length === 1
        ? { status: 400, json: { error: "Invalid title" } }
        : { json: { id } },
    );
  });
  const dialog = await composer(page);
  await dialog.getByRole("radio", { name: "@nobody", exact: true }).check();
  await dialog.getByRole("button", { name: "Publish as @nobody" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Edit this draft");
  await expect(
    dialog.getByRole("radio", { name: "@quiet-reader", exact: true }),
  ).toBeDisabled();
  await dialog
    .getByRole("textbox", { name: "Title", exact: true })
    .fill("A corrected draft");
  await dialog.getByRole("button", { name: "Retry publication" }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${id}$`));
  expect(writes[0]?.requestId).toBe(writes[1]?.requestId);
  expect(writes[1]?.title).toBe("A corrected draft");
});

test("an anonymous response arriving after closing and signing out cannot navigate the new viewer", async ({
  page,
}) => {
  await setup(page, () => true);
  const pending = Promise.withResolvers<void>();
  let writes = 0;
  await page.route("**/api/v1/anonymous/posts", async (route) => {
    writes++;
    await pending.promise;
    return route.fulfill({ json: { id } });
  });
  await page.route("**/api/v1/me/sessions", (route) =>
    route.fulfill({ json: { sessions: [] } }),
  );
  await page.route("**/api/v1/auth/logout", (route) =>
    route.fulfill({ json: { ok: true } }),
  );
  const dialog = await composer(page);
  await dialog.getByRole("radio", { name: "@nobody", exact: true }).check();
  await dialog.getByRole("button", { name: "Publish as @nobody" }).click();
  await expect.poll(() => writes).toBe(1);
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await page.getByLabel("Profile and settings").click();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: /Who are you/ }),
  ).toBeVisible();
  pending.resolve();
  await page.waitForTimeout(150);
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.getByRole("heading", { name: /Who are you/ }),
  ).toBeVisible();
  expect(writes).toBe(1);
});

test("an uncertain receipt cannot expire during capability preflight and then send again", async ({
  page,
}) => {
  const start = new Date("2026-12-11T10:00:00Z");
  await page.clock.install({ time: start });
  await setup(page, () => true);
  let writes = 0;
  let hold = false;
  const statusStarted = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  await page.route("**/api/v1/status", async (route) => {
    if (hold) {
      statusStarted.resolve();
      await release.promise;
    }
    return route.fulfill({
      json: { previewData: false, anonymousPublishing: true },
    });
  });
  await page.route("**/api/v1/anonymous/posts", (route) => {
    writes++;
    return route.abort("failed");
  });
  const dialog = await composer(page);
  await dialog.getByRole("radio", { name: "@nobody", exact: true }).check();
  await dialog.getByRole("button", { name: "Publish as @nobody" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  hold = true;
  await dialog.getByRole("button", { name: "Retry publication" }).click();
  await statusStarted.promise;
  await page.clock.setFixedTime(
    new Date(start.getTime() + 24 * 60 * 60 * 1000 + 60_000),
  );
  release.resolve();
  await expect(dialog.getByRole("alert")).toContainText(
    "retry window has ended",
  );
  expect(writes).toBe(1);
  await expect(
    dialog.getByRole("textbox", { name: "Post", exact: true }),
  ).toHaveValue("The complete unsent text.");
  await dialog.getByRole("button", { name: "Retry publication" }).click();
  expect(writes).toBe(1);
});

test("a changed server viewer cannot publish an anonymous draft owned by the previous account", async ({
  page,
}) => {
  await setup(page, () => true);
  const dialog = await composer(page);
  await dialog.getByRole("radio", { name: "@nobody", exact: true }).check();
  let writes = 0;
  await page.route("**/api/v1/anonymous/posts", (route) => {
    writes++;
    return route.fulfill({ status: 201, json: { id } });
  });
  await page.route("**/api/v1/me", (route) =>
    route.fulfill({ json: { account: { ...account, id: "another-viewer" } } }),
  );
  await dialog
    .getByRole("button", { name: "Publish as @nobody", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText("Your sign-in changed");
  expect(writes).toBe(0);
  await expect(
    dialog.getByRole("textbox", { name: "Post", exact: true }),
  ).toHaveValue("The complete unsent text.");
  await expect(
    dialog.getByRole("radio", { name: "@nobody", exact: true }),
  ).toBeChecked();
});

test("a validation response cannot unlock a previously ambiguous anonymous receipt", async ({
  page,
}) => {
  await setup(page, () => true);
  const attempts: unknown[] = [];
  let named = 0;
  await page.route("**/api/v1/posts", (route) => {
    if (route.request().method() === "POST") named++;
    return route.fulfill({ json: { posts: [], next: false } });
  });
  await page.route("**/api/v1/anonymous/posts", (route) => {
    attempts.push(route.request().postDataJSON());
    if (attempts.length === 1) return route.abort("failed");
    if (attempts.length === 2)
      return route.fulfill({ status: 400, json: { error: "Invalid input" } });
    return route.fulfill({ status: 201, json: { id } });
  });
  const dialog = await composer(page);
  await dialog.getByRole("radio", { name: "@nobody", exact: true }).check();
  await dialog.getByRole("button", { name: "Publish as @nobody" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "Retry publication" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Invalid input");
  await expect(
    dialog.getByRole("textbox", { name: "Post", exact: true }),
  ).toHaveAttribute("readonly", "");
  await expect(
    dialog.getByRole("radio", { name: "@quiet-reader", exact: true }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Retry publication" }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${id}$`));
  expect(attempts).toHaveLength(3);
  expect(attempts[0]).toEqual(attempts[1]);
  expect(attempts[1]).toEqual(attempts[2]);
  expect(named).toBe(0);
});

for (const leave of [
  "stay",
  "enter",
  "space",
  "pointer",
  "focus",
  "scroll",
] as const) {
  test(`short mobile anonymous submission preserves owned visibility: ${leave}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await setup(page, () => true);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requested = false;
    const attempts: unknown[] = [];
    await page.route("**/api/v1/anonymous/posts", async (route) => {
      attempts.push(route.request().postDataJSON());
      requested = true;
      await held;
      await route.abort("failed");
    });
    const dialog = await composer(page);
    await dialog.getByRole("radio", { name: "@nobody", exact: true }).check();
    const action = dialog
      .locator('button[type="submit"], button.primary')
      .last();
    await action.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => requested).toBe(true);
    const visible = () =>
      action.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const d = el.closest("dialog")!.getBoundingClientRect();
        return (
          r.top >= d.top && r.bottom <= d.bottom && r.bottom <= innerHeight
        );
      });
    await expect.poll(visible).toBe(true);

    if (leave === "enter" || leave === "space") {
      await page.keyboard.press(leave === "enter" ? "Enter" : "Space");
      expect(attempts).toHaveLength(1);
    } else if (leave === "pointer") {
      const box = await action.boundingBox();
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
      expect(attempts).toHaveLength(1);
    }
    if (leave === "focus") {
      await dialog.getByRole("button", { name: "Close dialog" }).focus();
    } else if (leave === "scroll") {
      // WebKit may still be applying wheel momentum after a fixed delay.
      // Reach a real, observable destination before releasing the request.
      const scrollTop = () => dialog.evaluate((el) => el.scrollTop);
      await expect.poll(scrollTop).toBeGreaterThan(0);
      await page.mouse.move(150, 350);
      await page.mouse.wheel(
        0,
        -(await dialog.evaluate((el) => el.scrollHeight)),
      );
      await expect.poll(scrollTop).toBe(0);
      await expect.poll(visible).toBe(false);
    }
    release();
    await expect(dialog.getByRole("alert")).toBeVisible();
    if (["stay", "enter", "space", "pointer"].includes(leave)) {
      await expect(action).toBeFocused();
      await expect.poll(visible).toBe(true);
      await page.keyboard.press("Enter");
      await expect.poll(() => attempts.length).toBe(2);
      expect(attempts[1]).toEqual(attempts[0]);
      await expect.poll(visible).toBe(true);
    } else if (leave === "focus") {
      await expect(
        dialog.getByRole("button", { name: "Close dialog" }),
      ).toBeFocused();
    } else {
      await expect(action).toBeFocused();
      expect(await dialog.evaluate((el) => el.scrollTop)).toBe(0);
    }
  });
}

for (const moveFocus of [false, true]) {
  test(`capability retry retains pending focus and respects later ownership: ${moveFocus}`, async ({
    page,
  }) => {
    await setup(page, () => false);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let statusCalls = 0;
    await page.route("**/api/v1/status", async (route) => {
      statusCalls++;
      if (statusCalls === 1)
        return route.fulfill({ status: 503, json: { error: "Unavailable" } });
      await held;
      return route.fulfill({ json: { anonymousPublishing: true } });
    });
    const dialog = await composer(page);
    const retry = dialog.getByRole("button", { name: "Check again" });
    await expect(retry).toBeVisible();
    await retry.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => statusCalls).toBe(2);
    await expect(retry).toBeFocused();
    await expect(retry).toHaveAttribute("aria-disabled", "true");
    const close = dialog.getByRole("button", { name: "Close dialog" });
    if (moveFocus) await close.focus();
    release();
    await expect(retry).toHaveCount(0);
    await expect(
      moveFocus
        ? close
        : dialog.getByRole("textbox", { name: "Title", exact: true }),
    ).toBeFocused();
  });
}

test("poll controls fit the composer before and after adding options", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await setup(page, () => false);
  const dialog = await composer(page);
  await dialog
    .getByRole("combobox", { name: "Post type" })
    .selectOption("Poll");
  const poll = dialog.getByRole("group", { name: "Poll options" });
  const closing = poll.getByLabel("Closes on (optional)");
  await expect(closing).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  // A fixed-width dialog can scroll horizontally even when the page fits.
  async function expectContained() {
    const outside = await poll.evaluate((field) => {
      const bounds = field.getBoundingClientRect();
      return [...field.querySelectorAll("input, button")]
        .filter((control) => {
          const { left, right } = control.getBoundingClientRect();
          return left < bounds.left - 1 || right > bounds.right + 1;
        })
        .map(
          (control) => control.getAttribute("aria-label") ?? control.tagName,
        );
    });
    expect(outside).toEqual([]);
    expect(
      await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  }

  await expectContained();
  await closing.fill("2030-01-19T18:45");
  await poll.getByRole("button", { name: "Add option" }).click();
  const remove = poll.getByRole("button", { name: "Remove option 2" });
  await poll.getByRole("textbox", { name: "Option 3" }).fill("River");
  for (const width of [320, 360, 390, 1280, 280]) {
    await page.setViewportSize({ width, height: 640 });
    await expectContained();
    const target = await remove.boundingBox();
    expect(target?.width).toBeGreaterThanOrEqual(44);
    expect(target?.height).toBeGreaterThanOrEqual(44);
  }
  await remove.press("Enter");
  await expect(poll.getByRole("textbox", { name: "Option 2" })).toHaveValue(
    "River",
  );
  await expect(closing).toHaveValue("2030-01-19T18:45");
  await expectContained();
});

test("a wrapping title keeps writing separate from deliberate publication", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await setup(page, () => false);
  const dialog = await composer(page);
  const title = dialog.getByRole("textbox", { name: "Title", exact: true });
  const post = dialog.getByRole("textbox", { name: "Post", exact: true });
  const publish = dialog.getByRole("button", {
    name: "Publish post",
    exact: true,
  });
  const writes: Array<{ title: string; body: string; requestId: string }> = [];
  await page.route("**/api/v1/posts", (route) => {
    writes.push(route.request().postDataJSON());
    return route.abort("internetdisconnected");
  });
  await post.fill("");
  await title.press("Enter");
  await expect(post).toBeFocused();
  await post.pressSequentially("The first paragraph.");
  await post.press("Enter");
  await page.keyboard.insertText("The next line.");
  const body = "The first paragraph.\nThe next line.";
  await expect(post).toHaveValue(body);
  await title.fill("Which neighbourhood\nlibrary would you revisit?");
  await expect(title).toHaveValue(
    "Which neighbourhood library would you revisit?",
  );
  const full = "A quiet walk through the city ".repeat(4);
  await title.fill(full);
  await title.press("Control+End");
  await page.keyboard.insertText("x");
  await expect(title).toHaveValue(full);
  for (const width of [320, 390, 1280, 320]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(title).toBeInViewport();
    await expect(title).toBeFocused();
    await expect(title).toHaveValue(full);
    await expect
      .poll(() =>
        title.evaluate((el) =>
          Math.max(
            el.scrollWidth - el.clientWidth,
            el.scrollHeight - el.clientHeight,
          ),
        ),
      )
      .toBeLessThanOrEqual(1);
  }
  await title.press("Shift+Enter");
  await expect(title).toBeFocused();
  await expect(title).toHaveValue(full);
  await title.press("Tab");
  await expect(post).toBeFocused();
  await title.press("Enter");
  await expect(post).toBeFocused();
  await expect(post).toHaveValue(body);
  expect(writes).toEqual([]);
  await post.fill("");
  await publish.press("Enter");
  await expect(post).toBeFocused();
  expect(writes).toEqual([]);
  await post.fill(body);
  await publish.press("Space");
  await expect(dialog.getByRole("alert")).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ title: full, body, channels: ["books"] });
  await expect(title).toHaveAttribute("readonly", "");
  await publish.press("Enter");
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]).toEqual(writes[0]);
});

test("the active poll field uses one integrated stroke, including native date segments", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 690 });
  await setup(page, () => false);
  const dialog = await composer(page);
  await dialog.getByLabel("Post type").selectOption("Poll");
  const option = dialog.getByLabel("Option 2", { exact: true });
  await option.click();
  await expect(option).toBeFocused();
  await expect(option).toHaveCSS("outline-offset", "-2px");
  await page.keyboard.press("Tab");
  const add = dialog.getByRole("button", { name: "Add option" });
  await expect(add).toBeFocused();
  await expect(add).toHaveCSS("outline-style", "solid");
  await expect(option).toHaveCSS("outline-style", "none");
  await page.keyboard.press("Tab");
  const closing = dialog.getByLabel("Closes on (optional)");
  await expect(closing).toBeFocused();
  await expect(closing).toHaveCSS("outline-style", "solid");
  await expect(closing).toHaveCSS("outline-offset", "-2px");
  await expect(closing).toHaveCSS("outline-width", "2px");
});

test("poll and context additions keep keyboard focus in the editor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await setup(page, () => false);
  const dialog = await composer(page);
  await dialog.getByLabel("Post type").selectOption("Poll");
  const question = dialog.getByRole("textbox", { name: "Poll question" });
  await expect(question).toHaveValue("A draft to keep");
  await dialog.getByRole("button", { name: "Add option" }).press("Enter");
  await expect(dialog.getByRole("textbox", { name: "Option 3" })).toBeFocused();
  await page.keyboard.insertText("A bookshop");
  await dialog.getByRole("button", { name: "Add context" }).press("Space");
  const context = dialog.getByRole("textbox", { name: "Context (optional)" });
  await expect(context).toBeFocused();
  await page.keyboard.insertText("On the first Saturday of each month.");
  await expect(
    dialog.getByText("@quiet-reader", { exact: true }),
  ).toBeVisible();
  // Native date segments add a browser-specific number of stops. Walk back
  // from Context instead of programmatically jumping over the scrolled form.
  await expect(context).toBeFocused();
  const post = dialog.getByRole("textbox", { name: "Post", exact: true });
  const close = dialog.getByRole("button", { name: "Close dialog" });
  for (let step = 0; step < 36; step++) {
    await page.keyboard.press("Shift+Tab");
    if (await post.evaluate((el) => el === document.activeElement)) break;
    await expect(close).not.toBeFocused();
  }
  await expect(post).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(question).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  await expect(close).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("conversion Enter keys keep the focus and the draft in a valid title", async ({
  page,
}) => {
  await setup(page, () => false);
  const dialog = await composer(page);
  const title = dialog.getByRole("textbox", { name: "Title", exact: true });
  await title.focus();
  const attempts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") attempts.push(request.method());
  });

  // Exercise both IME paths with real DOM KeyboardEvents, not an OS keyboard.
  for (const composing of [true, false]) {
    const handled = await title.evaluate((input, composing) => {
      const event = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Enter",
        code: "Enter",
        isComposing: composing,
        keyCode: composing ? 13 : 229,
      });
      return !input.dispatchEvent(event);
    }, composing);
    expect(handled).toBe(false);
    await expect(title).toBeFocused();
  }
  await expect(title).toHaveValue("A draft to keep");
  expect(attempts).toEqual([]);
});

for (const anonymous of [false, true]) {
  test(
    "poll options and date do not implicitly publish " +
      (anonymous ? "as @nobody" : "under a username"),
    async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await setup(page, () => anonymous);
      const dialog = await composer(page);
      if (anonymous)
        await dialog
          .getByRole("radio", { name: "@nobody", exact: true })
          .check();
      await dialog.getByLabel("Post type").selectOption("Poll");
      const option = dialog.getByLabel("Option 2", { exact: true });
      await dialog
        .getByLabel("Option 1", { exact: true })
        .fill("Library courtyard");
      await option.fill("Market hall");
      const date = dialog.getByLabel("Closes on (optional)");
      const nextWeek =
        new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10) +
        "T18:45";
      await date.fill(nextWeek);

      const writes: string[] = [];
      await page.route(/\/api\/v1\/(anonymous\/)?posts$/, (route) => {
        writes.push(new URL(route.request().url()).pathname);
        return route.abort("internetdisconnected");
      });
      for (const control of [option, date]) {
        await control.focus();
        const conversionAllowed = await control.evaluate((input) =>
          input.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              keyCode: 229,
              isComposing: true,
              bubbles: true,
              cancelable: true,
            }),
          ),
        );
        expect(conversionAllowed).toBe(true);
        await expect(control).toBeFocused();
        for (const key of ["Enter", "Shift+Enter"]) {
          await control.press(key);
          await expect(control).toBeFocused();
          await expect(control).toBeEditable();
        }
      }
      await expect(date).toHaveValue(nextWeek);
      await expect(option).toHaveValue("Market hall");
      expect(writes).toEqual([]);

      const publish = dialog.getByRole("button", {
        name: anonymous ? "Publish as @nobody" : "Publish post",
        exact: true,
      });
      // Pointer activation may leave focus on the date field in WebKit.
      if (anonymous) await publish.click();
      else await publish.press("Enter");
      await expect(dialog.getByRole("alert")).toBeVisible();
      expect(writes).toEqual([
        anonymous ? "/api/v1/anonymous/posts" : "/api/v1/posts",
      ]);
    },
  );
}
