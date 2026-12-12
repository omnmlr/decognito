import { test, expect, type Page } from "@playwright/test";
test.use({ hasTouch: true });
async function fixture(page: Page, additionalChannels: string[] = []) {
  await page.route("**/api/v1/**", (r) => {
    const p = new URL(r.request().url()).pathname.slice(7);
    if (p === "/me")
      return r.fulfill({
        json: {
          account: {
            id: "mobile-audit",
            username: "mobile-audit",
            bio: "Saved bio",
            feedEnabled: true,
          },
        },
      });
    if (p === "/status") return r.fulfill({ json: { previewData: false } });
    if (p === "/channels")
      return r.fulfill({
        json: {
          channels: ["art", ...additionalChannels, "music"].map((slug) => ({
            slug,
            name: slug.charAt(0).toUpperCase() + slug.slice(1),
            description: "Synthetic channel",
            posts: 1,
            subscribed: slug === "art",
            pinned: false,
            muted: false,
          })),
        },
      });
    if (p === "/me/interests")
      return r.fulfill({ json: { interests: ["art"] } });
    if (p === "/me/profile-privacy")
      return r.fulfill({ json: { hideScore: false } });
    if (p === "/me/sessions") return r.fulfill({ json: { sessions: [] } });
    throw Error("Unexpected audit request " + p);
  });
  await page.goto("/settings");
  await page
    .locator("summary")
    .filter({ hasText: "Private interests" })
    .click();
  await expect(
    page.getByRole("checkbox", { name: "Art", exact: true }),
  ).toBeChecked();
}
async function geometry(page: Page) {
  return page.evaluate(() => {
    const a = document.activeElement as HTMLElement,
      n = document.querySelector(".bottom-navigation") as HTMLElement;
    const r = a.getBoundingClientRect(),
      b = n.getBoundingClientRect();
    return {
      tag: a.tagName,
      label:
        a.getAttribute("aria-label") ||
        a.closest("label")?.innerText ||
        a.textContent ||
        "",
      top: r.top,
      bottom: r.bottom,
      center: (r.top + r.bottom) / 2,
      navTop: b.top,
      navShown: getComputedStyle(n).display !== "none",
      main: !!a.closest("main"),
      scrollY,
      hit: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        ?.tagName,
    };
  });
}
for (const { width, height } of [
  { width: 320, height: 800 },
  { width: 320, height: 420 },
  { width: 640, height: 360 },
])
  test(`native keyboard focus stays visible at both viewport edges at ${width}x${height}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height });
    await fixture(page);
    await page
      .getByRole("textbox", { name: "Bio", exact: true })
      .fill("Independent unsaved bio");
    const records = [];
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Shift+Tab");
      await page.waitForTimeout(350);
      const g = await geometry(page);
      records.push(g);
      if (g.main) expect(g.top, JSON.stringify(g)).toBeGreaterThanOrEqual(0);
      if (g.main && g.navShown)
        expect(g.bottom, JSON.stringify(g)).toBeLessThanOrEqual(g.navTop);
    }
    await info.attach("native-focus-geometry", {
      body: JSON.stringify(records, null, 2),
      contentType: "application/json",
    });
  });

for (const { width, height } of [
  { width: 320, height: 800 },
  { width: 320, height: 420 },
  { width: 640, height: 360 },
])
  for (const repeat of [1, 2, 3])
    test(`native lower-edge touch activates once at ${width}x${height} repeat ${repeat}`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height });
      // A compact two-column grid needs enough real rows for Music to scroll
      // to the lower edge of even the tallest phone in this test.
      await fixture(page, [
        "science",
        "life",
        "design",
        "gaming",
        "sports",
        "culture",
        "technology",
        "education",
        "money",
        "food",
        "business",
        "career",
        "health",
        "environment",
        "literature",
        "philosophy",
      ]);
      await page
        .getByRole("textbox", { name: "Bio", exact: true })
        .fill("Independent unsaved bio");
      const music = page.getByRole("checkbox", { name: "Music", exact: true });
      const before = (await music.boundingBox())!;
      await page.mouse.move(160, 350);
      await page.mouse.wheel(0, before.y + before.height / 2 - (height - 30));
      await page.waitForTimeout(250);
      const box = (await music.boundingBox())!;
      await page.screenshot({
        path: info.outputPath("before-native-touch.png"),
      });
      console.log(JSON.stringify({ music: box, body: await geometry(page) }));
      expect(box.y + box.height / 2).toBeGreaterThan(height - 59);
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      console.log(
        JSON.stringify({
          postTap: await geometry(page),
          url: page.url(),
          checked: await music.isChecked(),
        }),
      );
      await page.screenshot({
        path: info.outputPath("after-native-touch.png"),
      });
      await expect(music).toBeChecked();
      expect(new URL(page.url()).pathname).toBe("/settings");
      const after = await geometry(page);
      console.log(JSON.stringify({ after }));
      await page.screenshot({
        path: info.outputPath("after-native-touch.png"),
      });
      if (after.main && after.navShown)
        expect(after.bottom, JSON.stringify(after)).toBeLessThanOrEqual(
          after.navTop,
        );
    });

test("ordinary touch does not scroll a clear target and outside-form touch restores navigation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await fixture(page);
  const bio = page.getByRole("textbox", { name: "Bio", exact: true });
  await bio.fill("Retained draft");
  const music = page.getByRole("checkbox", { name: "Music", exact: true });
  let box = (await music.boundingBox())!;
  await page.mouse.move(160, 350);
  await page.mouse.wheel(0, box.y + box.height / 2 - 350);
  await page.waitForTimeout(250);
  box = (await music.boundingBox())!;
  const scroll = await page.evaluate(() => scrollY);
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await expect(music).toBeChecked();
  await expect
    .poll(() =>
      page
        .locator(".bottom-navigation")
        .evaluate((n) => (n as HTMLElement).style.visibility),
    )
    .toBe("");
  expect(
    Math.abs((await page.evaluate(() => scrollY)) - scroll),
  ).toBeLessThanOrEqual(1);
  await bio.fill("Retained draft");
  await page.mouse.wheel(0, -5000);
  await page.waitForTimeout(250);
  const heading = (await page
    .getByRole("heading", { name: "Settings", exact: true })
    .boundingBox())!;
  await page.touchscreen.tap(
    heading.x + heading.width / 2,
    heading.y + heading.height / 2,
  );
  await expect(page.locator(".bottom-navigation")).toBeVisible();
  await expect(bio).toHaveValue("Retained draft");
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test("cancelled pointer and drag release navigation without a delayed hold", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await fixture(page);
  await page
    .getByRole("textbox", { name: "Bio", exact: true })
    .fill("Retained draft");
  const music = page.getByRole("checkbox", { name: "Music", exact: true });
  const nav = page.locator(".bottom-navigation");
  await music.dispatchEvent("pointerdown", {
    pointerId: 9,
    pointerType: "touch",
    isPrimary: true,
  });
  await expect(nav).toHaveCSS("visibility", "hidden");
  await music.dispatchEvent("pointercancel", {
    pointerId: 9,
    pointerType: "touch",
    isPrimary: true,
  });
  expect(await nav.evaluate((n) => (n as HTMLElement).style.visibility)).toBe(
    "",
  );
  await music.dispatchEvent("pointerdown", {
    pointerId: 10,
    pointerType: "touch",
    isPrimary: true,
  });
  await music.dispatchEvent("pointermove", {
    pointerId: 10,
    pointerType: "touch",
    isPrimary: true,
    clientY: 300,
  });
  await music.dispatchEvent("pointerup", {
    pointerId: 10,
    pointerType: "touch",
    isPrimary: true,
  });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );
  expect(await nav.evaluate((n) => (n as HTMLElement).style.visibility)).toBe(
    "",
  );
  await expect(music).not.toBeChecked();
});

test("desktop and already-visible mobile navigation remain unchanged", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await fixture(page);
  const music = page.getByRole("checkbox", { name: "Music", exact: true });
  await music.check();
  await expect(music).toBeChecked();
  expect(
    await page
      .locator(".bottom-navigation")
      .evaluate((n) => (n as HTMLElement).style.visibility),
  ).toBe("");
  await expect(page.locator(".bottom-navigation")).not.toBeVisible();
  await page.setViewportSize({ width: 320, height: 800 });
  await page.mouse.move(160, 350);
  await page.mouse.wheel(0, -5000);
  await page.waitForTimeout(250);
  await expect(page.locator(".bottom-navigation")).toBeVisible();
  const chats = page
    .locator(".bottom-navigation")
    .getByRole("link", { name: "Chats", exact: true });
  const box = (await chats.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await expect(
    page.getByRole("heading", { name: "Chats", exact: true }),
  ).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/messages");
});

test("a delayed compatibility click stays protected beyond pointerup and paints", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 420 });
  await fixture(page);
  await page
    .getByRole("textbox", { name: "Bio", exact: true })
    .fill("Unsent bio");
  const music = page.getByRole("checkbox", { name: "Music", exact: true });
  const nav = page.locator(".bottom-navigation");
  await music.dispatchEvent("pointerdown", {
    pointerId: 8,
    pointerType: "touch",
    isPrimary: true,
    clientX: 50,
    clientY: 390,
  });
  await music.dispatchEvent("pointerup", {
    pointerId: 8,
    pointerType: "touch",
    isPrimary: true,
    clientX: 50,
    clientY: 390,
  });
  await music.focus();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(nav).toHaveCSS("visibility", "hidden");
  await music.dispatchEvent("click", { detail: 1 });
  await expect(music).toBeChecked();
  await expect
    .poll(() => nav.evaluate((n) => (n as HTMLElement).style.visibility))
    .toBe("");
});

test("disabled and non-click targets cannot latch a hold; keyboard intention clears a pending tap", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await fixture(page);
  const bio = page.getByRole("textbox", { name: "Bio", exact: true });
  const music = page.getByRole("checkbox", { name: "Music", exact: true });
  const nav = page.locator(".bottom-navigation");
  await bio.fill("Unsent bio");
  await music.evaluate((n: HTMLInputElement) => {
    n.disabled = true;
  });
  await music.dispatchEvent("pointerdown", {
    pointerId: 9,
    pointerType: "touch",
    isPrimary: true,
  });
  expect(await nav.evaluate((n) => (n as HTMLElement).style.visibility)).toBe(
    "",
  );
  await bio.dispatchEvent("pointerdown", {
    pointerId: 10,
    pointerType: "touch",
    isPrimary: true,
  });
  expect(await nav.evaluate((n) => (n as HTMLElement).style.visibility)).toBe(
    "",
  );
  await music.evaluate((n: HTMLInputElement) => {
    n.disabled = false;
  });
  await music.dispatchEvent("pointerdown", {
    pointerId: 11,
    pointerType: "touch",
    isPrimary: true,
  });
  await expect(nav).toHaveCSS("visibility", "hidden");
  await page.keyboard.press("Shift+Tab");
  expect(await nav.evaluate((n) => (n as HTMLElement).style.visibility)).toBe(
    "",
  );
  await expect(music).not.toBeChecked();
});

test("removing or disabling an awaiting action target immediately clears the guard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 420 });
  await fixture(page);
  await page
    .getByRole("textbox", { name: "Bio", exact: true })
    .fill("Unsent bio");
  const music = page.getByRole("checkbox", { name: "Music", exact: true });
  const nav = page.locator(".bottom-navigation");
  await music.dispatchEvent("pointerdown", {
    pointerId: 12,
    pointerType: "touch",
    isPrimary: true,
  });
  await music.dispatchEvent("pointerup", {
    pointerId: 12,
    pointerType: "touch",
    isPrimary: true,
  });
  await expect(nav).toHaveCSS("visibility", "hidden");
  await music.evaluate((n: HTMLInputElement) => {
    n.disabled = true;
  });
  await expect
    .poll(() => nav.evaluate((n) => (n as HTMLElement).style.visibility))
    .toBe("");
  await music.evaluate((n: HTMLInputElement) => {
    n.disabled = false;
  });
  await music.dispatchEvent("pointerdown", {
    pointerId: 13,
    pointerType: "touch",
    isPrimary: true,
  });
  await music.dispatchEvent("pointerup", {
    pointerId: 13,
    pointerType: "touch",
    isPrimary: true,
  });
  await expect(nav).toHaveCSS("visibility", "hidden");
  await music.evaluate((n) => n.remove());
  await expect
    .poll(() => nav.evaluate((n) => (n as HTMLElement).style.visibility))
    .toBe("");
});

for (const { width, height } of [
  { width: 320, height: 800 },
  { width: 320, height: 420 },
  { width: 640, height: 360 },
])
  test(`native pending reply upvote stays focused above navigation at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const gate = Promise.withResolvers<void>();
    let writes = 0;
    let voted = false;
    const post = {
      id: "thread",
      author: "river",
      title: "Native reply focus",
      body: "A synthetic public discussion.\n\n".repeat(12),
      type: "Discussion",
      context: "",
      channels: [],
      createdAt: 0,
      editedAt: null,
      solved: false,
      closesAt: null,
      score: 3,
      vote: 0,
      replies: 1,
      saved: false,
      muted: false,
      reactions: [],
      poll: [],
    };
    await page.route("**/api/v1/**", async (route) => {
      const path = new URL(route.request().url()).pathname.slice(7);
      if (path === "/me")
        return route.fulfill({
          json: {
            account: {
              id: "mobile-audit",
              username: "mobile-audit",
              bio: "",
              feedEnabled: true,
            },
          },
        });
      if (path === "/status")
        return route.fulfill({ json: { previewData: false } });
      if (path === "/channels")
        return route.fulfill({ json: { channels: [] } });
      if (path === "/posts/thread") return route.fulfill({ json: { post } });
      if (path === "/posts/thread/replies")
        return route.fulfill({
          json: {
            replies: [
              {
                id: "other",
                parent: null,
                author: "river",
                authorKind: "named",
                canManage: false,
                body: "Synthetic reply",
                createdAt: 0,
                editedAt: null,
                interactions: {
                  score: voted ? 1 : 0,
                  vote: voted ? 1 : 0,
                  reactions: [],
                },
              },
            ],
            next: false,
          },
        });
      if (path === "/posts/thread/replies/other/vote") {
        writes++;
        await gate.promise;
        voted = true;
        return route.fulfill({ json: { ok: true } });
      }
      throw Error("Unexpected reply focus fixture request " + path);
    });
    await page.goto("/p/thread");
    const draft = page.getByRole("textbox", { name: "Your reply" });
    await draft.fill("Separate unsent reply");
    const up = page
      .locator("#reply-other")
      .getByRole("button", { name: "Upvote reply" });
    let box = (await up.boundingBox())!;
    await page.mouse.move(width / 2, height / 2);
    await page.mouse.wheel(0, box.y + box.height / 2 - (height - 30));
    await page.waitForTimeout(250);
    box = (await up.boundingBox())!;
    expect(box.y + box.height / 2).toBeGreaterThan(height - 59);
    try {
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await expect(up).toHaveAttribute("aria-disabled", "true");
      await expect(up).toBeFocused();
      await expect
        .poll(() =>
          up.evaluate(
            (n) =>
              n.getBoundingClientRect().bottom -
              document
                .querySelector(".bottom-navigation")!
                .getBoundingClientRect().top,
          ),
        )
        .toBeLessThanOrEqual(0);
      expect(writes).toBe(1);
      await expect(draft).toHaveValue("Separate unsent reply");
      gate.resolve();
      await expect(up).toHaveAttribute("aria-pressed", "true");
      await expect(up).toBeFocused();
      await expect
        .poll(() =>
          up.evaluate(
            (n) =>
              n.getBoundingClientRect().bottom -
              document
                .querySelector(".bottom-navigation")!
                .getBoundingClientRect().top,
          ),
        )
        .toBeLessThanOrEqual(0);
    } finally {
      gate.resolve();
    }
  });

test("native label activation preserves the checkbox default action and visibility", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 420 });
  await fixture(page);
  await page
    .getByRole("textbox", { name: "Bio", exact: true })
    .fill("Retained draft");
  const music = page.getByRole("checkbox", { name: "Music", exact: true });
  let box = (await music.boundingBox())!;
  await page.mouse.move(160, 210);
  await page.mouse.wheel(0, box.y + box.height / 2 - 390);
  await page.waitForTimeout(250);
  box = (await music.boundingBox())!;
  // Text to the right of the input hits its associated native label, not the input.
  await page.touchscreen.tap(box.x + box.width + 25, box.y + box.height / 2);
  await expect(music).toBeChecked();
  await expect
    .poll(() =>
      page
        .locator(".bottom-navigation")
        .evaluate((n) => (n as HTMLElement).style.visibility),
    )
    .toBe("");
});
