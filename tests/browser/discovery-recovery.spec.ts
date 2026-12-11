import { expect, test, type Page } from "@playwright/test";

async function discovery(page: Page) {
  let attempts = 0;
  const pending = new Map<number, () => void>();
  let failNext = false;
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/me"))
      return route.fulfill({
        json: {
          account: {
            id: "discovery-viewer",
            username: "discovery-viewer",
            bio: "",
            feedEnabled: true,
          },
        },
      });
    if (path.endsWith("/status"))
      return route.fulfill({ json: { previewData: false } });
    if (path.endsWith("/channels"))
      return route.fulfill({ json: { channels: [] } });
    if (path.endsWith("/people")) {
      attempts++;
      if (attempts === 1)
        return route.fulfill({
          status: 503,
          json: { error: "Search is temporarily unavailable." },
        });
      await new Promise<void>((resolve) => {
        pending.set(attempts, resolve);
      });
      if (failNext) {
        failNext = false;
        return route.fulfill({
          status: 503,
          json: { error: "Search is still unavailable. Please try again." },
        });
      }
      return route.fulfill({
        json: {
          people: [
            {
              username:
                new URL(route.request().url()).searchParams.get("q") ?? "river",
              bio: "A synthetic public profile",
              joined: 0,
              posts: 0,
              friends: 0,
              upvotes: null,
              added: false,
              blocked: false,
              mutual: false,
              channels: [],
            },
          ],
        },
      });
    }
    if (path.endsWith("/posts"))
      return route.fulfill({ json: { posts: [], next: false } });
    throw new Error(
      `Unexpected discovery fixture request: ${route.request().method()} ${path}`,
    );
  });
  return {
    attempts: () => attempts,
    release: (attempt = attempts) => pending.get(attempt)?.(),
    failNext: () => {
      failNext = true;
    },
  };
}

test("narrow-phone retry preserves focus, query and URL through failure and success", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const fixture = await discovery(page);
  await page.goto("/discover?q=river");
  await expect(page.getByRole("alert")).toContainText(
    "Search is temporarily unavailable.",
  );
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  fixture.failNext();
  await retry.focus();
  await retry.press("Enter");
  await expect.poll(fixture.attempts).toBe(2);
  await expect(retry).toBeFocused();
  await expect(retry).toHaveAttribute("aria-disabled", "true");
  await page.screenshot({
    path: testInfo.outputPath("discovery-retrying-mobile.png"),
  });
  await retry.press("Enter");
  expect(fixture.attempts()).toBe(2);
  fixture.release();
  await expect(page.getByRole("alert")).toContainText(
    "Search is still unavailable.",
  );
  await expect(retry).toBeFocused();
  await retry.press("Enter");
  await expect.poll(fixture.attempts).toBe(3);
  fixture.release();
  await expect(
    page.getByRole("heading", { name: "People", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Search", exact: true }),
  ).toBeFocused();
  await expect(
    page.getByRole("searchbox", { name: "Search Decognito" }),
  ).toHaveValue("river");
  expect(new URL(page.url()).search).toBe("?q=river");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
});

test("retry completion does not steal focus moved into the search draft", async ({
  page,
}) => {
  const fixture = await discovery(page);
  await page.goto("/discover?q=river");
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await retry.click();
  await expect.poll(fixture.attempts).toBe(2);
  const search = page.getByRole("searchbox", { name: "Search Decognito" });
  await search.fill("unfinished next query");
  fixture.release();
  await expect(
    page.getByRole("heading", { name: "People", exact: true }),
  ).toBeVisible();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("unfinished next query");
  expect(new URL(page.url()).search).toBe("?q=river");
});

test("leaving pending search does not resurrect results or reclaim focus", async ({
  page,
}) => {
  const fixture = await discovery(page);
  await page.goto("/discover?q=river");
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect.poll(fixture.attempts).toBe(2);
  await page.getByRole("link", { name: "Chats", exact: true }).first().click();
  await expect(
    page.getByRole("heading", { name: "Chats", exact: true }),
  ).toBeFocused();
  fixture.release();
  await expect(
    page.getByRole("heading", { name: "People", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Chats", exact: true }),
  ).toBeFocused();
  expect(new URL(page.url()).pathname).toBe("/messages");
});

test("a new query replaces pending recovery without revealing the old result", async ({
  page,
}) => {
  const fixture = await discovery(page);
  await page.goto("/discover?q=river");
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect.poll(fixture.attempts).toBe(2);
  const search = page.getByRole("searchbox", { name: "Search Decognito" });
  await search.fill("lake");
  await search.press("Enter");
  await expect.poll(fixture.attempts).toBe(3);
  fixture.release(2);
  await expect(page.locator('a[href="/@river"]')).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toHaveCount(0);
  fixture.release(3);
  await expect(page.locator('a[href="/@lake"]')).toBeVisible();
  await expect(page.locator('a[href="/@river"]')).toHaveCount(0);
  await expect(search).toHaveValue("lake");
  expect(new URL(page.url()).search).toBe("?q=lake");
});
