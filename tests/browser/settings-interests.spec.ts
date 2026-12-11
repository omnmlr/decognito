import { expect, test, type Page, type Route } from "@playwright/test";

// Exercise the built Settings entry; transport boundaries are controlled so
// dropped and delayed responses are repeatable without extra signup requests.
const own = "**/api/v1/me/interests";
const labels: Record<string, string> = {
  art: "Art",
  life: "Life",
  music: "Music",
  "world-affairs": "World affairs",
};
async function fixture(page: Page, feedEnabled = true) {
  const state = { saved: ["art"], writes: [] as string[], reads: 0 };
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname.slice(7);
    const method = route.request().method();
    if (method !== "GET") state.writes.push(method + " " + path);
    if (path === "/me/interests" && method === "GET") {
      state.reads++;
      return route.fulfill({ json: { interests: state.saved } });
    }
    if (path === "/channels")
      return route.fulfill({
        json: {
          channels: Object.entries(labels).map(([slug, name]) => ({
            slug,
            name,
            description: slug + " discussions",
            posts: 0,
            subscribed: state.saved.includes(slug),
            pinned: slug === "art",
            muted: slug === "life",
          })),
        },
      });
    if (path === "/me")
      return route.fulfill({
        json: {
          account: {
            id: "fern",
            username: "fern",
            bio: "Public bio",
            feedEnabled,
          },
        },
      });
    if (path === "/me/profile-privacy" && method === "GET")
      return route.fulfill({ json: { hideScore: false } });
    if (path === "/me/sessions")
      return route.fulfill({ json: { sessions: [] } });
    if (path === "/status")
      return route.fulfill({ json: { previewData: false } });
    if (path === "/posts")
      return route.fulfill({ json: { posts: [], next: false } });
    if (path === "/people") return route.fulfill({ json: { people: [] } });
    throw Error("Unexpected fixture request: " + method + " " + path);
  });
  return state;
}
const summary = (page: Page) =>
  page.locator("summary").filter({ hasText: "Private interests" });
const form = (page: Page) =>
  page.locator("details").filter({ has: summary(page) });
const checkbox = (page: Page, name: string) =>
  form(page).getByRole("checkbox", { name, exact: true });
const save = (page: Page) =>
  form(page).getByRole("button", { name: "Save interests" });
async function open(page: Page) {
  await page.goto("/settings");
  await summary(page).click();
}

test("save the complete set once from the account menu; changes stay local until save", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 680 });
  const state = await fixture(page);
  const release = Promise.withResolvers<void>();
  let writes = 0;
  await page.route(own, async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    ++writes;
    expect(route.request().postDataJSON()).toEqual({
      interests: ["life", "world-affairs"],
    });
    await release.promise;
    state.saved = ["life", "world-affairs"];
    return route.fulfill({ json: { interests: state.saved } });
  });
  await page.goto("/");
  await page.getByLabel("Profile and settings").click();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Settings", exact: true }),
  ).toBeFocused();
  expect(state.reads).toBe(0);
  await summary(page).click();
  await expect(checkbox(page, "Art")).toBeChecked();
  await expect(save(page)).toBeDisabled();
  await checkbox(page, "Art").uncheck();
  await checkbox(page, "World affairs").check();
  await checkbox(page, "Life").check();
  expect(writes).toBe(0);
  expect(
    await checkbox(page, "World affairs")
      .locator("..")
      .evaluate((n) => n.getBoundingClientRect().height),
  ).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
  const bio = page.getByRole("textbox", { name: "Bio", exact: true });
  await bio.fill("Unsaved separate bio");
  await summary(page).click();
  await summary(page).click();
  await expect(checkbox(page, "Life")).toBeChecked();
  await save(page).focus();
  await page.keyboard.press("Enter");
  await expect(form(page).getByRole("status")).toHaveText("Saving interests…");
  await expect(save(page)).toBeFocused();
  await expect(checkbox(page, "Music")).toBeDisabled();
  await page.keyboard.press("Enter");
  await bio.focus();
  release.resolve();
  await expect(form(page).getByRole("status")).toHaveText("Interests saved.");
  await expect(bio).toBeFocused();
  await expect(bio).toHaveValue("Unsaved separate bio");
  expect([writes, state.reads]).toEqual([1, 1]);
  expect(state.writes).toEqual([]);
  await page.getByLabel("Profile and settings").click();
  await page
    .getByRole("navigation", { name: "Account" })
    .getByRole("link", { name: "Channels" })
    .click();
  await page.locator('a[href="/c/life"]').click();
  await expect(
    page.getByRole("button", { name: "Subscribed", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("lost acknowledgement checks the canonical set without resending; clear all is explicit", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page, false);
  let writes = 0;
  await page.route(own, (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    ++writes;
    expect(route.request().postDataJSON()).toEqual({ interests: [] });
    state.saved = [];
    return route.abort("internetdisconnected");
  });
  await open(page);
  await checkbox(page, "Art").uncheck();
  await save(page).click();
  await expect(form(page).getByRole("status")).toHaveText("Interests saved.");
  await expect(save(page)).toBeDisabled();
  expect([writes, state.reads]).toEqual([1, 2]);
  expect(state.writes).toEqual([]);
  await page.reload();
  await summary(page).click();
  await expect(checkbox(page, "Art")).not.toBeChecked();
  await expect(save(page)).toBeDisabled();
});

test("lost write and failed readback require a read-only recheck before explicit retry", async ({
  page,
}) => {
  const state = await fixture(page);
  let reads = 0,
    writes = 0;
  await page.route(own, (route) => {
    if (route.request().method() === "GET") {
      if (++reads === 2) return route.abort("internetdisconnected");
      return route.fallback();
    }
    ++writes;
    expect(route.request().postDataJSON()).toEqual({
      interests: ["art", "music"],
    });
    if (writes === 1)
      return route.fulfill({ status: 200, json: { interests: null } });
    state.saved = ["art", "music"];
    return route.fulfill({ json: { interests: state.saved } });
  });
  await open(page);
  await checkbox(page, "Music").check();
  await save(page).click();
  await expect(form(page).getByRole("alert")).toContainText("Couldn’t confirm");
  await expect(checkbox(page, "Music")).toBeChecked();
  await expect(checkbox(page, "Music")).toBeDisabled();
  const check = form(page).getByRole("button", {
    name: "Check saved interests",
  });
  await check.focus();
  await page.keyboard.press("Enter");
  await expect(form(page).getByRole("alert")).toContainText("differ");
  await expect(save(page)).toBeFocused();
  expect([reads, writes]).toEqual([3, 1]);
  await expect(checkbox(page, "Music")).toBeChecked();
  await save(page).click();
  await expect(form(page).getByRole("status")).toHaveText("Interests saved.");
  expect([reads, writes]).toEqual([3, 2]);
});

test("incomplete initial data cannot clear an existing selection, and a rejected write retains the draft", async ({
  page,
}) => {
  await fixture(page);
  let reads = 0,
    writes = 0;
  await page.route(own, (route: Route) => {
    if (route.request().method() === "GET") {
      if (++reads === 1)
        return route.fulfill({ json: { interests: ["retired-channel"] } });
      return route.fallback();
    }
    ++writes;
    return route.fulfill({ status: 422, json: { error: "Unknown channel." } });
  });
  await open(page);
  await expect(form(page).getByRole("alert")).toContainText("Couldn’t load");
  await expect(form(page).getByRole("checkbox")).toHaveCount(0);
  await form(page).getByRole("button", { name: "Load interests" }).click();
  await expect(checkbox(page, "Art")).toBeChecked();
  await checkbox(page, "Life").check();
  await save(page).click();
  await expect(form(page).getByRole("alert")).toHaveText("Unknown channel.");
  await expect(checkbox(page, "Life")).toBeChecked();
  await expect(save(page)).toBeEnabled();
  expect([reads, writes]).toEqual([2, 1]);
});

test("leaving Settings during a submitted save refreshes the destination without reopening the editor", async ({
  page,
}) => {
  const state = await fixture(page);
  const release = Promise.withResolvers<void>();
  await page.route(own, async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    await release.promise;
    state.saved = ["art", "music"];
    return route.fulfill({ json: { interests: state.saved } });
  });
  await open(page);
  await checkbox(page, "Music").check();
  await save(page).click();
  await expect(form(page).getByRole("status")).toHaveText("Saving interests…");
  await page.getByLabel("Profile and settings").click();
  await page
    .getByRole("navigation", { name: "Account" })
    .getByRole("link", { name: "Channels" })
    .click();
  await page.locator('a[href="/c/music"]').click();
  await expect(
    page.getByRole("button", { name: "Subscribe", exact: true }),
  ).toBeVisible();
  release.resolve();
  await expect(
    page.getByRole("button", { name: "Subscribed", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/\/c\/music$/);
});
