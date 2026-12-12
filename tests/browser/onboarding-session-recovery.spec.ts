import { expect, test, type Page } from "@playwright/test";

const account = {
  id: "session-fern",
  username: "fern-reader",
  bio: "A bio I want to keep",
  feedEnabled: true,
};
const passphrase = "rivulet ember across the bridge";

async function submitRegistration(page: Page, fromLanding = false) {
  if (fromLanding) {
    await page.goto("/");
    await page.getByRole("link", { name: "Go decognito", exact: true }).click();
  } else await page.goto("/join");
  await page.getByRole("checkbox", { name: /18 or older/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page
    .getByRole("textbox", { name: "Username", exact: true })
    .fill(account.username);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Create a password").fill(passphrase);
  await page.getByRole("checkbox", { name: /saved my password/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Confirm your password").fill(passphrase);
  await page.getByRole("checkbox", { name: /username is permanent/ }).check();
  await page
    .getByRole("button", { name: "Create identity", exact: true })
    .click();
}

for (const kind of [
  "existing session",
  "lost registration response",
  "different session",
] as const) {
  test(`registration recovery: ${kind} is not proof of a newly created identity`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    let submitted = false;
    const writes: string[] = [];
    await page.route("**/api/v1/**", async (route) => {
      const path = new URL(route.request().url()).pathname.slice(7);
      if (route.request().method() !== "GET") {
        writes.push(path);
        expect(path).toBe("/auth/register");
        submitted = true;
        if (kind === "existing session")
          return route.fulfill({
            status: 409,
            json: { error: "Sign out before creating another identity." },
          });
        return route.abort("internetdisconnected");
      }
      if (path === "/me") {
        const recovered =
          kind === "different session"
            ? { ...account, id: "other", username: "different-reader" }
            : account;
        return route.fulfill({
          json: {
            account:
              submitted || kind === "existing session" ? recovered : null,
          },
        });
      }
      if (path === "/status")
        return route.fulfill({ json: { previewData: false } });
      if (path === "/channels")
        return route.fulfill({ json: { channels: [] } });
      if (path === "/posts")
        return route.fulfill({ json: { posts: [], next: false } });
      throw Error("Unexpected request: " + path);
    });
    await submitRegistration(page);
    if (kind === "different session") {
      await expect(page).toHaveURL(/\/join$/);
      await expect(page.getByRole("alert")).toContainText(
        "couldn’t confirm whether your identity was created",
      );
      await expect(
        page.getByRole("link", { name: "Try signing in" }),
      ).toBeVisible();
      const confirm = page.getByLabel("Confirm your password");
      await expect(confirm).toHaveValue(passphrase);
      await confirm.fill("editing after a lost response");
      await expect(page.getByRole("alert")).toContainText(
        "couldn’t confirm whether your identity was created",
      );
      await expect(
        page.getByRole("button", { name: "Retry creating identity" }),
      ).toBeVisible();
    } else {
      await expect(page).toHaveURL(/\/$/);
      await expect(
        page
          .getByRole("status")
          .filter({ hasText: "You’re in, @fern-reader." }),
      ).toBeVisible();
      await expect(page.getByLabel("Profile and settings")).toBeVisible();
    }
    await expect(
      page.getByRole("heading", { name: /^Your (profile|interests)$/ }),
    ).toHaveCount(0);
    expect(writes).toEqual(["/auth/register"]);
  });
}

test("a matched registration recovery cannot take over a route the visitor chose while waiting", async ({
  page,
}) => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let submitted = false;
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.slice(7);
    if (path === "/auth/register") {
      submitted = true;
      return route.abort("internetdisconnected");
    }
    if (path === "/me") {
      if (submitted) {
        started.resolve();
        await release.promise;
        return route.fulfill({ json: { account } });
      }
      return route.fulfill({ json: { account: null } });
    }
    if (path === "/status")
      return route.fulfill({ json: { previewData: false } });
    if (path === "/channels") return route.fulfill({ json: { channels: [] } });
    if (path === "/posts")
      return route.fulfill({ json: { posts: [], next: false } });
    throw Error("Unexpected request: " + path);
  });
  try {
    await submitRegistration(page, true);
    await started.promise;
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await page
      .getByRole("link", { name: "Support us", exact: true })
      .first()
      .click();
    await expect(page).toHaveURL(/\/support$/);
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toBeFocused();
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/api/v1/me"),
    );
    release.resolve();
    await response;
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(page).toHaveURL(/\/support$/);
    await expect(heading).toBeFocused();
    await expect(page.getByLabel("Profile and settings")).toHaveCount(0);
  } finally {
    release.resolve();
  }
});
