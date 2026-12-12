import { expect, test } from "@playwright/test";
import type { Post } from "../../src/model";

function post(id: string, type: Post["type"]): Post {
  return {
    id,
    type,
    author: "page-tester",
    title: id,
    body: "A test discussion.",
    context: "",
    createdAt: 1_800_000_000_000,
    editedAt: null,
    solved: false,
    closesAt: null,
    channels: [],
    score: 0,
    replies: 0,
    vote: 0,
    saved: false,
    muted: false,
    reactions: [],
    poll: [],
  };
}

test("changing feed filters discards an in-flight next page", async ({
  page,
}) => {
  const oldPageRequested = Promise.withResolvers<void>();
  const releaseOldPage = Promise.withResolvers<void>();
  const oldPageFinished = Promise.withResolvers<void>();
  const filteredPages: string[] = [];
  await page.route("**/api/v1/posts?**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const number = params.get("page") ?? "1";
    if (params.get("type") === "Question") {
      filteredPages.push(number);
      return route.fulfill({
        json: {
          posts: [post("Filtered page " + number, "Question")],
          next: number === "1",
        },
      });
    }
    if (number === "2") {
      oldPageRequested.resolve();
      await releaseOldPage.promise;
      try {
        await route.fulfill({
          json: {
            posts: [post("Stale discussion", "Discussion")],
            next: false,
          },
        });
      } finally {
        oldPageFinished.resolve();
      }
      return;
    }
    await route.fulfill({
      json: { posts: [post("Original discussion", "Discussion")], next: true },
    });
  });

  try {
    await page.goto("/discussions");
    const more = page.getByRole("button", { name: "Load more" });
    await more.click();
    await oldPageRequested.promise;
    await page.getByRole("button", { name: "Filter posts" }).click();
    await page.getByLabel("Post type").selectOption("Question");
    await expect(
      page.getByRole("heading", { name: "Filtered page 1" }),
    ).toBeVisible();
    // The new feed must be pageable even if the previous request never settles.
    await expect(more).toBeEnabled();
    releaseOldPage.resolve();
    await oldPageFinished.promise;
    await more.click();
    await expect(
      page.getByRole("heading", { name: "Filtered page 2" }),
    ).toBeVisible();
    await expect(page.locator(".post-card h2")).toHaveText([
      "Filtered page 1",
      "Filtered page 2",
    ]);
    await expect(more).toHaveCount(0);
    expect(filteredPages).toEqual(["1", "2"]);
  } finally {
    releaseOldPage.resolve();
  }
});

for (const next of [true, false]) {
  test(`keyboard pagination focuses the first new discussion (more: ${next})`, async ({
    page,
  }) => {
    await page.setViewportSize(
      next ? { width: 1280, height: 800 } : { width: 390, height: 700 },
    );
    const release = Promise.withResolvers<void>();
    let requests = 0;
    await page.route("**/api/v1/posts?**", async (route) => {
      if (new URL(route.request().url()).searchParams.get("page") === "2") {
        requests++;
        await release.promise;
        return route.fulfill({
          json: { posts: [post("First added discussion", "Discussion")], next },
        });
      }
      return route.fulfill({
        json: {
          posts: Array.from({ length: 12 }, (_, index) => ({
            ...post(`Original discussion ${index}`, "Discussion"),
            body: "A longer discussion that keeps the page realistically scrollable. ".repeat(
              5,
            ),
          })),
          next: true,
        },
      });
    });
    try {
      await page.goto("/discussions");
      const more = page.getByRole("button", { name: "Load more" });
      await more.focus();
      await page.keyboard.press("Enter");
      await expect(more).toBeDisabled();
      await expect(more).toBeFocused();
      await page.keyboard.press("Enter");
      expect(requests).toBe(1);
      release.resolve();
      const first = page.getByRole("link", { name: "First added discussion" });
      await expect(first).toBeFocused();
      await expect(first).toBeInViewport();
      await page.keyboard.press("Tab");
      await expect(first).not.toBeFocused();
      if (next) await expect(more).toBeEnabled();
      else await expect(more).toHaveCount(0);
    } finally {
      release.resolve();
    }
  });
}

test("pagination does not reclaim focus moved away while loading", async ({
  page,
}) => {
  const release = Promise.withResolvers<void>();
  await page.route("**/api/v1/posts?**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("page") === "2") {
      await release.promise;
      return route.fulfill({
        json: { posts: [post("Added discussion", "Discussion")], next: false },
      });
    }
    return route.fulfill({
      json: { posts: [post("Original discussion", "Discussion")], next: true },
    });
  });
  try {
    await page.goto("/discussions");
    const more = page.getByRole("button", { name: "Load more" });
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(more).toBeDisabled();
    const original = page.getByRole("link", { name: "Original discussion" });
    await original.focus();
    release.resolve();
    await expect(
      page.getByRole("link", { name: "Added discussion" }),
    ).toBeVisible();
    await expect(original).toBeFocused();
  } finally {
    release.resolve();
  }
});

for (const duplicate of [false, true]) {
  test(`terminal pagination without new cards preserves a keyboard destination (duplicates: ${duplicate})`, async ({
    page,
  }) => {
    await page.route("**/api/v1/posts?**", (route) => {
      const next =
        new URL(route.request().url()).searchParams.get("page") !== "2";
      return route.fulfill({
        json: {
          posts:
            next || duplicate
              ? [post("Original discussion", "Discussion")]
              : [],
          next,
        },
      });
    });
    await page.goto("/discussions");
    const more = page.getByRole("button", { name: "Load more" });
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByText("No more posts.", { exact: true }),
    ).toBeFocused();
    await expect(page.locator(".post-card")).toHaveCount(1);
  });
}

test("mouse pagination never hands focus to a discussion title", async ({
  page,
}) => {
  await page.route("**/api/v1/posts?**", (route) => {
    const next =
      new URL(route.request().url()).searchParams.get("page") !== "2";
    return route.fulfill({
      json: {
        posts: [
          post(next ? "Original discussion" : "Added discussion", "Discussion"),
        ],
        next,
      },
    });
  });
  await page.goto("/discussions");
  const more = page.getByRole("button", { name: "Load more" });
  await more.focus();
  await more.click();
  const added = page.getByRole("link", { name: "Added discussion" });
  await expect(added).toBeVisible();
  await expect(added).not.toBeFocused();
  await expect(
    page.getByText("No more posts.", { exact: true }),
  ).not.toBeFocused();
});

test("failed pagination retains focus and retries the same page", async ({
  page,
}) => {
  let attempts = 0;
  const pages: string[] = [];
  await page.route("**/api/v1/posts?**", (route) => {
    const number =
      new URL(route.request().url()).searchParams.get("page") ?? "1";
    pages.push(number);
    if (number === "2" && ++attempts === 1)
      return route.fulfill({
        status: 503,
        json: { error: "Try again later." },
      });
    return route.fulfill({
      json: {
        posts: [
          post(
            number === "1" ? "Original discussion" : "Added discussion",
            "Discussion",
          ),
        ],
        next: number === "1",
      },
    });
  });
  await page.goto("/discussions");
  const more = page.getByRole("button", { name: "Load more" });
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("Try again later.", { exact: true }),
  ).toBeVisible();
  await expect(more).toBeEnabled();
  await expect(more).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("link", { name: "Added discussion" }),
  ).toBeFocused();
  expect(pages).toEqual(["1", "2", "2"]);
});

test("touch pagination never hands focus to a discussion title", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    ...(baseURL ? { baseURL } : {}),
    hasTouch: true,
    viewport: { width: 390, height: 700 },
  });
  const page = await context.newPage();
  try {
    await page.route("**/api/v1/posts?**", (route) => {
      const next =
        new URL(route.request().url()).searchParams.get("page") !== "2";
      return route.fulfill({
        json: {
          posts: [
            post(
              next ? "Original discussion" : "Added discussion",
              "Discussion",
            ),
          ],
          next,
        },
      });
    });
    await page.goto("/discussions");
    const more = page.getByRole("button", { name: "Load more" });
    await more.focus();
    await more.tap();
    const added = page.getByRole("link", { name: "Added discussion" });
    await expect(added).toBeVisible();
    await expect(added).not.toBeFocused();
    await expect(
      page.getByText("No more posts.", { exact: true }),
    ).not.toBeFocused();
  } finally {
    await context.close();
  }
});

test("native feed filters fit their longest options when the panel wraps", async ({
  page,
}) => {
  await page.route("**/api/v1/posts?**", (route) =>
    route.fulfill({ json: { posts: [], next: false } }),
  );
  await page.goto("/discussions");
  await page.getByRole("button", { name: "Filter posts" }).click();
  const filters = page.locator(".filter-panel select");
  await page.getByLabel("Post type").selectOption("Recommendation");
  await page
    .getByRole("combobox", { name: "Discussion" })
    .selectOption("unanswered");
  await page.getByLabel("Sort by").selectOption("popular");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));

  for (const width of [320, 390, 520, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const sizes = await filters.evaluateAll((controls) =>
      controls.map((control) => {
        // Page overflow misses clipping inside a closed native select.
        const probe = control.cloneNode(true) as HTMLSelectElement;
        probe.style.cssText =
          "position:absolute;visibility:hidden;width:max-content";
        control.after(probe);
        const natural = probe.getBoundingClientRect().width;
        probe.remove();
        const rect = control.getBoundingClientRect();
        return { natural, width: rect.width, top: rect.top };
      }),
    );
    expect(sizes).toHaveLength(3);
    for (const size of sizes)
      expect
        .soft(size.width + 1, `filter at ${width}px`)
        .toBeGreaterThanOrEqual(size.natural);
    if (width === 1280)
      expect(new Set(sizes.map((size) => size.top)).size).toBe(1);
  }
});

test("keyboard focus on Sort clears the fixed mobile navigation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const account = {
    id: "reader",
    username: "reader",
    bio: "",
    feedEnabled: true,
  };
  await page.route("**/api/v1/me", (route) =>
    route.fulfill({ json: { account } }),
  );
  await page.route("**/api/v1/posts?**", (route) =>
    route.fulfill({ json: { posts: [], next: false } }),
  );
  await page.goto("/?view=latest");
  await page.getByRole("button", { name: "Filter posts" }).press("Enter");
  const sort = page.getByLabel("Sort by");
  await expect(sort).toBeVisible();
  await expect(page.locator(".bottom-navigation")).toBeVisible();
  const clearance = () =>
    sort.evaluate((select) => {
      const bar = document.querySelector(".bottom-navigation")!;
      return (
        bar.getBoundingClientRect().top - select.getBoundingClientRect().bottom
      );
    });
  // Align the field's bottom edge with the bar across system fonts.
  const height = Math.floor(700 - (await clearance()));
  await page.setViewportSize({ width: 320, height });
  await page.getByRole("combobox", { name: "Discussion" }).focus();
  await page.keyboard.press("Tab");
  await expect(sort).toBeFocused();
  // Leave room for the 2px outline and 3px offset.
  await expect.poll(clearance).toBeGreaterThanOrEqual(5);
});

test("long titles and Find people both fit the public feed as it reflows", async ({
  page,
}) => {
  const title = "readingclub".repeat(10);
  await page.route("**/api/v1/posts?**", (route) =>
    route.fulfill({
      json: { posts: [{ ...post("club", "Discussion"), title }], next: false },
    }),
  );
  await page.goto("/discussions");
  const heading = page.getByRole("heading", { name: title });
  const inline = page.locator(".inline-discovery summary");
  const friend = page.getByRole("link", { name: /Find a friend/ });
  await expect(heading).toBeVisible();

  for (const width of [320, 390, 799, 800, 959, 960, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const collapsed = await inline.isVisible();
    if (collapsed) await inline.press("Enter");
    await expect(friend).toBeVisible();
    for (const element of [heading, friend, page.locator("html")]) {
      const overflow = await element.evaluate(
        (node) => node.scrollWidth - node.clientWidth,
      );
      expect.soft(overflow, `${element} at ${width}px`).toBeLessThanOrEqual(1);
    }
    if (collapsed) await inline.press("Enter");
  }

  await expect(
    page.getByRole("complementary", { name: "Discovery" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: title })).toHaveAttribute(
    "href",
    "/p/club",
  );
});

for (const width of [320, 1280]) {
  test(`Home bookmark keeps keyboard intent through failure and retry at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 700 });
    const saved = width === 1280;
    const card = { ...post("bookmark-fixture", "Question"), saved };
    const writes: boolean[] = [];
    const reject = Promise.withResolvers<void>();
    const confirm = Promise.withResolvers<void>();
    await page.route("**/api/v1/me", (route) =>
      route.fulfill({
        json: {
          account: {
            id: "reader",
            username: "reader",
            bio: "",
            feedEnabled: true,
          },
        },
      }),
    );
    await page.route("**/api/v1/posts?**", (route) =>
      route.fulfill({ json: { posts: [card], next: false } }),
    );
    await page.route(
      "**/api/v1/posts/bookmark-fixture/preferences",
      async (route) => {
        writes.push(route.request().postDataJSON().saved);
        if (writes.length === 1) {
          await reject.promise;
          return route.fulfill({
            status: 503,
            json: { error: "Could not save." },
          });
        }
        return route.fulfill({ json: { ok: true } });
      },
    );
    await page.route("**/api/v1/posts/bookmark-fixture", async (route) => {
      await confirm.promise;
      return route.fulfill({ json: { post: { ...card, saved: !saved } } });
    });
    const bookmark = page.getByRole("button", {
      name: /Save discussion|Remove bookmark/,
    });
    try {
      await page.goto("/?view=latest");
      await bookmark.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => writes).toEqual([!saved]);
      await expect(bookmark).toBeDisabled();
      await expect(bookmark).toBeFocused();
      await page.keyboard.press("Space");
      await page.keyboard.press("Enter");
      reject.resolve();
      await expect(page.getByRole("status")).toHaveText("Could not save.");
      await expect(bookmark).toBeFocused();
      await expect(bookmark).toHaveAttribute("aria-pressed", String(saved));
      expect(writes).toEqual([!saved]);

      const read = page.waitForRequest("**/api/v1/posts/bookmark-fixture");
      await page.keyboard.press("Enter");
      await read;
      await expect(bookmark).toBeDisabled();
      await expect(bookmark).toBeFocused();
      await expect(bookmark).toHaveAttribute("aria-pressed", String(saved));
      if (saved) await page.keyboard.press("Tab");
      confirm.resolve();
      await expect(bookmark).toHaveAttribute("aria-pressed", String(!saved));
      await expect(bookmark).toBeEnabled();
      await expect(
        saved ? page.getByRole("button", { name: "Copy link" }) : bookmark,
      ).toBeFocused();
      expect(writes).toEqual([!saved, !saved]);
    } finally {
      reject.resolve();
      confirm.resolve();
    }
  });
}

for (const mode of [
  "keyboard",
  "pointer",
  "moved focus",
  "blurred again",
  "skip fragment",
  "shorter viewport",
  "wheel",
  "gone",
] as const) {
  test(`Latest Back returns to the activated title only while owned: ${mode}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    const cards = Array.from({ length: 12 }, (_, i) =>
      post("story-" + i, "Question"),
    );
    const target = cards[9]!;
    const release = Promise.withResolvers<void>();
    const reads: string[] = [];
    await page.route("**/api/v1/me", (route) =>
      route.fulfill({
        json: {
          account: {
            id: "reader",
            username: "reader",
            bio: "",
            feedEnabled: true,
          },
        },
      }),
    );
    await page.route("**/api/v1/posts?**", async (route) => {
      reads.push(new URL(route.request().url()).search);
      if (reads.length > 1) await release.promise;
      // A different discussion now occupies the original slot.
      const posts =
        reads.length === 1
          ? cards
          : [
              post("fresh", "Question"),
              ...cards.filter((row) => mode !== "gone" || row.id !== target.id),
            ];
      await route.fulfill({ json: { posts, next: true } });
    });
    await page.route("**/api/v1/posts/story-9", (route) =>
      route.fulfill({ json: { post: target } }),
    );
    await page.route("**/api/v1/posts/story-9/replies?*", (route) =>
      route.fulfill({ json: { replies: [], next: false } }),
    );
    const title = page.getByRole("link", { name: target.title, exact: true });
    await page.goto("/?view=latest");
    if (mode === "skip fragment") {
      await page.getByRole("link", { name: "Skip to content" }).press("Enter");
      await expect(page.locator("#main")).toBeFocused();
    }
    await title.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.evaluate(() => document.fonts.ready);
    const top = (await title.boundingBox())!.y;
    const state = await page.evaluate(() => history.state);
    if (mode === "pointer") await title.click();
    else await title.press("Enter");
    await expect(page.locator("#discussion-title")).toBeFocused();
    const filter = page.getByRole("button", { name: "Filter posts" });
    if (mode === "shorter viewport")
      await page.setViewportSize({ width: 360, height: 370 });
    try {
      await page.goBack();
      await expect.poll(() => reads.length).toBe(2);
      if (mode === "moved focus") await filter.focus();
      if (mode === "blurred again") {
        await filter.focus();
        await filter.blur();
      }
      if (mode === "wheel") await page.mouse.wheel(0, 80);
      release.resolve();
      await expect(
        page.getByRole("link", { name: "fresh", exact: true }),
      ).toBeVisible();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      if (mode === "shorter viewport") {
        await expect(title).toBeFocused();
        const rect = (await title.boundingBox())!;
        expect(rect.y).toBeGreaterThan(0);
        expect(rect.y + rect.height).toBeLessThanOrEqual(
          (await page.locator(".bottom-navigation").boundingBox())!.y,
        );
      } else if (mode === "keyboard" || mode === "pointer") {
        expect(Math.abs((await title.boundingBox())!.y - top)).toBeLessThan(3);
        if (mode === "keyboard") await expect(title).toBeFocused();
        else await expect(title).not.toBeFocused();
      } else {
        if (mode === "moved focus") await expect(filter).toBeFocused();
        if (mode === "gone") {
          await expect(title).toHaveCount(0);
          await expect(
            page.getByRole("button", { name: "Load more" }),
          ).toBeVisible();
        } else {
          await expect(title).not.toBeInViewport();
          await expect(title).not.toBeFocused();
        }
      }
      // Leaving a native skip entry already snapshots the phase-one filters.
      if (mode === "skip fragment")
        await expect(page).toHaveURL("/?view=latest#main");
      else expect(await page.evaluate(() => history.state)).toEqual(state);
      expect(reads).toEqual(["?view=latest", "?view=latest"]);
    } finally {
      release.resolve();
    }
  });
}

test.describe("Inline discovery", () => {
  test.use({ hasTouch: true });
  test("Find people expands below stable tools and returns focus on Escape", async ({
    page,
  }) => {
    await page.route("**/api/v1/posts?**", (route) =>
      route.fulfill({
        json: { posts: [post("club", "Discussion")], next: false },
      }),
    );
    await page.goto("/discussions");
    const tools = page.locator(".feed-secondary");
    const trigger = tools.locator("summary");
    const panel = tools.locator(".find-people");
    const boxes = () =>
      tools
        .locator(".filter-button,summary,a[href='/saved']")
        .evaluateAll((items) =>
          items.map((item) => {
            const { x, y, width, height } = item.getBoundingClientRect();
            return { x, y, width, height };
          }),
        );
    for (const width of [320, 390, 800, 959]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(trigger).toBeVisible();
      const before = await boxes();
      const { x, y, width: w, height: h } = (await trigger.boundingBox())!;
      const tap = () => page.touchscreen.tap(x + w / 2, y + h / 2);
      await tap();
      await expect(panel).toBeVisible();
      expect(await boxes()).toEqual(before);
      const area = (await panel.boundingBox())!;
      expect(area.y).toBeGreaterThanOrEqual(
        Math.max(...before.map((item) => item.y + item.height)),
      );
      expect(area.width).toBeCloseTo((await tools.boundingBox())!.width, 0);
      await tap();
      await expect(panel).toBeHidden();
      await tools.getByRole("button", { name: "Filter posts" }).press("Tab");
      await expect(trigger).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(panel).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(panel.getByRole("link").first()).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(trigger).toBeFocused();
      expect(await boxes()).toEqual(before);
    }
    await page.setViewportSize({ width: 1280, height: 850 });
    await expect(trigger).toBeHidden();
    await expect(
      page.getByRole("complementary", { name: "Discovery" }),
    ).toBeVisible();
  });
});
for (const fallback of [false, true]) {
  test(`list excerpts respect script, zoom and complete discussion text (native segmentation: ${!fallback})`, async ({
    page,
  }) => {
    if (fallback) {
      await page.addInitScript(() =>
        Object.defineProperty(Intl, "Segmenter", { value: undefined }),
      );
    }
    const initial = {
      ...post("11111111-1111-4111-8111-111111111111", "Discussion"),
      author: "woodwork-museum-member-1",
      editedAt: Date.now(),
      title: "متى يعد المكان هادئًا بما يكفي؟",
      body:
        "أ".repeat(396) +
        "👩🏽‍🔧" +
        "手紙".repeat(50) +
        "\n\nThe full paragraph.\nA third line.\nA fourth line.",
    };
    const anon = {
      ...post("brief", "Question"),
      author: "nobody",
      authorKind: "anonymous",
      body: "A short question.",
    };
    await page.route("**/api/v1/posts?**", (route) =>
      route.fulfill({ json: { posts: [initial, anon], next: false } }),
    );
    await page.route("**/api/v1/posts/" + initial.id, (route) =>
      route.fulfill({ json: { post: initial } }),
    );
    await page.route("**/api/v1/posts/" + initial.id + "/replies**", (route) =>
      route.fulfill({ json: { replies: [], next: false } }),
    );
    await page.setViewportSize({ width: 320, height: 740 });
    await page.goto("/discussions");
    const card = page.locator("article.post-card").first();
    const title = card.getByRole("link", { name: initial.title, exact: true });
    const author = card.getByRole("link", {
      name: "@" + initial.author,
      exact: true,
    });
    const body = card.locator(".post-body");
    await expect(title).toHaveAttribute("href", "/p/" + initial.id);
    await expect(author).toHaveAttribute("href", "/@" + initial.author);
    await expect(title).toHaveCSS("direction", "rtl");
    await expect(body).toHaveCSS("direction", "rtl");
    expect(await body.textContent()).toEqual(
      fallback ? initial.body : "أ".repeat(396) + "…",
    );
    await expect(page.getByRole("link", { name: "@nobody" })).toHaveCount(0);
    await expect(page.getByText("@nobody", { exact: true })).toBeVisible();
    await expect(page.getByText(anon.body, { exact: true })).toBeVisible();
    await expect(card.getByText("Edited", { exact: true })).toBeVisible();
    expect(
      await card
        .locator("time")
        .evaluate((el) => getComputedStyle(el, "::before").content),
    ).toBe("none");
    for (const size of [16, 32]) {
      await page.evaluate(
        (n) => (document.documentElement.style.fontSize = n + "px"),
        size,
      );
      const lines = await body.evaluate(
        (el) =>
          el.getBoundingClientRect().height /
          parseFloat(getComputedStyle(el).lineHeight),
      );
      expect(lines).toBeGreaterThan(1);
      expect(lines).toBeLessThanOrEqual(6.01);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(320);
      expect((await author.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await title.press("Enter");
    await expect(
      page.getByRole("heading", { name: initial.title, level: 1 }),
    ).toBeFocused();
    const full = page.locator("article.full .post-body");
    expect(await full.textContent()).toBe(initial.body);
    expect(
      await full.evaluate(
        (el) =>
          el.getBoundingClientRect().height /
          parseFloat(getComputedStyle(el).lineHeight),
      ),
    ).toBeGreaterThan(6);
  });
}

test("opening a bilingual post keeps paragraph punctuation and profile actions in reach", async ({
  page,
}) => {
  const bio = "א" + "\n".repeat(158) + "ב";
  const rightFirst = "שלום.\nHello.";
  const leftFirst = "Hello.\nשלום.";
  const topic = {
    ...post("reading", "Question"),
    title: "2026: מה קוראים השנה?",
    body: rightFirst,
    context: leftFirst,
    replies: 1,
  };
  await page.route("**/api/v1/posts?**", (route) =>
    route.fulfill({ json: { posts: [topic], next: false } }),
  );
  await page.route("**/api/v1/posts/reading", (route) =>
    route.fulfill({ json: { post: topic } }),
  );
  await page.route("**/api/v1/posts/reading/replies**", (route) =>
    route.fulfill({
      json: {
        replies: [
          {
            id: "one",
            author: topic.author,
            body: leftFirst,
            parent: null,
            createdAt: topic.createdAt,
            editedAt: null,
          },
        ],
        next: false,
      },
    }),
  );
  await page.route("**/api/v1/people/page-tester", (route) =>
    route.fulfill({
      json: {
        person: {
          username: topic.author,
          bio,
          joined: 0,
          posts: 1,
          friends: 0,
          upvotes: null,
          added: false,
          blocked: false,
          mutual: false,
          channels: [],
        },
      },
    }),
  );
  const paragraphs = async (selector: string, text: string) => {
    const block = page.locator(selector);
    await expect(block).toHaveJSProperty("innerText", text);
    // The final period sits to the left of the preceding Hebrew letter,
    // but to the right of the English one, regardless of paragraph order.
    const leftOfLetter = await block.evaluate((el) => {
      const node = el.firstChild!;
      const range = document.createRange();
      function x(i: number) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        return range.getBoundingClientRect().left;
      }
      return Array.from(
        node.textContent!.matchAll(/\./g),
        ({ index }) => x(index) < x(index - 1),
      );
    });
    expect(leftOfLetter).toEqual(
      text === rightFirst ? [true, false] : [false, true],
    );
  };
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/discussions?view=latest");
  await paragraphs(".post-body", rightFirst);
  await page.getByRole("link", { name: topic.title }).press("Enter");
  const title = page.getByRole("heading", { name: topic.title, level: 1 });
  await expect(title).toBeFocused();
  await expect(title).toHaveCSS("direction", "rtl");
  await paragraphs(".post-body", rightFirst);
  await page.getByRole("button", { name: "From the author" }).press("Enter");
  await paragraphs(".context p", leftFirst);
  await paragraphs(".reply > p", leftFirst);
  await page.locator(".post-card .post-author").press("Enter");
  const profile = page.locator(".profile-bio");
  await expect(profile).toHaveJSProperty("textContent", bio);
  await expect(profile).toHaveCSS("direction", "rtl");
  // Hard breaks must not put the Block control several screens away.
  await expect(
    page.getByRole("button", { name: "Block", exact: true }),
  ).toBeInViewport();
});
