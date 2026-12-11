import { expect, test, type Page } from "@playwright/test";

const account = {
  id: "profile-settings-fixture",
  username: "score-reader",
  bio: "A saved bio",
  feedEnabled: true,
};

async function stubSettings(page: Page) {
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/me") return route.fulfill({ json: { account } });
    if (path === "/api/v1/status")
      return route.fulfill({ json: { previewData: false } });
    if (path === "/api/v1/channels")
      return route.fulfill({ json: { channels: [] } });
    if (path === "/api/v1/me/sessions")
      return route.fulfill({ json: { sessions: [] } });
    return route.fulfill({
      status: 404,
      json: { error: "Unexpected fixture request" },
    });
  });
}

test("a signed-in viewer changes the profile score setting without losing their bio or focus", async ({
  page,
}) => {
  await stubSettings(page);
  const save = Promise.withResolvers<void>();
  let writes = 0;
  await page.route("**/api/v1/me/profile-privacy", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { hideScore: false } });
    writes++;
    expect(route.request().postDataJSON()).toEqual({ hideScore: true });
    await save.promise;
    return route.fulfill({ json: { hideScore: true } });
  });
  await page.goto("/settings");
  const region = page.getByRole("region", { name: "Profile score" });
  const checkbox = region.getByRole("checkbox", {
    name: "Hide my profile score",
  });
  const bio = page.getByRole("textbox", { name: "Bio" });
  await bio.fill("My unsaved bio");
  await checkbox.focus();
  await page.keyboard.press("Space");
  await expect(checkbox).toBeFocused();
  await expect(checkbox).not.toBeChecked();
  await expect(region.getByRole("status")).toHaveText(
    "Saving your profile score setting…",
  );
  await page.keyboard.press("Space");
  expect(writes).toBe(1);
  save.resolve();
  await expect(checkbox).toBeChecked();
  await expect(checkbox).toBeFocused();
  await expect(region.getByRole("status")).toHaveText(
    "Your profile score is hidden.",
  );
  await expect(bio).toHaveValue("My unsaved bio");
});

test("an ambiguous write needs a fresh read, not a misleading rollback or second mutation", async ({
  page,
}) => {
  await stubSettings(page);
  let writes = 0;
  let reads = 0;
  const read = Promise.withResolvers<void>();
  await page.route("**/api/v1/me/profile-privacy", async (route) => {
    if (route.request().method() === "PUT") {
      writes++;
      return route.abort("connectionreset");
    }
    if (++reads === 1) return route.fulfill({ json: { hideScore: false } });
    await read.promise;
    return route.fulfill({ json: { hideScore: true } });
  });
  await page.goto("/settings");
  const region = page.getByRole("region", { name: "Profile score" });
  const checkbox = region.getByRole("checkbox", {
    name: "Hide my profile score",
  });
  const recover = region.getByRole("button", {
    name: "Check profile score setting",
  });
  await checkbox.focus();
  await page.keyboard.press("Space");
  await expect(region.getByRole("alert")).toContainText(
    "Couldn’t confirm whether",
  );
  await expect(checkbox).toHaveCount(0);
  await expect(recover).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(region.getByRole("status")).toHaveText(
    "Checking your profile score setting…",
  );
  await page.keyboard.press("Enter");
  expect(reads).toBe(2);
  expect(writes).toBe(1);
  read.resolve();
  await expect(checkbox).toBeChecked();
  await expect(checkbox).toBeFocused();
});

test("an unrecognized response does not present an assumed privacy setting", async ({
  page,
}) => {
  await stubSettings(page);
  const pending = Promise.withResolvers<void>();
  await page.route("**/api/v1/me/profile-privacy", async (route) => {
    await pending.promise;
    return route.fulfill({ json: { hideScore: "false" } });
  });
  await page.goto("/settings");
  const region = page.getByRole("region", { name: "Profile score" });
  await expect(
    region.getByText("Loading your profile score setting…"),
  ).toBeVisible();
  await expect(region.getByRole("checkbox")).toHaveCount(0);
  pending.resolve();
  await expect(region.getByRole("alert")).toHaveText(
    "Couldn’t load your profile score setting.",
  );
  await expect(region.getByRole("checkbox")).toHaveCount(0);
});

test("signed-out settings never request private profile score state", async ({
  page,
}) => {
  await stubSettings(page);
  await page.route("**/api/v1/me", (route) =>
    route.fulfill({ json: { account: null } }),
  );
  let count = 0;
  await page.route("**/api/v1/me/profile-privacy", (route) => {
    count++;
    return route.fulfill({ status: 401, json: { error: "Sign in" } });
  });
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Profile score" })).toHaveCount(
    0,
  );
  expect(count).toBe(0);
});
