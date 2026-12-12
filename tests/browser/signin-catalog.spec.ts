import { expect, test, type Page } from "@playwright/test";
const account = {
  id: "catalog-viewer",
  username: "catalog-viewer",
  bio: "",
  feedEnabled: true,
};
const channel = {
  slug: "art",
  name: "Art",
  description: "Creative work",
  posts: 0,
  subscribed: false,
  pinned: false,
  muted: false,
};
const name = (page: Page) => page.getByLabel("Username", { exact: true });
const signin = (page: Page) =>
  page.getByRole("button", { name: "Sign in", exact: true });
test("sign-in reads no guest catalog during rejection or unconfirmed cookies; confirmed Home reads the viewer's catalog once", async ({
  page,
}) => {
  let logins = 0,
    confirmed = false;
  const catalog: string[] = [];
  await page.route("**/api/v1/**", (route) => {
    const endpoint = new URL(route.request().url()).pathname.slice(7);
    if (endpoint === "/status")
      return route.fulfill({ json: { previewData: false } });
    if (endpoint === "/me")
      return route.fulfill({ json: { account: confirmed ? account : null } });
    if (endpoint === "/auth/login") {
      if (++logins === 1)
        return route.fulfill({
          status: 401,
          json: { error: "These details don’t match." },
        });
      confirmed = logins === 3;
      return route.fulfill({ json: { ok: true } });
    }
    if (endpoint === "/channels") {
      catalog.push(confirmed ? "viewer" : "guest");
      return route.fulfill({
        json: { channels: [{ ...channel, subscribed: confirmed }] },
      });
    }
    if (endpoint === "/posts")
      return route.fulfill({ json: { posts: [], next: false } });
    throw Error("Unexpected request " + endpoint);
  });
  await page.goto("/sign-in");
  await expect(signin(page)).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(catalog).toEqual([]);
  await name(page).fill(account.username);
  await page
    .getByLabel("Password", { exact: true })
    .fill("A synthetic local passphrase");
  await signin(page).click();
  await expect(page.getByRole("alert")).toHaveText(
    "These details don’t match.",
  );
  await signin(page).click();
  await expect(page.getByRole("alert")).toContainText(
    "couldn’t keep the sign-in cookie",
  );
  await expect(name(page)).toHaveValue(account.username);
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(catalog).toEqual([]);
  await signin(page).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel("Profile and settings")).toBeVisible();
  await expect.poll(() => catalog).toEqual(["viewer"]);
});

test("moving from sign-in to join loads the catalog before registration; first-run choices don't wait on the viewer refresh", async ({
  page,
}) => {
  let created = false;
  const list: string[] = [];
  const refresh = Promise.withResolvers<void>(),
    refreshing = Promise.withResolvers<void>();
  await page.route("**/api/v1/**", async (route) => {
    const endpoint = new URL(route.request().url()).pathname.slice(7);
    if (endpoint === "/me") return route.fulfill({ json: { account: null } });
    if (endpoint === "/status")
      return route.fulfill({ json: { previewData: false } });
    if (endpoint === "/auth/register") {
      created = true;
      return route.fulfill({ status: 201, json: { account } });
    }
    if (endpoint === "/channels") {
      list.push(created ? "viewer" : "guest");
      if (created) {
        refreshing.resolve();
        await refresh.promise;
      }
      return route.fulfill({ json: { channels: [channel] } });
    }
    throw Error("Unexpected request " + endpoint);
  });
  try {
    await page.goto("/sign-in");
    await page.waitForLoadState("networkidle");
    expect(list).toEqual([]);
    await page.locator('a[href="/join"]').click();
    await expect(
      page.getByRole("heading", { name: "A little privacy goes a long way." }),
    ).toBeVisible();
    await expect.poll(() => list).toEqual(["guest"]);
    await page.getByRole("checkbox", { name: /18 or older/ }).check();
    await page.getByRole("button", { name: "Continue" }).click();
    await name(page).fill(account.username);
    await page.getByRole("button", { name: "Continue" }).click();
    const pw = "A synthetic local password for first run";
    await page.getByLabel("Create a password").fill(pw);
    await page.getByRole("checkbox", { name: /saved my password/ }).check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByLabel("Confirm your password").fill(pw);
    await page.getByRole("checkbox", { name: /username is permanent/ }).check();
    await page
      .getByRole("button", { name: "Create identity", exact: true })
      .click();
    await refreshing.promise;
    await expect(
      page.getByRole("heading", { name: "Your profile" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
    const art = page
      .getByRole("group", { name: "Interests" })
      .getByRole("button", { name: "Art", exact: true });
    await art.click();
    await expect(art).toHaveAttribute("aria-pressed", "true");
    expect(list).toEqual(["guest", "viewer"]);
  } finally {
    refresh.resolve();
  }
});

test("a late signup catalog cannot replace the signed-in viewer's refreshed channel list", async ({
  page,
}) => {
  const guestStarted = Promise.withResolvers<void>(),
    guestRelease = Promise.withResolvers<void>(),
    guestSettled = Promise.withResolvers<void>();
  const viewerStarted = Promise.withResolvers<void>(),
    viewerRelease = Promise.withResolvers<void>();
  let signedIn = false;
  await page.route("**/api/v1/**", async (route) => {
    const endpoint = new URL(route.request().url()).pathname.slice(7);
    if (endpoint === "/status")
      return route.fulfill({ json: { previewData: false } });
    if (endpoint === "/me")
      return route.fulfill({ json: { account: signedIn ? account : null } });
    if (endpoint === "/auth/login") {
      signedIn = true;
      return route.fulfill({ json: { ok: true } });
    }
    if (endpoint === "/posts")
      return route.fulfill({ json: { posts: [], next: false } });
    if (endpoint === "/people") return route.fulfill({ json: { people: [] } });
    if (endpoint === "/channels") {
      if (signedIn) {
        viewerStarted.resolve();
        await viewerRelease.promise;
        return route.fulfill({
          json: { channels: [{ ...channel, pinned: true }] },
        });
      }
      guestStarted.resolve();
      await guestRelease.promise;
      try {
        await route.fulfill({
          json: { channels: [{ ...channel, name: "Earlier catalog" }] },
        });
      } finally {
        guestSettled.resolve();
      }
      return;
    }
    throw Error("Unexpected catalog fixture request " + endpoint);
  });
  try {
    await page.goto("/join");
    await guestStarted.promise;
    await page.getByRole("link", { name: "Sign in", exact: true }).click();
    await name(page).fill(account.username);
    await page
      .getByLabel("Password", { exact: true })
      .fill("A synthetic local passphrase");
    await signin(page).click();
    await viewerStarted.promise;
    await page
      .getByRole("link", { name: "Search", exact: true })
      .first()
      .click();
    await expect(page.getByRole("searchbox")).toBeVisible();
    expect(await page.locator("a.channel-result").count()).toBe(0);
    viewerRelease.resolve();
    const art = page.locator("a.channel-result").filter({ hasText: "Art" });
    await expect(art).toBeVisible();
    guestRelease.resolve();
    await guestSettled.promise;
    await art.click();
    await expect(
      page.getByRole("button", { name: "Unpin", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      page.getByRole("button", { name: "Subscribe", exact: true }),
    ).toHaveAttribute("aria-pressed", "false");
  } finally {
    guestRelease.resolve();
    viewerRelease.resolve();
  }
});
