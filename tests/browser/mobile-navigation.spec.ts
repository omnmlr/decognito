import { test, expect, type Page } from "@playwright/test";
test.use({ hasTouch: true });
async function fixture(page: Page) {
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
          channels: ["art", "music"].map((slug) => ({
            slug,
            name: slug === "art" ? "Art" : "Music",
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

test("native scroll and touch at the lower screen edge do not activate navigation", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await fixture(page);
  await page
    .getByRole("textbox", { name: "Bio", exact: true })
    .fill("Independent unsaved bio");
  const music = page.getByRole("checkbox", { name: "Music", exact: true });
  const before = (await music.boundingBox())!;
  await page.mouse.move(160, 350);
  await page.mouse.wheel(0, before.y + before.height / 2 - 768);
  await page.waitForTimeout(250);
  const box = (await music.boundingBox())!;
  await page.screenshot({ path: info.outputPath("before-native-touch.png") });
  console.log(JSON.stringify({ music: box, body: await geometry(page) }));
  expect(box.y + box.height / 2).toBeGreaterThan(741);
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  console.log(
    JSON.stringify({
      postTap: await geometry(page),
      url: page.url(),
      checked: await music.isChecked(),
    }),
  );
  await page.screenshot({ path: info.outputPath("after-native-touch.png") });
  await expect(music).toBeChecked();
  expect(new URL(page.url()).pathname).toBe("/settings");
  const after = await geometry(page);
  console.log(JSON.stringify({ after }));
  await page.screenshot({ path: info.outputPath("after-native-touch.png") });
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
