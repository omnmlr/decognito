import { expect, test, type Page } from "@playwright/test";

const homeLink = (page: Page) =>
  page.getByRole("link", { name: "Decognito home", exact: true });

function cogStyle(page: Page) {
  return homeLink(page).evaluate((link) => {
    const mark = getComputedStyle(link, "::before");
    return {
      art: mark.backgroundImage,
      display: mark.display,
      size: [mark.inlineSize, mark.blockSize],
      gap: getComputedStyle(link).columnGap,
    };
  });
}

async function forceColors(page: Page) {
  await page.emulateMedia({ forcedColors: "active" });
  return page.evaluate(() => matchMedia("(forced-colors: active)").matches);
}

test("the original compact Cog follows the app theme and adds no action", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/");
  await expect
    .poll(async () => (await cogStyle(page)).art)
    .toContain("cog-dark.svg");
  const lockup = await cogStyle(page);
  expect(lockup.size).toEqual(["20px", "20px"]);
  expect(lockup.gap).toBe("7px");
  await expect(homeLink(page)).toHaveCount(1);
  await expect(homeLink(page)).toHaveAccessibleName("Decognito home");
  await expect(page.locator("main").getByRole("img")).toHaveCount(0);
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
    "href",
    "/brand/wordmark-icon.svg",
  );

  async function chooseTheme(theme: "dark" | "light" | "system") {
    await page.goto("/settings");
    await page.getByRole("combobox", { name: /^Theme/ }).selectOption(theme);
    await homeLink(page).click();
  }

  await page.emulateMedia({ colorScheme: "dark" });
  await chooseTheme("light");
  await expect
    .poll(async () => (await cogStyle(page)).art)
    .toContain("cog-light.svg");

  await chooseTheme("system");
  await expect
    .poll(async () => (await cogStyle(page)).art)
    .toContain("cog-dark.svg");
  await page.emulateMedia({ colorScheme: "light" });
  await expect
    .poll(async () => (await cogStyle(page)).art)
    .toContain("cog-light.svg");

  await homeLink(page).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Go decognito" })).toBeFocused();

  if (await forceColors(page)) {
    // The theme overrides must not re-enable a decorative asset in forced colors.
    await expect.poll(async () => (await cogStyle(page)).art).toBe("none");
    await chooseTheme("light");
    await expect.poll(async () => (await cogStyle(page)).display).toBe("none");
    await expect.poll(async () => (await cogStyle(page)).art).toBe("none");
  }
});

test("the landing remains usable at narrow widths without Cog images", async ({
  page,
}) => {
  await page.route("**/brand/cog-*.svg", (route) => route.abort());
  await page.goto("/");
  await expect
    .poll(async () => (await cogStyle(page)).art)
    .toContain("cog-dark.svg");
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
    await expect(
      page.getByRole("heading", { name: /Who are you/ }),
    ).toBeVisible();
    const action = page.getByRole("link", { name: "Go decognito" });
    await expect(action).toBeVisible();
    const bounds = await action.boundingBox();
    expect(bounds?.height).toBeGreaterThanOrEqual(51);
    expect(bounds && bounds.y + bounds.height).toBeLessThanOrEqual(844);
  }
  if (await forceColors(page)) {
    await expect.poll(async () => (await cogStyle(page)).display).toBe("none");
    await expect.poll(async () => (await cogStyle(page)).art).toBe("none");
  }
  const action = page.getByRole("link", { name: "Go decognito" });
  await action.press("Enter");
  await expect(
    page.getByRole("heading", { name: "A little privacy goes a long way." }),
  ).toBeVisible();
  await expect(page.locator(".cog-lockup")).toHaveCount(0);
});

test("neither the unresolved landing nor a signed-in visit loads Cog", async ({
  page,
}) => {
  const release = Promise.withResolvers<void>();
  const meStarted = Promise.withResolvers<void>();
  const requested: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/brand/cog-")) requested.push(request.url());
  });
  await page.route("**/api/v1/me", async (route) => {
    meStarted.resolve();
    await release.promise;
    await route.fulfill({
      json: {
        account: {
          id: "brand-review-viewer",
          username: "brand-review-viewer",
          bio: "",
          feedEnabled: true,
        },
      },
    });
  });
  try {
    await page.goto("/");
    await meStarted.promise;
    await expect(page.locator("main")).toBeVisible();
    await expect(page.locator(".cog-asset")).toHaveCount(0);
    expect(requested).toEqual([]);
  } finally {
    release.resolve();
  }
  await expect(
    page.locator('summary[aria-label="Profile and settings"]'),
  ).toBeVisible();
  for (const path of [
    "/settings",
    "/messages",
    "/discussions",
    "/sign-in",
    "/join",
  ]) {
    await page.goto(path);
    await expect(page.locator("main")).toBeVisible();
    await expect(page.locator(".cog-lockup")).toHaveCount(0);
  }
  expect(requested).toEqual([]);
});

test("confirming sign-out reveals Cog without moving the landing lockup", async ({
  page,
}) => {
  const release = Promise.withResolvers<void>();
  const meStarted = Promise.withResolvers<void>();
  const requested: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/brand/cog-")) requested.push(request.url());
  });
  await page.route("**/api/v1/me", async (route) => {
    meStarted.resolve();
    await release.promise;
    await route.continue();
  });
  let before;
  try {
    await page.goto("/");
    await meStarted.promise;
    await page.locator(".cog-lockup").waitFor();
    await page.evaluate(() => document.fonts.ready);
    before = await homeLink(page).boundingBox();
    expect(before).not.toBeNull();
    expect((await cogStyle(page)).art).toBe("none");
    expect(requested).toEqual([]);
  } finally {
    release.resolve();
  }
  await expect
    .poll(async () => (await cogStyle(page)).art)
    .toContain("cog-dark.svg");
  expect(await homeLink(page).boundingBox()).toEqual(before);
  await expect.poll(() => requested.length).toBe(1);
});
