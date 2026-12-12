import { expect, test, type Page } from "@playwright/test";

// Timing/failure cases use a stateful synthetic API so the complete browser
// suite does not consume extra signup budget. Real social API behavior remains
// covered by the existing discussion journey and the independent API suite.
async function fixture(page: Page) {
  let subscribed = false;
  let added = false;
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path.endsWith("/me"))
      return route.fulfill({
        json: {
          account: {
            id: "pending-viewer",
            username: "pending-viewer",
            bio: "",
            feedEnabled: true,
          },
        },
      });
    if (path.endsWith("/status"))
      return route.fulfill({ json: { previewData: false } });
    if (path.endsWith("/channels/technology") && method === "PUT") {
      subscribed = route.request().postDataJSON().subscribed;
      return route.fulfill({ json: { ok: true } });
    }
    if (path.endsWith("/channels"))
      return route.fulfill({
        json: {
          channels: [
            {
              slug: "technology",
              name: "Technology",
              description: "Technology",
              posts: 0,
              subscribed,
              pinned: false,
              muted: false,
            },
          ],
        },
      });
    if (
      path.endsWith("/people/friend-pending-target/friend") &&
      method === "PUT"
    ) {
      added = route.request().postDataJSON().active;
      return route.fulfill({ json: { ok: true } });
    }
    if (path.endsWith("/people/friend-pending-target"))
      return route.fulfill({
        json: {
          person: {
            username: "friend-pending-target",
            bio: "",
            joined: 0,
            posts: 0,
            friends: 0,
            upvotes: 0,
            added,
            blocked: false,
            mutual: added,
            channels: [],
          },
        },
      });
    if (path.endsWith("/posts"))
      return route.fulfill({ json: { posts: [], next: false } });
    throw new Error(`Unexpected fixture request: ${method} ${path}`);
  });
}

test("channel subscriptions announce pending state and suppress repeated activation", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/c/technology");
  const subscribe = page.getByRole("button", {
    name: "Subscribe",
    exact: true,
  });
  await expect(subscribe).toBeVisible();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  await page.route("**/api/v1/channels/technology", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    writes++;
    await held;
    await route.fallback();
  });
  await subscribe.click();
  await expect(subscribe).toHaveAttribute("aria-busy", "true");
  await expect(subscribe).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("status")).toContainText("Updating subscription");
  await expect(subscribe).toBeFocused();
  await subscribe.press("Enter");
  await page.waitForTimeout(100);
  expect(writes).toBe(1);
  await page.getByRole("link", { name: "Home", exact: true }).first().click();
  await page.goBack();
  await expect(subscribe).toHaveAttribute("aria-busy", "true");
  await subscribe.focus();
  await subscribe.press("Enter");
  expect(writes).toBe(1);
  release();
  const subscribed = page.getByRole("button", {
    name: "Subscribed",
    exact: true,
  });
  await expect(subscribed).toHaveAttribute("aria-busy", "false");
  await expect(subscribed).toBeFocused();
  await expect(
    page.getByRole("status").filter({ hasText: /^Channel subscribed\.$/ }),
  ).toBeVisible();
  await page.unroute("**/api/v1/channels/technology");
  await page.route("**/api/v1/channels/technology", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "The connection was interrupted." }),
        })
      : route.fallback(),
  );
  await subscribed.click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "The connection was interrupted." }),
  ).toBeVisible();
  await expect(subscribed).toHaveAttribute("aria-disabled", "false");
  await expect(subscribed).toHaveAttribute("aria-pressed", "true");
  await page.unroute("**/api/v1/channels/technology");
  await subscribed.click();
  await expect(subscribe).toHaveAttribute("aria-pressed", "false");
  await page.reload();
  await expect(subscribe).toHaveAttribute("aria-pressed", "false");
});

test("friendship changes retain focus, suppress repeats and recover after failure", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/@friend-pending-target");
  const add = page.getByRole("button", { name: "Add friend", exact: true });
  await expect(add).toBeVisible();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  await page.route(
    "**/api/v1/people/friend-pending-target/friend",
    async (route) => {
      writes++;
      await held;
      await route.fallback();
    },
  );
  await add.click();
  await expect(add).toHaveAttribute("aria-busy", "true");
  await expect(page.getByRole("status")).toContainText("Updating friendship");
  await expect(add).toBeFocused();
  await add.press("Enter");
  await page.waitForTimeout(100);
  expect(writes).toBe(1);
  release();
  const remove = page.getByRole("button", {
    name: "Remove friend",
    exact: true,
  });
  await expect(remove).toHaveAttribute("aria-busy", "false");
  await expect(remove).toBeFocused();
  await expect(
    page.getByText("You added each other", { exact: true }),
  ).toBeVisible();
  await page.unroute("**/api/v1/people/friend-pending-target/friend");
  await page.route("**/api/v1/people/friend-pending-target/friend", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "The connection was interrupted." }),
    }),
  );
  await remove.click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "The connection was interrupted." }),
  ).toBeVisible();
  await expect(remove).toHaveAttribute("aria-disabled", "false");
  await page.unroute("**/api/v1/people/friend-pending-target/friend");
  let releaseProfile!: () => void;
  const heldProfile = new Promise<void>((resolve) => {
    releaseProfile = resolve;
  });
  await page.route("**/api/v1/people/friend-pending-target", async (route) => {
    await heldProfile;
    await route.fulfill({
      status: 503,
      json: { error: "Profile refresh interrupted." },
    });
  });
  await remove.click();
  await expect(add).toHaveAttribute("aria-busy", "false");
  await expect(
    page.getByText("You added each other", { exact: true }),
  ).toHaveCount(0);
  releaseProfile();
  await expect(
    page.getByText("Profile refresh interrupted.", { exact: true }),
  ).toBeVisible();
  await page.unroute("**/api/v1/people/friend-pending-target");
  await page.reload();
  await expect(add).toBeVisible();
});
