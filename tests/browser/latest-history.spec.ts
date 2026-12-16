import { expect, test, type Page } from "@playwright/test";

async function feed(page: Page) {
  const reads: string[] = [];
  let enabled = true;
  await page.route("**/api/v1/me", (route) =>
    route.fulfill({
      json: {
        account: {
          id: "reader",
          username: "reader",
          bio: "",
          feedEnabled: enabled,
        },
      },
    }),
  );
  await page.route("**/api/v1/posts?**", (route) => {
    reads.push(new URL(route.request().url()).search);
    return route.fulfill({ json: { posts: [], next: false } });
  });
  return { reads, disable: () => (enabled = false) };
}

test("the feed explains ranking without changing the feed request", async ({
  page,
}) => {
  const { reads } = await feed(page);
  await page.goto("/");
  await expect.poll(() => reads.length).toBeGreaterThan(0);
  const initialized = reads.slice();
  const filter = page.getByRole("button", { name: "Filter posts" });
  await filter.press("Enter");
  const help = page.getByText("How your feed works", { exact: true });
  await expect(help).toBeVisible();
  const copy = page.getByText("Your browsing history is not used", {
    exact: false,
  });
  await expect(copy).not.toBeVisible();
  await help.press("Enter");
  await expect(copy).toBeVisible();
  await expect(help).toBeFocused();
  expect(reads).toEqual(initialized);
});

test("Latest restores only its own filters before one fresh read per traversal", async ({
  page,
}) => {
  const { reads } = await feed(page);
  const filter = page.getByRole("button", { name: "Filter posts" });
  const expected = "?view=latest&type=Question&status=unanswered&sort=recent";
  await page.goto("/");
  await page.getByRole("link", { name: "Latest", exact: true }).click();
  await expect.poll(() => reads.at(-1)).toBe("?view=latest");
  await page.evaluate(() => history.replaceState({ other: 1 }, ""));
  const length = await page.evaluate(() => history.length);
  await filter.click();
  await page.getByLabel("Post type").selectOption("Question");
  await page
    .getByRole("combobox", { name: "Discussion" })
    .selectOption("unanswered");
  await page.getByLabel("Sort by").selectOption("recent");
  await expect.poll(() => reads.at(-1)).toBe(expected);
  await page.goBack();
  await expect(page).toHaveURL("/");
  await expect.poll(() => reads.at(-1)).toContain("view=interests");

  async function restored(action: () => Promise<unknown>, open: boolean) {
    const count = reads.length;
    await action();
    await expect(page).toHaveURL("/?view=latest");
    await expect.poll(() => reads.slice(count)).toEqual([expected]);
    await expect(filter).toHaveAttribute("aria-expanded", String(open));
    if (open) {
      await expect(page.getByLabel("Post type")).toHaveValue("Question");
      await expect(page.getByLabel("Sort by")).toHaveValue("recent");
    }
    expect(await page.evaluate(() => history.state)).toEqual({
      other: 1,
      latestEntry: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  }
  await restored(() => page.goForward(), true);
  expect(await page.evaluate(() => history.length)).toBe(length);
  await page.getByRole("link", { name: "Chats", exact: true }).click();
  await restored(() => page.goBack(), true);
  await page.goForward();
  await expect(page).toHaveURL("/messages");
  await restored(() => page.goBack(), true);
  await filter.click();
  await page.getByRole("link", { name: "Chats", exact: true }).click();
  await restored(() => page.goBack(), false);
  const count = reads.length;
  await page.reload();
  await expect.poll(() => reads.slice(count)).toEqual(["?view=latest"]);
  await expect(filter).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("link", { name: "Chats", exact: true }).click();
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await page.getByRole("link", { name: "Latest", exact: true }).click();
  await expect.poll(() => reads.at(-1)).toBe("?view=latest");
  await expect(filter).toHaveAttribute("aria-expanded", "false");
});

test("Latest ignores invalid filter history and respects Feed Off", async ({
  page,
}) => {
  const { reads, disable } = await feed(page);
  await page.goto("/?view=latest#main");
  const filter = page.getByRole("button", { name: "Filter posts" });
  await filter.click();
  await page.getByLabel("Post type").selectOption("Help");
  await expect.poll(() => reads.at(-1)).toBe("?view=latest&type=Help");
  await page.evaluate(() =>
    history.replaceState(
      {
        latestEntry: "unknown",
        latestFilters: {
          type: "Help",
          status: "",
          sort: "not-valid",
          open: true,
        },
      },
      "",
    ),
  );
  const count = reads.length;
  await page.getByRole("link", { name: "Chats", exact: true }).click();
  await page.goBack();
  await expect.poll(() => reads.slice(count)).toEqual(["?view=latest"]);
  await expect(filter).toHaveAttribute("aria-expanded", "false");
  await filter.click();
  await page.getByLabel("Post type").selectOption("Question");
  await expect.poll(() => reads.at(-1)).toBe("?view=latest&type=Question");
  disable();
  const before = reads.length;
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Chats", exact: true }),
  ).toBeVisible();
  await expect(filter).toHaveCount(0);
  expect(reads.length).toBe(before);
  await page.route("**/api/v1/me", (route) =>
    route.fulfill({ json: { account: null } }),
  );
  await page.reload();
  await expect(page.getByRole("link", { name: "Go decognito" })).toBeVisible();
  expect(reads.length).toBe(before);
});

test("skipping to content keeps filters without another read or a focus jump", async ({
  page,
}) => {
  const { reads } = await feed(page);
  await page.goto("/?view=latest");
  await page.getByRole("button", { name: "Filter posts" }).click();
  const type = page.getByLabel("Post type");
  await type.selectOption("Question");
  await expect.poll(() => reads.at(-1)).toBe("?view=latest&type=Question");
  const before = reads.length;
  await page.getByRole("link", { name: "Skip to content" }).press("Enter");
  await expect(page).toHaveURL("/?view=latest#main");
  await expect(page.getByRole("main")).toBeFocused();
  await expect(page.getByRole("main")).toBeInViewport();
  await expect(type).toHaveValue("Question");
  await page.goBack();
  await expect(page).toHaveURL("/?view=latest");
  await expect(type).toHaveValue("Question");
  expect(reads.length).toBe(before);
  await page.goForward();
  await expect(page).toHaveURL("/?view=latest#main");
  await page.getByRole("link", { name: "Chats", exact: true }).click();
  await page.goBack();
  await expect(type).toHaveValue("Question");
  await expect
    .poll(() => reads.slice(before))
    .toEqual(["?view=latest&type=Question"]);
});

test("Latest remembers the filter already applied when switching tabs", async ({
  page,
}) => {
  const { reads } = await feed(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Filter posts" }).click();
  await page.getByLabel("Post type").selectOption("Question");
  await expect.poll(() => reads.at(-1)).toBe("?view=interests&type=Question");
  const count = reads.length;
  const expected = "?view=latest&type=Question";
  await page.getByRole("link", { name: "Latest", exact: true }).click();
  await expect.poll(() => reads.slice(count)).toEqual([expected]);
  await page.getByRole("link", { name: "Chats", exact: true }).click();
  await page.goBack();
  await expect.poll(() => reads.slice(count)).toEqual([expected, expected]);
  await expect(page.getByLabel("Post type")).toHaveValue("Question");
});

for (const direct of [true, false]) {
  test(`Latest forgets another viewer's filters after reload ${direct ? "here" : "and Back"}`, async ({
    page,
  }) => {
    const { reads } = await feed(page);
    await page.goto("/?view=latest");
    const filter = page.getByRole("button", { name: "Filter posts" });
    await filter.click();
    await page.getByLabel("Post type").selectOption("Help");
    await expect.poll(() => reads.at(-1)).toBe("?view=latest&type=Help");
    if (!direct)
      await page.getByRole("link", { name: "Chats", exact: true }).click();
    await page.route("**/api/v1/me", (route) =>
      route.fulfill({
        json: {
          account: {
            id: "other",
            username: "other",
            bio: "",
            feedEnabled: true,
          },
        },
      }),
    );
    const before = reads.length;
    await page.reload();
    if (!direct) {
      await expect(
        page.getByRole("heading", { name: "Chats", exact: true }),
      ).toBeVisible();
      await page.goBack();
    }
    await expect(filter).toBeVisible();
    await expect.poll(() => reads.length).toBeGreaterThan(before);
    expect(reads.slice(before)).toEqual(["?view=latest"]);
    await expect(filter).toHaveAttribute("aria-expanded", "false");
  });
}

for (const [read, action] of [
  ["session", "filter"],
  ["session", "back"],
  ["feed", "return"],
  ["feed", "untouched"],
] as const) {
  test(`Latest respects ${action} focus while waiting for the ${read}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await feed(page);
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const held = read === "session" ? "me" : "posts?view=latest";
    await page.route(`**/api/v1/${held}`, async (route) => {
      started.resolve();
      await release.promise;
      await route.fallback();
    });
    const latest = page.getByRole("link", { name: "Latest", exact: true });
    const filter = page.getByRole("button", { name: "Filter posts" });
    const heading = page.getByRole("heading", {
      name: "Discussions",
      exact: true,
    });
    try {
      await page.goto("/discussions");
      await latest.press("Enter");
      await started.promise;
      if (action === "back") {
        await page.goBack();
        await expect(page).toHaveURL("/discussions");
        await filter.focus();
      } else if (action !== "untouched") {
        await page.keyboard.press("Tab");
        await expect(filter).toBeFocused();
        if (action === "return") {
          await page.keyboard.press("Shift+Tab");
          await expect(latest).toBeFocused();
        }
      }
    } finally {
      release.resolve();
    }
    await expect(
      page.getByRole("heading", { name: "It’s a little quiet around here." }),
    ).toBeVisible();
    if (action === "untouched") await expect(heading).toBeFocused();
    else await expect(action === "return" ? latest : filter).toBeFocused();
  });
}
