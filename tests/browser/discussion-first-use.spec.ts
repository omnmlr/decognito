import { expect, test, type Page, type Route } from "@playwright/test";
import type { Post } from "../../src/model";

const id = "first-use-visible";
const post: Post = {
  id,
  title: "One listed discussion",
  author: "fern",
  body: "A synthetic listed post.",
  channels: ["science"],
  type: "Question",
  context: "",
  createdAt: 1000,
  editedAt: null,
  solved: false,
  closesAt: null,
  score: 0,
  replies: 1,
  vote: 0,
  saved: false,
  muted: false,
  reactions: [],
  poll: [],
};
const modulePath = /\/assets\/Thread-[^/]+\.js(?:\?.*)?$/;
const seen = (page: Page) =>
  page.getByText("A confirmed reply.", { exact: true });
async function fixture(
  page: Page,
  options: { guest?: boolean; saver?: boolean } = {},
) {
  if (options.saver)
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "connection", {
        configurable: true,
        value: { saveData: true },
      }),
    );
  const log = { assets: 0, replies: 0, detail: 0, errors: [] as string[] };
  page.on("request", (req) => {
    if (modulePath.test(req.url())) log.assets++;
  });
  page.on("pageerror", (error) => log.errors.push(error.message));
  const detailStarted = Promise.withResolvers<void>(),
    assetStarted = Promise.withResolvers<void>(),
    detailRelease = Promise.withResolvers<void>();
  page.on("request", (req) => {
    if (modulePath.test(req.url())) assetStarted.resolve();
  });
  let status = 200;
  await page.route("**/api/v1/**", async (route: Route) => {
    const path = new URL(route.request().url()).pathname.slice(7);
    if (path === "/me")
      return route.fulfill({
        json: {
          account: options.guest
            ? null
            : { id: "reader", username: "reader", bio: "", feedEnabled: true },
        },
      });
    if (path === "/status")
      return route.fulfill({ json: { previewData: false } });
    if (path === "/channels") return route.fulfill({ json: { channels: [] } });
    if (path === "/posts")
      return route.fulfill({ json: { posts: [post], next: false } });
    if (path === "/posts/" + id) {
      log.detail++;
      detailStarted.resolve();
      await detailRelease.promise;
      return route.fulfill(
        status === 200
          ? { json: { post } }
          : { status, json: { error: "This discussion is unavailable." } },
      );
    }
    if (path === "/posts/" + id + "/replies") {
      log.replies++;
      return route.fulfill({
        json: {
          replies: [
            {
              id: "one",
              parent: null,
              author: "fern",
              body: "A confirmed reply.",
              createdAt: 1000,
              editedAt: null,
            },
          ],
          next: false,
        },
      });
    }
    throw Error("Unexpected request: " + path);
  });
  return {
    log,
    detailStarted,
    assetStarted,
    detailRelease,
    deny: () => {
      status = 404;
    },
  };
}

test("a selected signed-in card loads its renderer during the detail check, never its reply data", async ({
  page,
}) => {
  const f = await fixture(page);
  try {
    await page.goto("/");
    const link = page.getByRole("link", { name: post.title });
    await link.hover();
    await link.focus();
    expect(f.log.assets).toBe(0);
    await link.press("Enter");
    await f.detailStarted.promise;
    await f.assetStarted.promise;
    expect(f.log.replies).toBe(0);
    await expect(page.getByRole("heading", { name: post.title })).toHaveCount(
      0,
    );
    f.detailRelease.resolve();
    await expect(seen(page)).toBeVisible();
    await expect(page.getByRole("heading", { name: post.title })).toBeFocused();
    expect([f.log.detail, f.log.replies]).toEqual([1, 1]);
    expect(f.log.errors).toEqual([]);
  } finally {
    f.detailRelease.resolve();
  }
});

test("losing access never reads replies for the stale list item", async ({
  page,
}) => {
  const f = await fixture(page);
  try {
    await page.goto("/");
    await page.getByRole("link", { name: post.title }).click();
    await f.detailStarted.promise;
    await f.assetStarted.promise;
    f.deny();
    f.detailRelease.resolve();
    await expect(page.getByRole("alert")).toContainText(
      "This discussion is unavailable.",
    );
    await expect(page.getByRole("heading", { name: post.title })).toHaveCount(
      0,
    );
    expect(f.log.replies).toBe(0);
  } finally {
    f.detailRelease.resolve();
  }
});

test("a late interrupted renderer cannot take over a different route or fetch its replies", async ({
  page,
}) => {
  const f = await fixture(page);
  const hold = Promise.withResolvers<void>(),
    failed = Promise.withResolvers<void>();
  await page.route(modulePath, async (route) => {
    await hold.promise;
    try {
      await route.abort("failed");
    } finally {
      failed.resolve();
    }
  });
  try {
    await page.goto("/");
    await page.getByRole("link", { name: post.title }).click();
    await f.detailStarted.promise;
    await f.assetStarted.promise;
    await page.getByRole("link", { name: "Back to discussions" }).click();
    await expect(page.getByRole("link", { name: post.title })).toBeVisible();
    const focus = page.getByLabel("Profile and settings");
    await focus.focus();
    f.detailRelease.resolve();
    hold.resolve();
    await failed.promise;
    await page.evaluate(
      () =>
        new Promise<void>((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r())),
        ),
    );
    await expect(page).toHaveURL(/\/$/);
    await expect(focus).toBeFocused();
    expect(f.log.replies).toBe(0);
    expect(f.log.errors).toEqual([]);
  } finally {
    f.detailRelease.resolve();
    hold.resolve();
  }
});

test("an interrupted selected renderer keeps the post visible and the existing reload recovery works", async ({
  page,
}) => {
  const f = await fixture(page);
  await page.route(modulePath, (route) => route.abort("failed"));
  try {
    await page.goto("/");
    await page.getByRole("link", { name: post.title }).click();
    await f.detailStarted.promise;
    await f.assetStarted.promise;
    f.detailRelease.resolve();
    await expect(page.getByRole("heading", { name: post.title })).toBeVisible();
    await expect(
      page.getByText("Couldn’t open replies. Reload the page to try again."),
    ).toBeVisible();
    expect(f.log.replies).toBe(0);
    expect(f.log.errors).toEqual([]);
    await page.unroute(modulePath);
    await page.reload();
    await expect(seen(page)).toBeVisible();
    expect(f.log.replies).toBe(1);
  } finally {
    f.detailRelease.resolve();
  }
});

for (const mode of ["guest", "save-data", "direct"] as const) {
  test(`no early renderer: ${mode} waits for the confirmed post`, async ({
    page,
  }) => {
    const f = await fixture(page, {
      guest: mode === "guest",
      saver: mode === "save-data",
    });
    try {
      if (mode === "direct") await page.goto("/p/" + id);
      else {
        await page.goto(mode === "guest" ? "/discussions" : "/");
        await page.getByRole("link", { name: post.title }).click();
      }
      await f.detailStarted.promise;
      // Capture the order in the browser itself, rather than relying on the
      // timing of Playwright protocol event delivery.
      f.detailRelease.resolve();
      await expect(seen(page)).toBeVisible();
      const timing = await page.evaluate((id) => {
        const r = performance.getEntriesByType(
          "resource",
        ) as PerformanceResourceTiming[];
        return {
          detail: r.find(
            (e) => new URL(e.name).pathname === "/api/v1/posts/" + id,
          )?.responseEnd,
          module: r.find((e) =>
            /\/assets\/Thread-[^/]+\.js$/.test(new URL(e.name).pathname),
          )?.startTime,
        };
      }, id);
      expect(timing.detail).toBeDefined();
      expect(timing.module).toBeDefined();
      expect(timing.module!).toBeGreaterThanOrEqual(timing.detail!);
      expect(f.log.replies).toBe(1);
    } finally {
      f.detailRelease.resolve();
    }
  });
}
