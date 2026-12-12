import { expect, test, type Page } from "@playwright/test";

async function discovery(page: Page, failFirst = true) {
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
      if (attempts === 1 && failFirst)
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

test("People results show the entire handle, including a distinguishing suffix", async ({
  page,
}) => {
  const usernames = [
    "woodwork-museum-member-1",
    "woodwork-museum-member-2",
    "woodwork" + "w".repeat(16),
  ];
  await discovery(page, false);
  await page.route("**/api/v1/people?*", (route) =>
    route.fulfill({
      json: {
        people: usernames.map((username) => ({ username, channels: ["art"] })),
      },
    }),
  );
  await page.goto("/discover?q=woodwork");
  const rows = page.locator(".person-row");
  await expect(rows).toHaveCount(usernames.length);
  for (const [index, username] of usernames.entries()) {
    await expect(rows.nth(index)).toHaveAttribute("href", "/@" + username);
    await expect(rows.nth(index).locator("strong")).toHaveText("@" + username);
  }

  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    // A full accessible name and a page that fits can still hide the suffix.
    const clipped = await rows
      .locator("strong")
      .evaluateAll((handles) =>
        handles
          .filter((handle) => handle.scrollWidth > handle.clientWidth + 1)
          .map((handle) => handle.textContent),
      );
    expect.soft(clipped, `clipped handles at ${width}px`).toEqual([]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
});

test("people and discussions overlap but keep one ordered failure and retry", async ({
  page,
}) => {
  const fixture = await discovery(page, false);
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  let reads = 0;
  await page.route("**/api/v1/posts?*", (route) =>
    ++reads <= 2
      ? route.fulfill({
          status: 503,
          json: { error: "Discussions are unavailable." },
        })
      : route.fulfill({ json: { posts: [], next: false } }),
  );
  await page.goto("/discover?q=river");
  await expect.poll(fixture.attempts).toBe(1);
  await expect.poll(() => reads).toBe(1);
  await expect(page.getByRole("status")).toHaveText("Loading results…");
  fixture.failNext();
  fixture.release();
  const alert = page.getByRole("alert");
  await expect(alert).toHaveText(
    "Search is still unavailable. Please try again.",
  );

  const retry = page.getByRole("button", { name: "Try again" });
  await retry.click();
  await expect.poll(fixture.attempts).toBe(2);
  await expect.poll(() => reads).toBe(2);
  fixture.release();
  await expect(alert).toHaveText("Discussions are unavailable.");
  await expect(page.locator('a[href="/@river"]')).toHaveCount(0);

  await retry.click();
  await expect.poll(fixture.attempts).toBe(3);
  fixture.release();
  await expect(page.locator('a[href="/@river"]')).toBeVisible();
  expect(reads).toBe(3);
  expect(errors).toEqual([]);
});

test("Search overlaps only eligible reads and snapshots the submitted filters", async ({
  page,
}) => {
  const fixture = await discovery(page, false);
  const queries: Record<string, string>[] = [];
  await page.route("**/api/v1/posts?*", (route) => {
    queries.push(
      Object.fromEntries(new URL(route.request().url()).searchParams),
    );
    return route.fulfill({ json: { posts: [], next: false } });
  });
  await page.goto("/discover");
  await expect.poll(fixture.attempts).toBe(1);
  fixture.release();
  const search = page.getByRole("searchbox", { name: "Search Decognito" });
  await search.fill("@river");
  expect(queries).toEqual([]);
  expect(fixture.attempts()).toBe(1);
  await search.press("Enter");
  await expect.poll(fixture.attempts).toBe(2);
  await expect.poll(() => queries).toEqual([{ view: "latest", q: "@river" }]);
  fixture.release();
  await expect(page.locator('a[href="/@river"]')).toBeVisible();

  await page.getByRole("button", { name: "Filter discussions" }).click();
  await search.fill("unfinished draft");
  await page.getByLabel("Post type").selectOption("Question");
  await expect.poll(fixture.attempts).toBe(3);
  await expect
    .poll(() => queries[1])
    .toEqual({
      view: "latest",
      q: "@river",
      type: "Question",
    });
  await search.press("Enter");
  await expect(page.getByRole("heading", { name: "No results" })).toBeVisible();
  fixture.release(3);
  await expect(page.locator('a[href="/@river"]')).toHaveCount(0);
  expect(queries[2]).toEqual({
    view: "latest",
    q: "unfinished draft",
    type: "Question",
  });
  expect(fixture.attempts()).toBe(3);
});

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

for (const action of [
  "unchanged",
  "typing",
  "filter",
  "returning",
  "composing",
  "back",
] as const) {
  test(`pending ordinary search respects ${action} focus on a narrow screen`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const fixture = await discovery(page);
    await page.goto("/discover?q=first");
    await expect(page.getByRole("alert")).toBeVisible();
    const search = page.getByRole("searchbox", { name: "Search Decognito" });
    const heading = page.getByRole("heading", { name: "Search", exact: true });
    const filter = page.getByRole("button", { name: "Filter discussions" });
    await search.fill("river");
    await search.press("Enter");
    await expect.poll(fixture.attempts).toBe(2);
    if (action === "typing") await search.press("x");
    if (action === "filter") {
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await expect(filter).toBeFocused();
    }
    let afterReturning = "";
    if (action === "returning") {
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(search).toBeFocused();
      afterReturning = await search.evaluate(
        (input: HTMLInputElement) =>
          input.value.slice(0, input.selectionStart ?? 0) +
          "y" +
          input.value.slice(input.selectionEnd ?? input.value.length),
      );
    }
    if (action === "composing")
      await search.dispatchEvent("compositionstart", { data: "" });
    if (action === "back") {
      await page.goBack();
      await expect.poll(fixture.attempts).toBe(3);
      await search.fill("unsubmitted after Back");
      fixture.release(3);
    }
    fixture.release(2);
    await expect(
      page.getByRole("heading", { name: "People", exact: true }),
    ).toBeVisible();
    if (action === "unchanged") await expect(heading).toBeFocused();
    else if (action === "filter") await expect(filter).toBeFocused();
    else {
      await expect(search).toBeFocused();
      if (action !== "composing") {
        await page.keyboard.type("y");
        await expect(search).toHaveValue(
          action === "typing"
            ? "riverxy"
            : action === "returning"
              ? afterReturning
              : "unsubmitted after Backy",
        );
      }
    }
    expect(new URL(page.url()).search).toBe(
      action === "back" ? "?q=first" : "?q=river",
    );
  });
}

test.describe("touch search", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("a tap to place the caret keeps the field ready for the next character", async ({
    page,
  }) => {
    const fixture = await discovery(page);
    await page.goto("/discover?q=first");
    await expect(page.getByRole("alert")).toBeVisible();
    const search = page.getByRole("searchbox", { name: "Search Decognito" });
    await search.fill("river");
    await page.getByRole("button", { name: "Search", exact: true }).tap();
    await expect.poll(fixture.attempts).toBe(2);
    await search.tap();
    fixture.release(2);
    await expect(
      page.getByRole("heading", { name: "People", exact: true }),
    ).toBeVisible();
    await expect(search).toBeFocused();
    const caret = await search.evaluate(
      (input: HTMLInputElement) => input.selectionStart,
    );
    expect(caret).not.toBeNull();
    await page.keyboard.type("x");
    await expect(search).toHaveValue(
      "river".slice(0, caret!) + "x" + "river".slice(caret!),
    );
    expect(new URL(page.url()).search).toBe("?q=river");
  });
});

for (const edit of [true, false]) {
  test(`entering Search from Chats ${edit ? "respects typing" : "focuses its heading"} after a slow initial lookup`, async ({
    page,
  }) => {
    const fixture = await discovery(page, false);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/messages");
    const open = page.getByRole("link", { name: "Find a friend" });
    await open.focus();
    await open.press("Enter");
    await expect.poll(fixture.attempts).toBe(1);
    const search = page.getByRole("searchbox", { name: "Search Decognito" });
    if (edit) await search.fill("next");
    fixture.release(1);
    await expect(
      page.getByRole("heading", { name: "People", exact: true }),
    ).toBeVisible();
    if (!edit)
      await expect(
        page.getByRole("heading", { name: "Search", exact: true }),
      ).toBeFocused();
    else {
      await expect(search).toBeFocused();
      await page.keyboard.type(" query");
      await expect(search).toHaveValue("next query");
    }
    expect(new URL(page.url()).search).toBe("");
  });
}

for (const [key, start, end, edited] of [
  ["ArrowLeft", 4, 4, "rivezr"],
  ["Shift+ArrowLeft", 4, 5, "rivez"],
  ["Home", 0, 0, "zriver"],
  ["ControlOrMeta+a", 0, 5, "z"],
] as const) {
  test(`pending search keeps the keyboard selection after ${key}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const fixture = await discovery(page);
    await page.goto("/discover?q=first");
    await expect(page.getByRole("alert")).toBeVisible();
    const search = page.getByRole("searchbox", { name: "Search Decognito" });
    const selection = () =>
      search.evaluate((input: HTMLInputElement) => [
        input.selectionStart,
        input.selectionEnd,
      ]);
    await search.fill("river");
    await search.press("Enter");
    await expect.poll(fixture.attempts).toBe(2);
    await page.keyboard.press(key);
    expect(await selection()).toEqual([start, end]);
    fixture.release();
    await expect(
      page.getByRole("heading", { name: "People", exact: true }),
    ).toBeVisible();
    await expect(search).toBeFocused();
    expect(await selection()).toEqual([start, end]);
    await page.keyboard.type("z");
    await expect(search).toHaveValue(edited);
    expect(new URL(page.url()).search).toBe("?q=river");
    expect(fixture.attempts()).toBe(2);
  });
}

for (const [shortcut, width] of [
  ["Control+k", 320],
  ["Meta+k", 1280],
] as const) {
  test(`${shortcut} accepts typing before the first Search lookup finishes`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 700 });
    const fixture = await discovery(page, false);
    await page.goto("/messages");
    await page.getByRole("link", { name: "Find a friend" }).focus();
    await page.keyboard.press(shortcut);
    await page.keyboard.type("quiet");
    const search = page.getByRole("searchbox", { name: "Search Decognito" });
    await expect.poll(fixture.attempts).toBe(1);
    await expect(search).toHaveValue("quiet");
    await expect(search).toBeFocused();
    fixture.release();
    await expect(page.getByRole("heading", { name: "People" })).toBeVisible();
    await expect(search).toBeFocused();
    await page.keyboard.type(" reading");
    await expect(search).toHaveValue("quiet reading");
    expect(fixture.attempts()).toBe(1);
    await expect(page).toHaveURL("/discover");
    await page.goBack();
    await expect(page).toHaveURL("/messages");
    await expect(page.getByRole("heading", { name: "Chats" })).toBeVisible();
  });
}

test("modified chords and an open composer keep their own keyboard context", async ({
  page,
}) => {
  const fixture = await discovery(page, false);
  await page.goto("/?view=latest");
  const newPost = page.getByRole("button", { name: "New post" }).first();
  await newPost.focus();
  await page.keyboard.press("Control+Shift+k");
  await expect(newPost).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL("/?view=latest");
  expect(fixture.attempts()).toBe(0);
});

test.describe("Channels arrival", () => {
  test.use({ viewport: { width: 320, height: 640 } });

  async function channels(page: Page, waitForCatalog?: Promise<void>) {
    const fixture = await discovery(page, false);
    await page.route("**/api/v1/channels", async (route) => {
      await waitForCatalog;
      await route.fulfill({
        json: {
          channels: Array.from({ length: 12 }, (_, i) => ({
            slug: "channel-" + i,
            name: "Channel " + i,
            description: "A public discussion.",
          })),
        },
      });
    });
    return fixture;
  }

  async function visitFromMenu(page: Page) {
    await page.getByLabel("Profile and settings").press("Enter");
    await page
      .getByRole("link", { name: "Channels", exact: true })
      .press("Enter");
  }

  test("a deep link waits for the catalog and selecting Channels again returns to its heading", async ({
    page,
  }) => {
    const catalog = Promise.withResolvers<void>();
    const fixture = await channels(page, catalog.promise);
    try {
      await page.goto("/discover#channels");
      await expect.poll(fixture.attempts).toBe(1);
      fixture.release(1);
      await expect(page.locator(".person-row")).toBeVisible();
      catalog.resolve();
      const heading = page.getByRole("heading", { name: "Channels" });
      await expect(heading).toBeFocused();
      await expect(heading).toBeInViewport();
      await page.keyboard.press("Tab");
      await expect(page.locator(".channel-result").first()).toBeFocused();
      await visitFromMenu(page);
      await expect(heading).toBeFocused();
      await expect(heading).toBeInViewport();
      expect(fixture.attempts()).toBe(1);
    } finally {
      catalog.resolve();
    }
  });

  test("the menu waits for people when a catalog is already present", async ({
    page,
  }) => {
    const fixture = await channels(page);
    const first = page.waitForResponse("**/api/v1/channels");
    await page.goto("/messages");
    await first;
    await visitFromMenu(page);
    await expect.poll(fixture.attempts).toBe(1);
    fixture.release(1);
    const heading = page.getByRole("heading", { name: "Channels" });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
    await page.keyboard.press("Tab");
    await expect(page.locator(".channel-result").first()).toBeFocused();
  });

  test("a late list cannot scroll an edited Search field out of view", async ({
    page,
  }) => {
    const fixture = await channels(page);
    await page.goto("/messages");
    await visitFromMenu(page);
    await expect.poll(fixture.attempts).toBe(1);
    const field = page.getByRole("searchbox");
    await field.fill("not submitted");
    await field.press("ArrowLeft");
    fixture.release(1);
    await expect(page.locator(".channel-result")).toHaveCount(12);
    await expect(field).toBeFocused();
    await expect(field).toBeInViewport({ ratio: 1 });
    await page.keyboard.type("x");
    await expect(field).toHaveValue("not submittexd");
    expect(new URL(page.url()).hash).toBe("#channels");
    expect(fixture.attempts()).toBe(1);
  });
});

test("collapsing discussion filters keeps the applied criteria visible and described", async ({
  page,
}) => {
  await discovery(page, false);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/discover?q=paper+boats");
  const search = page.getByRole("searchbox");
  await expect(search).toHaveAccessibleDescription(
    /people, channels and public discussions/i,
  );
  await search.press("Tab");
  const submit = page.getByRole("button", { name: "Search", exact: true });
  await expect(submit).toBeFocused();
  await page.keyboard.press("Tab");
  const filter = page.getByRole("button", {
    name: "Filter discussions",
    exact: true,
  });
  await expect(filter).toBeFocused();
  await filter.press("Enter");
  for (const [name, value] of [
    ["Post type", "Recommendation"],
    ["Discussion", "unanswered"],
    ["Sort by", "popular"],
  ] as const) {
    await page.getByRole("combobox", { name, exact: true }).selectOption(value);
  }
  await filter.press("Enter");
  await expect(filter).toHaveAttribute("aria-expanded", "false");
  const summary = "Recommendation · Unanswered · Most votes";
  await expect(page.getByText(summary)).toBeVisible();
  await expect(filter).toHaveAccessibleDescription(summary);
  await expect(page.getByRole("heading", { name: "No results" })).toBeVisible();
  await expect(search).toHaveValue("paper boats");
  await filter.press("Enter");
  await expect(page.getByRole("combobox", { name: "Post type" })).toHaveValue(
    "Recommendation",
  );
  await expect(page.getByText(summary)).toHaveCount(0);
});

test("People and profile pages show pasted bio lines as one paragraph", async ({
  page,
}) => {
  const person = {
    username: "river",
    bio: "I bind books.\u2028I draw maps.\u2029I like tea.",
    joined: 0,
    posts: 0,
    friends: 0,
    upvotes: null,
    added: false,
    blocked: false,
    mutual: false,
    channels: [],
  };
  const paragraph = "I bind books. I draw maps. I like tea.";
  await discovery(page, false);
  await page.route("**/api/v1/people?*", (route) =>
    route.fulfill({ json: { people: [person] } }),
  );
  await page.route("**/api/v1/people/river", (route) =>
    route.fulfill({ json: { person } }),
  );
  await page.goto("/discover?q=river");
  const result = page.locator(".person-row");
  await expect(result).toHaveAccessibleName("@river " + paragraph);
  await expect(result.locator("small")).toHaveJSProperty(
    "textContent",
    paragraph,
  );
  await result.press("Enter");
  await expect(page.locator(".profile-bio")).toHaveJSProperty(
    "textContent",
    paragraph,
  );
});
