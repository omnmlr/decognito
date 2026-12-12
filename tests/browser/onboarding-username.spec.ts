import { expect, test, type Page } from "@playwright/test";

async function chooseName(page: Page) {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  await page.getByRole("link", { name: "Go decognito" }).press("Enter");
  await page.getByRole("checkbox", { name: /18 or older/ }).press("Space");
  await page.getByRole("button", { name: "Continue" }).press("Enter");
  return page.getByRole("textbox", { name: "Username", exact: true });
}

test("correcting a rejected username clears its alert, not current validation", async ({
  page,
}) => {
  const name = await chooseName(page);
  const alert = page.getByRole("alert");
  const status = page.locator("#join-name-status");
  await name.fill("Nobody");
  await name.press("Enter");
  await expect(alert).toBeFocused();
  await expect(alert).toContainText("reserved");
  await name.fill("two--hyphens");
  await expect(alert).toHaveCount(0);
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(status).toContainText("single hyphens");
  await name.press("Enter");
  await expect(alert).toContainText("single hyphens");
  await name.fill("reed-garden");
  await expect(alert).toHaveCount(0);
  await expect(name).toHaveAttribute("aria-invalid", "false");
  await expect(status).toContainText("check availability");
});

test("permanence confirmation follows the canonical username through edits and retry", async ({
  page,
}) => {
  const name = await chooseName(page);
  const back = page.getByRole("button", { name: "Previous step" });
  const next = page.getByRole("button", { name: "Continue" });
  const permanence = page.getByRole("checkbox", {
    name: /username is permanent/,
  });
  const create = page.getByRole("button", {
    name: "Create identity",
    exact: true,
  });
  const passphrase = "sparrow crossing above a slow river";
  const release = Promise.withResolvers<void>();
  let writes = 0;
  await page.route("**/api/v1/auth/register", async (route) => {
    writes++;
    await release.promise;
    await route.abort("internetdisconnected");
  });
  await name.fill("reed-garden");
  await name.press("Enter");
  await page.getByLabel("Create a password").fill(passphrase);
  await page
    .getByRole("checkbox", { name: /saved my password/ })
    .press("Space");
  await next.press("Enter");
  await page.getByLabel("Confirm your password").fill(passphrase);
  await permanence.press("Space");

  async function revise(value: string) {
    await back.press("Enter");
    await back.press("Enter");
    await name.fill(value);
    await name.press("Enter");
    await next.press("Enter");
    await expect(
      page.getByRole("heading", { name: "@" + value.toLowerCase() }),
    ).toBeVisible();
  }
  await revise("REED-Garden");
  await expect(permanence).toBeChecked();
  await revise("Reed-River");
  await expect(permanence).not.toBeChecked();
  await create.press("Enter");
  await expect(permanence).toBeFocused();
  expect(writes).toBe(0);
  try {
    await permanence.press("Space");
    await create.press("Enter");
    await expect.poll(() => writes).toBe(1);
    await expect(back).toBeDisabled();
  } finally {
    release.resolve();
  }
  await expect(page.getByRole("alert")).toContainText("couldn’t confirm");
  await revise("REED-RIVER");
  await expect(permanence).toBeChecked();
  await expect(
    page.getByRole("button", { name: "Retry creating identity" }),
  ).toBeVisible();
  await revise("Reed-Branch");
  await expect(permanence).not.toBeChecked();
  await expect(create).toBeVisible();
  expect(writes).toBe(1);
});

test("a maximum-width username and its permanence label fit the confirmation step", async ({
  page,
}) => {
  const name = await chooseName(page);
  const username = "w".repeat(24);
  await name.fill(username);
  await name.press("Enter");
  await page
    .getByLabel("Create a password")
    .fill("sparrow crossing above a slow river");
  await page
    .getByRole("checkbox", { name: /saved my password/ })
    .press("Space");
  await page.getByRole("button", { name: "Continue" }).press("Enter");

  const identity = page.getByRole("heading", {
    name: "@" + username,
    exact: true,
  });
  const permanence = page.getByRole("checkbox", {
    name: /username is permanent/,
  });
  const label = page.locator("label").filter({ has: permanence });
  await expect(identity).toHaveText("@" + username);
  await page.evaluate(() => document.fonts.ready);
  for (const [width, fontSize] of [
    [320, 16],
    [390, 16],
    [1280, 16],
    [320, 32],
  ] as const) {
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size + "px";
    }, fontSize);
    await page.setViewportSize({ width, height: 640 });
    for (const target of [identity, label]) {
      await expect(target).toBeVisible();
      const overflow = await target.evaluate((node) => {
        const form = node.closest("form")!.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(node);
        const rect = text.getBoundingClientRect();
        return Math.max(form.left - rect.left, rect.right - form.right);
      });
      expect.soft(overflow, `${target} at ${width}px`).toBeLessThanOrEqual(1);
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
  await expect(permanence).not.toBeChecked();
});

test("keyboard arrival marks the step, then mismatch leads back to the field without losing consent", async ({
  page,
}) => {
  const username = await chooseName(page);
  const phrase = "sparrow crossing above a slow river";
  let writes = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/auth/register")) writes++;
  });
  await username.fill("reed-garden");
  await username.press("Enter");
  await page.getByLabel("Create a password").fill(phrase);
  await page
    .getByRole("checkbox", { name: /saved my password/ })
    .press("Space");
  await page.getByRole("button", { name: "Continue" }).press("Enter");
  const heading = page.getByRole("heading", { name: "Once more." });
  await expect(heading).toBeFocused();
  await expect(heading).toHaveCSS("outline-style", "none");
  expect(
    await heading.evaluate((node) => {
      const cue = getComputedStyle(node, "::before");
      return (
        cue.content !== "none" &&
        cue.borderBottomStyle === "solid" &&
        parseFloat(cue.borderBottomWidth) >= 2 &&
        parseFloat(cue.width) > 0
      );
    }),
  ).toBe(true);
  const confirm = page.getByLabel("Confirm your password");
  await page.keyboard.press("Tab");
  await expect(confirm).toBeFocused();
  await expect(page.locator(".auth-entry")).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Tab");
  const reveal = page.getByRole("button", {
    name: "Show password confirmation",
  });
  await expect(reveal).toBeFocused();
  await expect(reveal).toHaveCSS("outline-style", "solid");
  await expect(page.locator(".auth-entry")).toHaveCSS("outline-style", "none");
  await confirm.fill("incorrect");
  const consent = page.getByRole("checkbox", { name: /username is permanent/ });
  await consent.press("Space");
  await page
    .getByRole("button", { name: "Create identity", exact: true })
    .press("Enter");
  const alert = page.getByRole("alert");
  await expect(alert).toBeFocused();
  await expect(confirm).toHaveAccessibleDescription(
    "The passwords don’t match.",
  );
  await page.keyboard.press("Tab");
  await expect(confirm).toBeFocused();
  await confirm.fill(phrase);
  await expect(alert).toHaveCount(0);
  await expect(confirm).toHaveAttribute("aria-invalid", "false");
  await expect(consent).toBeChecked();
  expect(writes).toBe(0);
});

test("switching long steps brings Back and the focused heading into view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  await page.getByRole("link", { name: "Go decognito" }).press("Enter");
  const next = page.getByRole("button", { name: "Continue", exact: true });
  const heading = page.getByRole("heading", { level: 1 });
  async function advance() {
    await next.scrollIntoViewIfNeeded();
    await next.press("Enter");
  }
  async function arrival(name: RegExp) {
    await expect(heading).toHaveText(name);
    await expect(heading).toBeFocused();
    await expect(page.locator(".auth-top button")).toBeInViewport({
      ratio: 0.99,
    });
    await expect(heading).toBeInViewport({ ratio: 0.99 });
  }
  await page.getByRole("checkbox", { name: /18 or older/ }).press("Space");
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(0);
  await advance();
  await arrival(/Who are you/);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "32px";
  });
  await page
    .getByRole("textbox", { name: "Username", exact: true })
    .fill("reed-garden");
  await advance();
  await arrival(/Got a pen/);
  await page
    .getByLabel("Create a password")
    .fill("sparrow crossing above a slow river");
  await page
    .getByRole("checkbox", { name: /saved my password/ })
    .press("Space");
  await advance();
  await arrival(/Once more/);
  await page.getByLabel("Confirm your password").fill("not the same");
  await page
    .getByRole("checkbox", { name: /username is permanent/ })
    .press("Space");
  const submit = page.getByRole("button", {
    name: "Create identity",
    exact: true,
  });
  await submit.scrollIntoViewIfNeeded();
  await submit.press("Enter");
  const mismatch = page.getByRole("alert");
  await expect(mismatch).toBeFocused();
  await expect(mismatch).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Confirm your password")).toBeFocused();
  await page.getByRole("button", { name: "Previous step" }).press("Enter");
  await arrival(/Got a pen/);
});
