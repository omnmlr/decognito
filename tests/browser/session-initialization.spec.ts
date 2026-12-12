import { expect, test } from "@playwright/test";

const viewer = {
  id: "session-review-viewer",
  username: "session-review-viewer",
  bio: "",
  feedEnabled: true,
};

for (const mode of ["fails", "is delayed"] as const) {
  test(`a confirmed session is usable when optional status ${mode}`, async ({
    page,
  }) => {
    const release = Promise.withResolvers<void>();
    await page.route("**/api/v1/me", (route) =>
      route.fulfill({ json: { account: viewer } }),
    );
    await page.route("**/api/v1/status", async (route) => {
      if (mode === "is delayed") await release.promise;
      await route.fulfill({
        status: 503,
        json: { error: "Status unavailable" },
      });
    });
    try {
      await page.goto("/");
      await expect(
        page.locator('summary[aria-label="Profile and settings"]'),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: /Who are you/ }),
      ).toHaveCount(0);
      await expect(page.locator(".cog-lockup")).toHaveCount(0);
      await page.locator('summary[aria-label="Profile and settings"]').click();
      await page.getByRole("link", { name: "Settings", exact: true }).click();
      await expect(page).toHaveURL(/\/settings$/);
      await expect(
        page.getByRole("heading", { name: "Preferences", exact: true }),
      ).toBeVisible();
    } finally {
      release.resolve();
    }
  });
}

test("a failed session check stays unconfirmed and can be retried", async ({
  page,
}) => {
  const requested: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/brand/cog-")) requested.push(request.url());
  });
  await page.route("**/api/v1/status", (route) =>
    route.fulfill({ json: { previewData: false } }),
  );
  let attempts = 0;
  await page.route("**/api/v1/me", (route) => {
    attempts++;
    return attempts === 1
      ? route.fulfill({
          status: 503,
          json: { error: "Session temporarily unavailable" },
        })
      : route.fulfill({ json: { account: viewer } });
  });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Couldn’t confirm your session." }),
  ).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText(
    "Session temporarily unavailable",
  );
  await expect(page.locator(".cog-lockup")).toHaveCount(0);
  expect(requested).toEqual([]);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.locator('summary[aria-label="Profile and settings"]'),
  ).toBeVisible();
  expect(attempts).toBe(2);
  expect(requested).toEqual([]);
});

test("optional status failure does not prevent confirmed signed-out landing", async ({
  page,
}) => {
  await page.route("**/api/v1/status", (route) =>
    route.fulfill({ status: 503, json: { error: "Status unavailable" } }),
  );
  await page.route("**/api/v1/me", (route) =>
    route.fulfill({ json: { account: null } }),
  );
  await page.goto("/");
  await expect(page.locator(".cog-asset")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Go decognito" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a delayed initial guest result cannot replace a later explicit sign-in", async ({
  page,
}) => {
  const release = Promise.withResolvers<void>();
  const firstStarted = Promise.withResolvers<void>();
  let meCalls = 0;
  await page.route("**/api/v1/me", async (route) => {
    if (++meCalls === 1) {
      firstStarted.resolve();
      await release.promise;
      await route.fulfill({ json: { account: null } });
    } else {
      await route.fulfill({ json: { account: viewer } });
    }
  });
  await page.route("**/api/v1/auth/login", (route) =>
    route.fulfill({ json: { ok: true } }),
  );
  try {
    await page.goto("/sign-in");
    await firstStarted.promise;
    await page
      .getByRole("textbox", { name: "Username", exact: true })
      .fill(viewer.username);
    await page
      .getByLabel("Password", { exact: true })
      .fill("test-only-long-passphrase");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(
      page.locator('summary[aria-label="Profile and settings"]'),
    ).toBeVisible();
    const staleResponse = page.waitForResponse((response) =>
      response.url().endsWith("/api/v1/me"),
    );
    release.resolve();
    await staleResponse;
    await expect(
      page.locator('summary[aria-label="Profile and settings"]'),
    ).toBeVisible();
    await expect(page.locator(".cog-lockup")).toHaveCount(0);
  } finally {
    release.resolve();
  }
});

test("an initial session error preserves an active sign-in form", async ({
  page,
}) => {
  const release = Promise.withResolvers<void>();
  let meCalls = 0;
  await page.route("**/api/v1/me", async (route) => {
    if (++meCalls === 1) {
      await release.promise;
      await route.fulfill({
        status: 503,
        json: { error: "Session temporarily unavailable" },
      });
    } else {
      await route.fulfill({ json: { account: viewer } });
    }
  });
  await page.route("**/api/v1/auth/login", (route) =>
    route.fulfill({ json: { ok: true } }),
  );
  try {
    await page.goto("/sign-in");
    const username = page.getByRole("textbox", {
      name: "Username",
      exact: true,
    });
    const password = page.getByLabel("Password", { exact: true });
    await username.fill(viewer.username);
    await password.fill("test-only-long-passphrase");
    const failure = page.waitForResponse((response) =>
      response.url().endsWith("/api/v1/me"),
    );
    release.resolve();
    await failure;
    await expect(username).toHaveValue(viewer.username);
    await expect(password).toHaveValue("test-only-long-passphrase");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(
      page.locator('summary[aria-label="Profile and settings"]'),
    ).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally {
    release.resolve();
  }
});

for (const account of [viewer, null]) {
  const state = account ? "member" : "guest";
  test(`public navigation stays usable without assuming a delayed ${state} session`, async ({
    page,
  }) => {
    const release = Promise.withResolvers<void>();
    await page.route("**/api/v1/me", async (route) => {
      await release.promise;
      await route.fulfill({ json: { account } });
    });
    const signIn = page.getByRole("link", { name: "Sign in", exact: true });
    const menu = page.locator('summary[aria-label="Profile and settings"]');
    const compose = page.getByRole("button", { name: "New post" }).first();
    try {
      await page.goto("/");
      await expect(
        page.getByRole("status").filter({ hasText: "Checking your session" }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Go decognito" }),
      ).toHaveCount(0);
      await expect(signIn).toHaveCount(0);
      await page
        .getByRole("link", { name: "Public discussions" })
        .press("Enter");
      await expect(page).toHaveURL(/\/discussions$/);
      await expect(menu).toHaveCount(0);
      await expect(signIn).toHaveCount(0);
      await expect(compose).toBeDisabled();
      await page.getByRole("link", { name: "Search", exact: true }).focus();
      await page.keyboard.press("Tab");
      await expect(compose).not.toBeFocused();
    } finally {
      release.resolve();
    }

    await expect(account ? menu : signIn).toBeVisible();
    await expect(compose).toBeEnabled();
    await compose.press("Enter");
    if (account) {
      await expect(
        page.getByRole("dialog", { name: "New post" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
    } else {
      await expect(page).toHaveURL(/\/sign-in$/);
      await page.goBack();
    }
    await expect(page).toHaveURL(/\/discussions$/);
    await expect(compose).toBeEnabled();
  });
}
