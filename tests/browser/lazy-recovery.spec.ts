import { expect, test, type Page } from "@playwright/test";
import type { Account, AttributedPost } from "../../src/model";

async function fixture(page: Page) {
  let account: Account = {
    id: "lazy-owner",
    username: "lazy-reader",
    bio: "Saved bio",
    feedEnabled: true,
  };
  const post: AttributedPost = {
    id: "lazy-post",
    author: account.username,
    authorKind: "named",
    canManage: true,
    title: "A discussion to edit",
    body: "Published body",
    type: "Discussion",
    context: "",
    createdAt: Date.now(),
    editedAt: null,
    solved: false,
    closesAt: null,
    channels: ["technology"],
    score: 0,
    replies: 0,
    vote: 0,
    saved: false,
    muted: false,
    reactions: [],
    poll: [],
  };
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    if (path === "/me") {
      if (route.request().method() === "PUT")
        account = { ...account, ...route.request().postDataJSON() };
      return route.fulfill({ json: { account } });
    }
    if (path === "/status")
      return route.fulfill({ json: { previewData: false } });
    if (path === "/channels")
      return route.fulfill({
        json: {
          channels: [
            {
              slug: "technology",
              name: "Technology",
              description: "Test channel",
              posts: 1,
              subscribed: true,
              pinned: false,
              muted: false,
            },
          ],
        },
      });
    if (path === "/me/sessions")
      return route.fulfill({ json: { sessions: [] } });
    if (path === "/posts")
      return route.fulfill({ json: { posts: [post], next: false } });
    if (path === "/posts/lazy-post") {
      if (route.request().method() !== "GET")
        return route.fulfill({
          status: 503,
          json: { error: "Temporary test interruption" },
        });
      return route.fulfill({ json: { post } });
    }
    if (path.endsWith("/replies"))
      return route.fulfill({ json: { replies: [], next: false } });
    return route.fulfill({
      status: 404,
      json: { error: "Unexpected fixture request" },
    });
  });
}

async function openEditor(page: Page) {
  await page.getByLabel("Discussion options", { exact: true }).click();
  await page.getByRole("button", { name: "Edit post", exact: true }).click();
  return page.getByRole("dialog", { name: "Edit post" });
}

function documentRequests(page: Page) {
  let count = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      count++;
  });
  return () => count;
}

test("settings show delayed loading and recover without navigation or lost values", async ({
  page,
}) => {
  await fixture(page);
  const initial = Promise.withResolvers<void>();
  let requests = 0;
  await page.route("**/assets/Settings-*.js", async (route) => {
    requests++;
    if (requests === 1) {
      await initial.promise;
      return route.abort("internetdisconnected");
    }
    return route.continue();
  });
  const documents = documentRequests(page);
  await page.goto("/settings?from=quality#appearance", {
    waitUntil: "domcontentloaded",
  });
  const url = page.url();
  await expect(page.getByRole("status")).toHaveText("Loading settings…");
  initial.resolve();
  await expect(page.getByRole("alert")).toHaveText(
    "Couldn’t open settings. Try again.",
  );
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await retry.focus();
  await page.keyboard.press("Enter");
  const theme = page.getByRole("combobox", { name: "Theme", exact: true });
  await expect(theme).toBeVisible();
  await expect(theme).toBeFocused();
  expect(requests).toBe(2);
  expect(documents()).toBe(1);
  await expect(page).toHaveURL(url);
  await page.getByLabel("Bio", { exact: true }).fill("Unsent bio stays here");
  await theme.selectOption("light");
  await expect(page.getByLabel("Bio", { exact: true })).toHaveValue(
    "Unsent bio stays here",
  );
  await page
    .getByRole("checkbox", { name: "Show the public feed and discovery" })
    .uncheck();
  await expect(
    page.getByRole("status").filter({ hasText: "Settings saved." }),
  ).toBeVisible();
  await expect(page.getByLabel("Bio", { exact: true })).toHaveValue(
    "Unsent bio stays here",
  );
  expect(requests).toBe(2);
});

test("post editor retry failures retain the route and underlying reply before recovery", async ({
  page,
}) => {
  await fixture(page);
  let requests = 0;
  await page.route("**/assets/Composer-*.js", (route) => {
    requests++;
    return requests <= 2
      ? route.abort("internetdisconnected")
      : route.continue();
  });
  const documents = documentRequests(page);
  await page.goto("/p/lazy-post?from=quality#replies");
  const url = page.url();
  const reply = page.getByRole("textbox", { name: "Your reply" });
  await reply.fill("An unsent reply underneath the dialog");
  const dialog = await openEditor(page);
  await expect(dialog.getByRole("alert")).toHaveText(
    "Couldn’t open post editor. Try again.",
  );
  const retry = dialog.getByRole("button", { name: "Try again", exact: true });
  await retry.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Still couldn’t open post editor.",
  );
  await expect(retry).toBeFocused();
  await expect(
    dialog.getByText(/Reloading discards unsaved changes/),
  ).toBeVisible();
  page.once("dialog", async (confirmation) => {
    expect(confirmation.message()).toContain("unsaved changes");
    await confirmation.dismiss();
  });
  await dialog
    .getByRole("button", { name: "Reload page", exact: true })
    .click();
  expect(documents()).toBe(1);
  await expect(page).toHaveURL(url);
  await expect(reply).toHaveValue("An unsent reply underneath the dialog");
  await retry.click();
  const title = dialog.getByRole("textbox", { name: "Title", exact: true });
  await expect(title).toHaveValue("A discussion to edit");
  await expect(title).toBeFocused();
  await expect(
    dialog.getByRole("textbox", { name: "Post", exact: true }),
  ).toHaveValue("Published body");
  await title.fill("Unsent title edit");
  await dialog
    .getByRole("textbox", { name: "Post", exact: true })
    .fill("Unsent body edit");
  await dialog
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Temporary test interruption",
  );
  await expect(title).toHaveValue("Unsent title edit");
  await expect(
    dialog.getByRole("textbox", { name: "Post", exact: true }),
  ).toHaveValue("Unsent body edit");
  expect(requests).toBe(3);
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await expect(reply).toHaveValue("An unsent reply underneath the dialog");
  await expect(page).toHaveURL(url);
});

test("cached module evaluation failure offers a truthful explicit reload path", async ({
  page,
}) => {
  await fixture(page);
  let requests = 0;
  await page.route("**/assets/Settings-*.js", (route) => {
    requests++;
    return route.fulfill({
      contentType: "text/javascript",
      body: 'throw new Error("Synthetic cached module evaluation failure"); export default null;',
    });
  });
  const documents = documentRequests(page);
  await page.goto("/settings?from=cache#appearance");
  const url = page.url();
  await expect(page.getByRole("alert")).toContainText(
    "Couldn’t open settings.",
  );
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "The browser may need a page reload.",
  );
  expect(requests).toBe(1);
  expect(documents()).toBe(1);
  await page.unroute("**/assets/Settings-*.js");
  page.once("dialog", (confirmation) => confirmation.accept());
  await page.getByRole("button", { name: "Reload page", exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "Theme", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(url);
  expect(documents()).toBe(2);
});

test("dismissing a retrying editor does not reopen it or move focus later", async ({
  page,
}) => {
  await fixture(page);
  const retryRequested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  let requests = 0;
  await page.route("**/assets/Composer-*.js", async (route) => {
    requests++;
    if (requests === 1) return route.abort("internetdisconnected");
    retryRequested.resolve();
    await release.promise;
    try {
      await route.continue();
    } finally {
      finished.resolve();
    }
  });
  try {
    await page.goto("/p/lazy-post#replies");
    const reply = page.getByRole("textbox", { name: "Your reply" });
    await reply.fill("Keep this local reply");
    const dialog = await openEditor(page);
    await expect(dialog.getByRole("alert")).toBeVisible();
    const retry = dialog.getByRole("button", {
      name: "Try again",
      exact: true,
    });
    await retry.click();
    await retryRequested.promise;
    await expect(dialog.getByRole("status")).toHaveText(
      "Trying post editor again…",
    );
    await expect(retry).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Enter");
    expect(requests).toBe(2);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByLabel("Discussion options", { exact: true }),
    ).toBeFocused();
    await reply.focus();
    release.resolve();
    await finished.promise;
    await expect(reply).toBeFocused();
    await expect(reply).toHaveValue("Keep this local reply");
    await expect(dialog).toHaveCount(0);
  } finally {
    release.resolve();
  }
});

test("a completed settings retry respects focus moved elsewhere", async ({
  page,
}) => {
  await fixture(page);
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let requests = 0;
  await page.route("**/assets/Settings-*.js", async (route) => {
    requests++;
    if (requests === 1) return route.abort("internetdisconnected");
    requested.resolve();
    await release.promise;
    return route.continue();
  });
  try {
    await page.goto("/settings?from=focus");
    await expect(page.getByRole("alert")).toBeVisible();
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await requested.promise;
    const home = page.getByRole("link", {
      name: "Decognito home",
      exact: true,
    });
    await home.focus();
    release.resolve();
    await expect(
      page.getByRole("combobox", { name: "Theme", exact: true }),
    ).toBeVisible();
    await expect(home).toBeFocused();
    await expect(page).toHaveURL(/\/settings\?from=focus$/);
  } finally {
    release.resolve();
  }
});

test("cached editor failure can be left without discarding an underlying reply", async ({
  page,
}) => {
  await fixture(page);
  let requests = 0;
  await page.route("**/assets/Composer-*.js", (route) => {
    requests++;
    return route.fulfill({
      contentType: "text/javascript",
      body: 'throw new Error("Synthetic cached editor failure"); export default null;',
    });
  });
  const documents = documentRequests(page);
  await page.goto("/p/lazy-post?from=cache#replies");
  const url = page.url();
  const reply = page.getByRole("textbox", { name: "Your reply" });
  await reply.fill("Leave this unsent text untouched");
  const dialog = await openEditor(page);
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "The browser may need a page reload.",
  );
  expect(requests).toBe(1);
  page.once("dialog", (confirmation) => confirmation.dismiss());
  await dialog
    .getByRole("button", { name: "Reload page", exact: true })
    .click();
  await expect(reply).toHaveValue("Leave this unsent text untouched");
  await dialog
    .getByRole("button", { name: "Close dialog", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByLabel("Discussion options", { exact: true }),
  ).toBeFocused();
  await expect(reply).toHaveValue("Leave this unsent text untouched");
  expect(documents()).toBe(1);
  await expect(page).toHaveURL(url);
});
