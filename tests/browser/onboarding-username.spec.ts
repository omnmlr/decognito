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
    name: "Go decognito",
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
  for (const width of [320, 390, 1280]) {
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
