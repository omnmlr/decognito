import { expect, test } from "@playwright/test";

test("a paused registration route explains the pause and keeps sign-in available", async ({
  page,
}) => {
  await page.route("**/api/v1/status", (route) =>
    route.fulfill({
      json: {
        registrationOpen: false,
        anonymousPublishing: true,
        previewData: false,
      },
    }),
  );
  await page.goto("/join");
  await expect(
    page.getByRole("heading", {
      name: "New registrations are closed right now.",
    }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue" })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Browse discussions" }),
  ).toHaveAttribute("href", "/discussions");
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
});

for (const state of ["open", "closed", "unknown"] as const) {
  test(`landing gives visitors the right entry points when registration is ${state}`, async ({
    page,
  }) => {
    await page.route("**/api/v1/status", (route) =>
      route.fulfill({
        json: {
          ...(state === "unknown"
            ? {}
            : { registrationOpen: state === "open" }),
          previewData: false,
        },
      }),
    );

    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: /who are you/i }),
    ).toBeVisible();
    const join = page.getByRole("link", { name: "Go decognito" });
    const browse = page.getByRole("link", { name: "Browse discussions" });
    const closeNote = page.getByText("New registrations are closed right now.");
    await expect(
      page.getByRole("link", { name: "Sign in", exact: true }),
    ).toBeVisible();
    if (state === "closed") {
      await expect(closeNote).toBeVisible();
      await expect(join).toHaveCount(0);
      await browse.click();
      await expect(page).toHaveURL(/\/discussions$/);
    } else {
      await expect(closeNote).toHaveCount(0);
      await expect(join).toHaveAttribute("href", "/join");
      await expect(browse).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: "Public discussions" }),
      ).toHaveAttribute("href", "/discussions");
    }
  });
}

test("a late closed status updates the keyboard-focused landing action in place", async ({
  page,
}) => {
  let resolveStatus!: () => void;
  const statusMayArrive = new Promise<void>((resolve) => {
    resolveStatus = resolve;
  });
  await page.route("**/api/v1/status", async (route) => {
    await statusMayArrive;
    await route.fulfill({
      json: { registrationOpen: false, previewData: false },
    });
  });

  try {
    await page.goto("/");
    const initialAction = page.getByRole("link", { name: "Go decognito" });
    await initialAction.focus();
    await expect(initialAction).toBeFocused();
    resolveStatus();
    const finalAction = page.getByRole("link", { name: "Browse discussions" });
    await expect(finalAction).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/discussions$/);
  } finally {
    resolveStatus();
  }
});
