import { expect, test, type Page } from "@playwright/test";
import type { Account, Session } from "../../src/model";

const account: Account = {
  id: "sessions-fixture",
  username: "session-reader",
  bio: "A saved bio",
  feedEnabled: true,
};
const sessions: Session[] = [
  { id: "current-fixture", current: true, createdAt: 1000, expiresAt: 2000 },
  { id: "other-fixture", current: false, createdAt: 1000, expiresAt: 2000 },
];

async function viewer(page: Page) {
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/me") return route.fulfill({ json: { account } });
    if (path === "/api/v1/status")
      return route.fulfill({ json: { previewData: false } });
    if (path === "/api/v1/channels")
      return route.fulfill({ json: { channels: [] } });
    return route.fulfill({
      status: 404,
      json: { error: "Unexpected fixture request" },
    });
  });
}

test("sessions show a scoped failure and retry without losing the bio draft", async ({
  page,
}) => {
  await viewer(page);
  const first = Promise.withResolvers<void>();
  const next = Promise.withResolvers<void>();
  let requests = 0;
  await page.route("**/api/v1/me/sessions", async (route) => {
    requests++;
    if (requests === 1) {
      await first.promise;
      return route.fulfill({ status: 503, json: { error: "Unavailable" } });
    }
    await next.promise;
    return route.fulfill({ json: { sessions } });
  });
  await page.goto("/settings");
  const section = page.getByRole("region", { name: "Active sessions" });
  const bio = page.getByRole("textbox", { name: "Bio" });
  const retry = section.getByRole("button", { name: "Try again" });
  const empty = section.getByText("No active sessions to show.");
  await expect(section.getByRole("status")).toHaveText(
    "Loading active sessions…",
  );
  await expect(empty).toHaveCount(0);
  await bio.fill("A bio I have not saved");
  first.resolve();
  await expect(section.getByRole("alert")).toHaveText(
    "Couldn’t load your active sessions.",
  );
  await expect(empty).toHaveCount(0);
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(retry).toBeDisabled();
  await expect(retry).toBeFocused();
  await expect(section.getByRole("status")).toHaveText(
    "Loading active sessions…",
  );
  await page.keyboard.press("Enter");
  await expect.poll(() => requests).toBe(2);
  next.resolve();
  await expect(section.getByText("This session")).toBeVisible();
  await expect(section.getByText("Another session")).toBeVisible();
  await expect(section.getByRole("heading")).toBeFocused();
  await expect(section.getByRole("alert")).toHaveCount(0);
  await expect(bio).toHaveValue("A bio I have not saved");
  await expect(page).toHaveURL(/\/settings$/);
});

test("a successful empty retry does not steal focus from another setting", async ({
  page,
}) => {
  await viewer(page);
  const next = Promise.withResolvers<void>();
  let requests = 0;
  await page.route("**/api/v1/me/sessions", async (route) => {
    if (++requests === 1)
      return route.fulfill({ status: 503, json: { error: "Unavailable" } });
    await next.promise;
    return route.fulfill({ json: { sessions: [] } });
  });
  await page.goto("/settings");
  const section = page.getByRole("region", { name: "Active sessions" });
  const retry = section.getByRole("button", { name: "Try again" });
  await retry.click();
  await expect(section.getByRole("status")).toBeVisible();
  const theme = page.getByRole("combobox", { name: "Theme" });
  await theme.focus();
  next.resolve();
  await expect(section.getByText("No active sessions to show.")).toBeVisible();
  await expect(theme).toBeFocused();
  await expect(retry).toHaveCount(0);
});

test("a failed refresh does not say a successful revocation failed", async ({
  page,
}) => {
  await viewer(page);
  let reads = 0;
  let revoked = false;
  await page.route("**/api/v1/me/sessions", (route) => {
    reads++;
    if (reads === 2)
      return route.fulfill({ status: 503, json: { error: "Unavailable" } });
    return route.fulfill({
      json: { sessions: revoked ? sessions.slice(0, 1) : sessions },
    });
  });
  await page.route("**/api/v1/me/sessions/other-fixture", (route) => {
    expect(route.request().method()).toBe("DELETE");
    revoked = true;
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/settings");
  const section = page.getByRole("region", { name: "Active sessions" });
  const other = section.getByText("Another session");
  await expect(other).toBeVisible();
  await section
    .locator(".session-row")
    .filter({ hasText: "Another session" })
    .getByRole("button", { name: "Revoke" })
    .click();
  await expect(
    page.getByText("Session revoked.", { exact: true }),
  ).toBeVisible();
  await expect(section.getByRole("alert")).toHaveText(
    "Couldn’t load your active sessions.",
  );
  await expect(section.getByText("No active sessions to show.")).toHaveCount(0);
  await section.getByRole("button", { name: "Try again" }).click();
  await expect(section.getByText("This session")).toBeVisible();
  await expect(other).toHaveCount(0);
  await expect(
    page.getByText("Session revoked.", { exact: true }),
  ).toBeVisible();
});
