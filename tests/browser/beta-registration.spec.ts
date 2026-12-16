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
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
});
