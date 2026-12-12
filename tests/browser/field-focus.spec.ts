import { expect, test, type Locator, type Page } from "@playwright/test";

test.use({ hasTouch: true });

async function setup(page: Page, path: string) {
  const response: Record<string, unknown> = {
    "/status": { previewData: false },
    "/me": {
      account:
        path === "/sign-in"
          ? null
          : { id: "iris", username: "iris", bio: "", feedEnabled: true },
    },
    "/channels": { channels: [] },
    "/posts": { posts: [], next: false },
    "/people": { people: [] },
  };
  await page.route("**/api/v1/**", (route) => {
    const url = new URL(route.request().url()).pathname.slice(7);
    if (route.request().method() !== "GET" || !(url in response))
      throw Error("Unexpected field fixture request " + url);
    return route.fulfill({ json: response[url] });
  });
  await page.goto(path);
}

async function cue(control: Locator) {
  return control.evaluate((el) => {
    const parent =
      el.closest(".auth-entry, .writing label, .reply-surface") ?? el;
    const style = getComputedStyle(el);
    const frame = getComputedStyle(parent);
    const rail = getComputedStyle(parent, "::before");
    return {
      field: style.outlineStyle === "none" ? 0 : parseFloat(style.outlineWidth),
      group:
        frame.outlineStyle === "none" || parent === el
          ? 0
          : parseFloat(frame.outlineWidth),
      rail:
        rail.content === "none" ? 0 : parseFloat(rail.borderInlineStartWidth),
    };
  });
}

const quiet = { field: 0, group: 0, rail: 0 };
test("tapping sign-in text is quiet; keyboard fields and reveal still get one cue", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await setup(page, "/sign-in");
  const name = page.getByLabel("Username", { exact: true }),
    pass = page.getByLabel("Password", { exact: true });
  await name.tap();
  await page.keyboard.type("iris");
  await expect(name).toBeFocused();
  expect(await cue(name)).toEqual(quiet);
  await page.keyboard.press("Tab");
  await expect(pass).toBeFocused();
  expect(await cue(pass)).toEqual({ ...quiet, group: 2 });
  await page.keyboard.press("Tab");
  const reveal = page.getByRole("button", { name: "Show password" });
  await expect(reveal).toBeFocused();
  expect(await cue(reveal)).toEqual({ ...quiet, field: 2 });
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(name).toBeFocused();
  expect(await cue(name)).toEqual({ ...quiet, group: 2 });
  await page.emulateMedia({ forcedColors: "active" });
  if (
    await page.evaluate(() => matchMedia("(forced-colors: active)").matches)
  ) {
    await name.tap();
    expect(await cue(name)).toEqual({ ...quiet, group: 2 });
  }
});

test("the keyboard shortcut reasserts focus even on an already clicked search field", async ({
  page,
}) => {
  await setup(page, "/discover");
  const search = page.getByRole("searchbox", { name: "Search Decognito" });
  await search.click();
  await page.keyboard.type("cedar");
  expect(await cue(search)).toEqual(quiet);
  await page.keyboard.press("Control+k");
  await expect(search).toBeFocused();
  expect(await cue(search)).toEqual({ ...quiet, field: 2 });
  await search.click();
  expect(await cue(search)).toEqual(quiet);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  expect(await cue(search)).toEqual({ ...quiet, field: 2 });
  await expect(search).toHaveValue("cedar");
});

test("a clicked title does not suppress the keyboard handoff to the post body", async ({
  page,
}) => {
  await setup(page, "/discussions");
  await page
    .getByRole("button", { name: "New post", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "New post" });
  const title = dialog.getByRole("textbox", { name: "Title", exact: true });
  const body = dialog.getByRole("textbox", { name: "Post", exact: true });
  await title.click();
  await page.keyboard.type("A winter walk");
  expect(await cue(title)).toEqual(quiet);
  await page.keyboard.press("Enter");
  await expect(body).toBeFocused();
  expect(await cue(body)).toEqual({ ...quiet, rail: 2 });
  await body.click();
  expect(await cue(body)).toEqual(quiet);
  await page.keyboard.press("Shift+Tab");
  await expect(title).toBeFocused();
  expect(await cue(title)).toEqual({ ...quiet, rail: 2 });
});
