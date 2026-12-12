import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { emojis } from "../../src/model";

test.use({ hasTouch: true });
async function discussion(page: Page, initial: number, chips = 0, score = 3) {
  let count = initial;
  const bodies: string[] = [];
  const releases: (() => void)[] = [];
  const base = {
    id: "thread",
    author: "river",
    title: "Reply count layout",
    body: "A synthetic public discussion.\n\n".repeat(12),
    type: "Discussion",
    context: "",
    channels: [],
    createdAt: 0,
    editedAt: null,
    solved: false,
    closesAt: null,
    score,
    vote: 0,
    saved: false,
    muted: false,
    reactions: emojis
      .slice(0, chips)
      .map((emoji, index) => ({ emoji, count: 1, active: index === 0 })),
    poll: [],
  };
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.slice(7);
    if (path === "/me")
      return route.fulfill({
        json: {
          account: {
            id: "count-reader",
            username: "count-reader",
            bio: "",
            feedEnabled: true,
          },
        },
      });
    if (path === "/status")
      return route.fulfill({ json: { previewData: false } });
    if (path === "/channels") return route.fulfill({ json: { channels: [] } });
    if (path === "/posts/thread")
      return route.fulfill({ json: { post: { ...base, replies: count } } });
    if (
      path === "/posts/thread/replies" &&
      route.request().method() === "POST"
    ) {
      bodies.push(route.request().postDataJSON().body);
      await new Promise<void>((resolve) => releases.push(resolve));
      count++;
      return route.fulfill({ status: 201, json: { id: randomUUID() } });
    }
    if (path === "/posts/thread/replies")
      return route.fulfill({
        json: {
          replies: Array.from({ length: Math.min(count, 15) }, (_, i) => ({
            id: `r${i}`,
            parent: null,
            author: i >= initial ? "count-reader" : "river",
            authorKind: "named",
            canManage: i >= initial,
            body:
              i >= initial
                ? bodies[i - initial]
                : "An existing synthetic reply.",
            createdAt: i,
            editedAt: null,
            interactions: { score: 0, vote: 0, reactions: [] },
          })),
          next: count > 15,
        },
      });
    throw new Error(`Unexpected reply count fixture request: ${path}`);
  });
  return {
    bodies,
    release: (index: number) => releases[index]?.(),
    cleanup: () => releases.forEach((release) => release()),
  };
}

for (const width of [280, 320, 390])
  for (const initial of [0, 9, 99, 999, 99999999999])
    test(`reply counts ${initial}→${initial === 0 ? "1→2" : String(initial + 1)} keep mobile actions stable at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 420 });
      const fixture = await discussion(page, initial);
      await page.goto("/p/thread");
      const counter = page.locator(".post-reply-count");
      const footer = page.locator(".post-card.full .post-actions");
      await expect(counter).toHaveAccessibleName(
        `${initial} ${initial === 1 ? "reply" : "replies"}`,
      );
      await expect(counter.locator(".reply-count-compact")).toHaveText(
        initial > 99 ? "99+" : String(initial),
      );
      const before = (await footer.boundingBox())!;
      const link = (await counter.boundingBox())!;
      expect(link.width).toBeGreaterThanOrEqual(44);
      expect(link.height).toBeGreaterThanOrEqual(44);
      if (width >= 320) expect(before.height).toBeLessThanOrEqual(46);
      const submit = page.getByRole("button", {
        name: "Post reply",
        exact: true,
      });
      const draft = page.getByRole("textbox", { name: "Your reply" });
      try {
        for (let index = 0; index < (initial === 0 ? 2 : 1); index++) {
          await draft.fill(`Submitted reply ${index + 1}`);
          let box = (await submit.boundingBox())!;
          await page.mouse.move(width / 2, 210);
          await page.mouse.wheel(0, box.y + box.height / 2 - 390);
          await page.waitForTimeout(200);
          box = (await submit.boundingBox())!;
          await page.touchscreen.tap(
            box.x + box.width / 2,
            box.y + box.height / 2,
          );
          await expect.poll(() => fixture.bodies.length).toBe(index + 1);
          await expect(submit).toBeFocused();
          await expect(submit).toHaveAttribute("aria-disabled", "true");
          await expect
            .poll(() =>
              submit.evaluate(
                (n) =>
                  n.getBoundingClientRect().bottom -
                  document
                    .querySelector(".bottom-navigation")!
                    .getBoundingClientRect().top,
              ),
            )
            .toBeLessThanOrEqual(0);
          fixture.release(index);
          const next = initial + index + 1;
          await expect(counter).toHaveAccessibleName(
            `${next} ${next === 1 ? "reply" : "replies"}`,
          );
          await expect(counter.locator(".reply-count-compact")).toHaveText(
            next > 99 ? "99+" : String(next),
          );
          await expect(draft).toHaveValue("");
          await expect(submit).toBeFocused();
          expect(
            Math.abs((await footer.boundingBox())!.height - before.height),
          ).toBeLessThan(1);
          await expect
            .poll(() =>
              submit.evaluate(
                (n) =>
                  n.getBoundingClientRect().bottom -
                  document
                    .querySelector(".bottom-navigation")!
                    .getBoundingClientRect().top,
              ),
            )
            .toBeLessThanOrEqual(0);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(width);
        }
      } finally {
        fixture.cleanup();
      }
    });

for (const width of [280, 320, 390, 1280])
  test(`long reply counts remain readable without overflow at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await discussion(page, 123456789012);
    await page.goto("/p/thread");
    const counter = page.locator(".post-reply-count");
    await expect(counter).toHaveAccessibleName("123456789012 replies");
    await expect(
      counter.locator(
        width < 800 ? ".reply-count-compact" : ".reply-count-exact",
      ),
    ).toBeVisible();
    await expect(
      counter.locator(
        width < 800 ? ".reply-count-compact" : ".reply-count-exact",
      ),
    ).toHaveText(width < 800 ? "99+" : "123456789012");
    await expect(counter).toHaveAttribute("href", "/p/thread#replies");
    const box = (await counter.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  });

for (const chips of [0, 4, 6])
  test(`post reaction picker stays by its trigger with ${chips} reactions`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await discussion(page, 0, chips);
    await page.goto("/p/thread");
    const row = page.getByRole("group", { name: "Reactions", exact: true });
    const trigger = row.getByLabel("Add reaction", { exact: true });
    const picker = row.locator(".emoji-picker");
    await trigger.press("Enter");
    await expect(picker.getByRole("button")).toHaveCount(emojis.length);
    await expect(picker).toBeVisible();
    for (const width of [390, 320, 430, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      const slot = (await row.boundingBox())!;
      const anchor = (await trigger.boundingBox())!;
      const panel = (await picker.boundingBox())!;
      expect(panel.x).toBeGreaterThanOrEqual(slot.x - 1);
      expect(panel.x + panel.width).toBeLessThanOrEqual(
        slot.x + slot.width + 1,
      );
      expect(panel.x).toBeLessThanOrEqual(anchor.x + 1);
      expect(panel.x + panel.width).toBeGreaterThanOrEqual(
        anchor.x + anchor.width - 1,
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
    }
    await page.keyboard.press("Tab");
    await expect(picker.getByRole("button").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    await expect(trigger).toBeFocused();

    await trigger.tap();
    await expect(picker).toBeVisible();
    const line = (await row.boundingBox())!;
    await page.touchscreen.tap(
      line.x + line.width - 4,
      line.y + line.height / 2,
    );
    await expect(picker).toBeHidden();
  });

test("selected post reactions keep a distinct edge in forced colors without shifting the row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await discussion(page, 0, 2);
  await page.goto("/p/thread");
  const row = page.getByRole("group", { name: "Reactions", exact: true });
  const chosen = row.getByRole("button", { pressed: true });
  const other = row.getByRole("button", { pressed: false });
  await expect(chosen).toHaveCSS("border-top-style", "solid");
  await page.evaluate(() => document.fonts.ready);
  const add = row.getByLabel("Add reaction", { exact: true });
  const before = await chosen.boundingBox();
  const otherBefore = await other.boundingBox();
  const addBefore = await add.boundingBox();
  await page.emulateMedia({ forcedColors: "active" });
  await expect(chosen).toHaveCSS("border-top-style", "double");
  await expect(other).toHaveCSS("border-top-style", "solid");
  expect(await chosen.boundingBox()).toEqual(before);
  expect(await other.boundingBox()).toEqual(otherBefore);
  expect(await add.boundingBox()).toEqual(addBefore);
  await chosen.focus();
  await expect(chosen).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Tab");
  await expect(other).toBeFocused();
  await expect(chosen).toHaveCSS("border-top-style", "double");
});

test("Discussion options stay readable when the vote score wraps the trigger", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await discussion(page, 0, 0, 100);
  await page.goto("/p/thread");

  const trigger = page.getByLabel("Discussion options", { exact: true });
  const mute = page.getByRole("button", { name: "Mute discussion" });
  const report = page.getByRole("button", { name: "Report post" });
  await trigger.press("Enter");
  await expect(report).toBeVisible();
  for (const width of [320, 280, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await trigger.evaluate((node) => node.scrollIntoView({ block: "center" }));
    const anchor = (await trigger.boundingBox())!;
    const row = (await page.locator(".post-actions").boundingBox())!;
    if (width >= 390) expect(row.height).toBeLessThanOrEqual(46);
    for (const option of [mute, report]) {
      const box = (await option.boundingBox())!;
      expect.soft(box.x, `${option} at ${width}px`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y).toBeGreaterThanOrEqual(anchor.y + anchor.height);
      expect(box.y + box.height).toBeLessThanOrEqual(844);
      expect(box.x).toBeLessThan(anchor.x + anchor.width);
      expect(box.x + box.width).toBeGreaterThan(anchor.x);
    }
  }

  await page.setViewportSize({ width: 320, height: 844 });
  await trigger.press("Tab");
  await expect(mute).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(report).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(report).toBeHidden();
  await expect(trigger).toBeFocused();

  await trigger.tap();
  await expect(report).toBeVisible();
  const anchor = (await trigger.boundingBox())!;
  await page.touchscreen.tap(260, anchor.y + anchor.height / 2);
  await expect(report).toBeHidden();
});

for (const width of [320, 1280])
  test(`Discussion options clear the bottom edge without scrolling the ${width}px viewport`, async ({
    page,
  }) => {
    await discussion(page, 9, 0, 99);
    await page.goto("/p/thread");
    const trigger = page.getByLabel("Discussion options", { exact: true });
    const mute = page.getByRole("button", { name: "Mute discussion" });
    const report = page.getByRole("button", { name: "Report post" });
    await expect(trigger).toBeVisible();
    await expect(page.locator(".reply").first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    await page.setViewportSize({ width, height: 600 });
    const edge = await trigger.evaluate(async (node) => {
      const bar = document.querySelector(".bottom-navigation");
      const edge = bar?.getBoundingClientRect().top || innerHeight;
      window.scrollBy(0, node.getBoundingClientRect().bottom - edge + 4);
      await new Promise(requestAnimationFrame);
      return edge;
    });
    const before = await page.evaluate(() => scrollY);
    const button = (await trigger.boundingBox())!;
    expect(Math.abs(button.y + button.height - edge + 4)).toBeLessThan(1);
    if (width === 320)
      await page.touchscreen.tap(
        button.x + button.width / 2,
        button.y + button.height / 2,
      );
    else await trigger.press("Enter");
    await expect(report).toBeVisible();
    const last = (await report.boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(
      (await trigger.boundingBox())!.y,
    );
    await expect(mute).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => scrollY)).toBe(before);

    // Scrolling the open trigger near the top should put its options below it.
    await trigger.evaluate((node) =>
      window.scrollBy(0, node.getBoundingClientRect().top - 12),
    );
    await expect(mute).toBeInViewport({ ratio: 1 });
    const anchor = (await trigger.boundingBox())!;
    expect((await mute.boundingBox())!.y).toBeGreaterThanOrEqual(
      anchor.y + anchor.height,
    );
    await expect(report).toBeInViewport({ ratio: 1 });
    if (width === 320)
      await page.touchscreen.tap(
        anchor.x + anchor.width / 2,
        anchor.y + anchor.height / 2,
      );
    else {
      await page.keyboard.press("Tab");
      await expect(mute).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    }
    await expect(report).toBeHidden();
  });
