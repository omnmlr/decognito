import { expect, test, type Page } from "@playwright/test";

const owner = {
  id: "first-run",
  username: "paper-loft",
  bio: "",
  feedEnabled: true,
};
const other = {
  ...owner,
  id: "different-owner",
  username: "other-reader",
  bio: "Not this profile",
};
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const bio = (page: Page) =>
  page.getByRole("textbox", { name: "Bio", exact: true });

async function signup(page: Page, noCatalog = false) {
  // A small synthetic catalog lets the tests hold or lose individual receipts.
  // The complete mobile onboarding test also uses the real, packaged API.
  const state = {
    viewer: null as typeof owner | null,
    offline: false,
    noCatalog,
    loseBio: false,
    loseArt: false,
    rejectMusic: false,
    writes: [] as string[],
    interests: new Set(["science"]),
  };
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(7);
    const json = (payload: unknown) => route.fulfill({ json: payload });
    if (request.method() !== "GET") state.writes.push(path);
    if (path === "/auth/register") {
      state.viewer = { ...owner };
      return route.fulfill({ status: 201, json: { account: state.viewer } });
    }
    if (path === "/me") {
      if (state.offline) return route.abort();
      if (request.method() === "PUT") {
        expect(request.postDataJSON()).toEqual({ bio: "I bind books." });
        state.viewer = { ...owner, bio: "I bind books." };
        if (state.loseBio) return route.abort();
      }
      return json({ account: state.viewer });
    }
    if (path === "/status") return json({ previewData: false });
    if (path === "/channels")
      return json({
        channels: state.noCatalog
          ? []
          : ["Art", "Music", "Science"].map((name) => ({
              name,
              slug: name.toLowerCase(),
              subscribed:
                Boolean(state.viewer) &&
                state.interests.has(name.toLowerCase()),
            })),
      });
    if (path === "/channels/art" || path === "/channels/music") {
      expect(request.method()).toBe("PUT");
      expect(request.postDataJSON()).toEqual({ subscribed: true });
      if (path === "/channels/music" && state.rejectMusic)
        return route.fulfill({ status: 503, json: { error: "Unavailable" } });
      state.interests.add(path.slice(10));
      if (path === "/channels/art" && state.loseArt) return route.abort();
      return json({ ok: true });
    }
    if (path === "/me/interests" && request.method() === "GET")
      return json({ interests: [...state.interests] });
    if (path === "/posts") return json({ posts: [], next: false });
    if (path === "/people") return json({ people: [] });
    throw Error("Unexpected onboarding request: " + path);
  });
  await page.goto("/");
  await page.getByRole("link", { name: "Go decognito" }).press("Enter");
  await page.evaluate(() =>
    history.replaceState({ ...history.state, retained: 42 }, ""),
  );
  await page.getByRole("checkbox", { name: /18 or older/ }).check();
  const next = button(page, "Continue");
  await next.click();
  await page.getByLabel("Username", { exact: true }).fill(owner.username);
  await next.click();
  const passphrase = "an invented passphrase for first run";
  await page.getByLabel("Create a password").fill(passphrase);
  await page.getByRole("checkbox", { name: /saved my password/ }).check();
  await next.click();
  await page.getByLabel("Confirm your password").fill(passphrase);
  await page.getByRole("checkbox", { name: /username is permanent/ }).check();
  await button(page, "Create identity").press("Enter");
  await expect(
    page.getByRole("heading", { name: "Your profile" }),
  ).toBeFocused();
  await expect(page.getByText("Step 4 of 5")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "@" + owner.username }),
  ).toBeVisible();
  await expect(button(page, "Continue to Home")).toHaveCount(0);
  return state;
}

test("optional details stay local on Skip and Back never returns to password", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const state = await signup(page);
  await page.keyboard.press("Tab");
  await expect(bio(page)).toBeFocused();
  await bio(page).fill("Keep as a draft");
  await button(page, "Skip for now").press("Enter");
  await expect(page.getByText("Step 5 of 5")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Your interests" }),
  ).toBeFocused();
  await button(page, "Art").press("Space");
  await button(page, "Back to profile").press("Enter");
  await expect(bio(page)).toHaveValue("Keep as a draft");
  await expect(button(page, "Previous step")).toHaveCount(0);
  await bio(page).fill("");
  await button(page, "Continue").press("Enter");
  await expect(button(page, "Art")).toHaveAttribute("aria-pressed", "true");
  await button(page, "Skip for now").press("Enter");
  await expect(page).toHaveURL(/\/$/);
  expect(state.writes).toEqual(["/auth/register"]);
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "You’re signed in." }),
  ).toBeVisible();
  await expect(bio(page)).toHaveCount(0);
});

test("entering without choosing interests leaves the saved set untouched", async ({
  page,
}) => {
  const state = await signup(page);
  await button(page, "Continue").click();
  await expect(button(page, "Art")).toHaveAttribute("aria-pressed", "false");
  await button(page, "Enter Decognito").click();
  await expect(page).toHaveURL(/\/$/);
  expect(state.writes).toEqual(["/auth/register"]);
  expect([...state.interests]).toEqual(["science"]);
});

test("a missing catalog cannot trap a visitor", async ({ page }) => {
  const state = await signup(page, true);
  await button(page, "Continue").click();
  await expect(page.getByText(/Channels aren’t available yet/)).toBeVisible();
  await button(page, "Enter Decognito").click();
  await expect(page).toHaveURL(/\/$/);
  expect([...state.interests]).toEqual(["science"]);
  expect(state.writes).toEqual(["/auth/register"]);
});

test("lost bio and interest receipts are read back; only a missing addition retries", async ({
  page,
}) => {
  const state = await signup(page);
  state.loseBio = state.loseArt = state.rejectMusic = true;
  await bio(page).fill("I bind books.");
  await button(page, "Save and continue").click();
  await button(page, "Art").click();
  await button(page, "Music").click();
  const enter = button(page, "Enter Decognito");
  await enter.click();
  await expect(page.getByRole("alert")).toBeFocused();
  await expect(page.getByRole("alert")).toContainText("Saved: Art.");
  await expect(button(page, "Art")).toBeDisabled();
  await expect(button(page, "Music")).toHaveAttribute("aria-pressed", "true");
  state.rejectMusic = false;
  await enter.click();
  await expect(page).toHaveURL(/\/$/);
  expect(state.writes.filter((p) => p === "/me")).toHaveLength(1);
  expect(state.writes.filter((p) => p === "/channels/art")).toHaveLength(1);
  expect(state.writes.filter((p) => p === "/channels/music")).toHaveLength(2);
  expect([...state.interests].sort()).toEqual(["art", "music", "science"]);
});

test("a viewer change before an optional write blocks it", async ({ page }) => {
  const state = await signup(page);
  await bio(page).fill("I bind books.");
  state.viewer = other;
  await button(page, "Save and continue").click();
  await expect(page.getByRole("alert")).toContainText("sign-in changed");
  await expect(bio(page)).toHaveCount(0);
  await button(page, "Return to Decognito").click();
  await expect(page).toHaveURL(/\/$/);
  expect(state.writes).toEqual(["/auth/register"]);
});

test("an unverifiable addition stays optional and skipping never claims a rollback", async ({
  page,
}) => {
  const state = await signup(page);
  state.loseArt = true;
  await page.route("**/api/v1/me/interests", (r) => r.abort());
  await button(page, "Continue").click();
  await button(page, "Art").click();
  await button(page, "Enter Decognito").click();
  await expect(page.getByRole("alert")).toContainText(
    "Skipping won’t undo saved choices",
  );
  await expect(button(page, "Art")).toHaveAttribute("aria-pressed", "true");
  await button(page, "Skip for now").click();
  await expect(page).toHaveURL(/\/$/);
  expect(state.writes).toEqual(["/auth/register", "/channels/art"]);
  expect([...state.interests]).toEqual(["science", "art"]);
});

test("leaving before a viewer check settles cancels the optional write and any late arrival", async ({
  page,
}) => {
  const state = await signup(page);
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  await page.route("**/api/v1/me", async (route) => {
    started.resolve();
    await release.promise;
    return route.fallback();
  });
  try {
    await bio(page).fill("I bind books.");
    await button(page, "Save and continue").click();
    await started.promise;
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    const loaded = page.waitForResponse("**/api/v1/me");
    release.resolve();
    await (await loaded).finished();
    await page.evaluate(
      () =>
        new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        ),
    );
    await expect(
      page.getByRole("heading", { name: "Your interests" }),
    ).toHaveCount(0);
    expect(state.writes).toEqual(["/auth/register"]);
  } finally {
    release.resolve();
  }
});

test("a marked return never restores a draft or treats history as authentication", async ({
  page,
}) => {
  const state = await signup(page);
  await bio(page).fill("Unsaved draft");
  expect(await page.evaluate(() => history.state)).toEqual({
    retained: 42,
    identityCreated: true,
  });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "You’re signed in." }),
  ).toBeVisible();
  state.viewer = other;
  await page.reload();
  await expect(button(page, "Enter Decognito")).toBeVisible();
  await expect(bio(page)).toHaveCount(0);
  await expect(page.getByText(/paper-loft|Unsaved draft/)).toHaveCount(0);
  state.viewer = null;
  await page.reload();
  await expect(
    page.getByRole("checkbox", { name: /18 or older/ }),
  ).toBeVisible();
  state.offline = true;
  await page.reload();
  await expect(
    page.getByRole("checkbox", { name: /18 or older/ }),
  ).toBeVisible();
  expect(state.writes).toEqual(["/auth/register"]);
});

for (const action of ["Skip for now", "Enter Decognito"]) {
  test(`missing sign-in blocks false Home after ${action} without submitting choices`, async ({
    page,
  }) => {
    const state = await signup(page);
    await button(page, "Continue").click();
    if (action === "Skip for now") await button(page, "Art").click();
    state.viewer = null;
    await button(page, action).click();
    await expect(page.getByRole("alert")).toContainText("signed out");
    await expect(page.getByLabel("Profile and settings")).toHaveCount(0);
    await expect(page.getByText(/You’re in, @/)).toHaveCount(0);
    if (action === "Skip for now")
      await page
        .getByRole("link", { name: "Decognito home", exact: true })
        .click();
    else await button(page, "Return to Decognito").click();
    await expect(
      page.getByRole("link", { name: "Go decognito" }),
    ).toBeVisible();
    expect(state.writes).toEqual(["/auth/register"]);
  });
}
test("an unavailable session check can retry Skip without turning it into a save", async ({
  page,
}) => {
  const state = await signup(page);
  await button(page, "Continue").click();
  await button(page, "Art").click();
  state.offline = true;
  await button(page, "Skip for now").click();
  await expect(page.getByRole("alert")).toContainText("check your sign-in");
  await expect(button(page, "Reload Decognito")).toBeVisible();
  state.offline = false;
  await button(page, "Try again").click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel("Profile and settings")).toBeVisible();
  expect(state.writes).toEqual(["/auth/register"]);
});

test("after successful additions recheck the viewer and never replay writes on a lost session check", async ({
  page,
}) => {
  const state = await signup(page);
  await button(page, "Continue").click();
  await button(page, "Art").click();
  await page.route("**/api/v1/me", (r) =>
    state.writes.includes("/channels/art") && state.viewer?.id === owner.id
      ? r.abort()
      : r.fallback(),
  );
  await button(page, "Enter Decognito").click();
  await expect(page.getByRole("alert")).toContainText("check your sign-in");
  state.viewer = other;
  await button(page, "Try again").click();
  await expect(page.getByRole("alert")).toContainText("sign-in changed");
  await expect(page.getByLabel("Profile and settings")).toHaveCount(0);
  expect(state.writes).toEqual(["/auth/register", "/channels/art"]);
});
