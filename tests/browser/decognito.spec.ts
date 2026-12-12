import { expect, test } from "@playwright/test";
import type { Post } from "../../src/model";

test("complete mobile onboarding and publishing with persistent sign-in", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: /Who are you/ }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Go decognito" }).click();
  const auth = page.getByRole("main");
  await expect(
    auth.getByRole("heading", { name: "A little privacy goes a long way." }),
  ).toBeVisible();
  await auth.getByRole("checkbox", { name: /18 or older/ }).check();
  await auth.getByRole("button", { name: "Continue" }).click();
  const username = auth.getByRole("textbox", { name: "Username", exact: true });
  await username.fill("Nobody");
  await expect(auth.locator("#join-name-status")).toContainText("reserved");
  await expect(username).toHaveAttribute("aria-invalid", "true");
  await username.fill("7-Mobile-Tester");
  await auth.getByRole("button", { name: "Continue" }).click();
  await expect(auth.getByRole("heading", { name: "Got a pen?" })).toBeVisible();
  await expect(auth.getByRole("button", { name: "Generate" })).toHaveCount(0);
  const secret = "fjord rivière 🧑‍💻 amber + moss";
  await auth.getByLabel("Create a password").fill(secret);
  await auth.getByRole("button", { name: "Show password" }).click();
  await expect(auth.getByLabel("Create a password")).toHaveAttribute(
    "type",
    "text",
  );
  await auth.getByRole("button", { name: "Hide password" }).click();
  await auth.getByRole("checkbox", { name: /saved my password/ }).check();
  await auth.getByRole("button", { name: "Continue" }).click();
  await expect(auth.getByRole("heading", { name: "Once more." })).toBeVisible();
  await expect(
    auth.getByRole("heading", { name: "@7-mobile-tester" }),
  ).toBeVisible();
  await auth.getByRole("checkbox", { name: /username is permanent/ }).check();
  await auth
    .getByLabel("Confirm your password")
    .fill("Something other than the selected password");
  await auth.getByRole("button", { name: "Create identity" }).click();
  await expect(auth.getByRole("alert")).toHaveText(
    "The passwords don’t match.",
  );
  await auth.getByLabel("Confirm your password").fill(secret);
  await page.route("**/api/v1/auth/register", (route) =>
    route.abort("internetdisconnected"),
  );
  await auth.getByRole("button", { name: "Create identity" }).click();
  await expect(auth.getByRole("alert")).toContainText(
    "We couldn’t confirm whether your identity was created.",
  );
  await expect(
    auth.getByRole("link", { name: "Try signing in" }),
  ).toBeVisible();
  await expect(auth.getByLabel("Confirm your password")).toHaveValue(secret);
  await page.unroute("**/api/v1/auth/register");
  await auth.getByRole("button", { name: "Retry creating identity" }).click();
  await expect(
    auth.getByRole("heading", { name: "Your profile" }),
  ).toBeFocused();
  await auth.getByRole("textbox", { name: "Bio" }).fill("Fixing old phones.");
  await auth.getByRole("button", { name: "Save and continue" }).click();
  await expect(
    auth.getByRole("heading", { name: "Your interests" }),
  ).toBeFocused();
  await auth.getByRole("button", { name: "Technology" }).click();
  await auth.getByRole("button", { name: "Enter Decognito" }).click();
  await expect(page).toHaveURL(/\/$/);
  const profile = await page.request.get("/api/v1/me");
  const interests = await page.request.get("/api/v1/me/interests");
  expect((await profile.json()).account.bio).toBe("Fixing old phones.");
  expect((await interests.json()).interests).toEqual(["technology"]);
  const dialog = page.getByRole("dialog");
  await page
    .getByRole("button", { name: "New post", exact: true })
    .first()
    .click();
  await dialog.getByLabel("Title").fill("What keeps your phone useful?");
  await dialog
    .getByLabel("Post", { exact: true })
    .fill("Text only. <script>window.testCodeRan = true</script>");
  await dialog.getByLabel("Add channels").selectOption("technology");
  await dialog.getByRole("button", { name: "Add context" }).click();
  await dialog
    .getByLabel("Context (optional)")
    .fill("A small phone is enough for me.");
  let committedId = "";
  await page.route("**/api/v1/posts", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const accepted = await route.fetch();
    expect(accepted.status()).toBe(201);
    committedId = (await accepted.json()).id;
    await route.abort("internetdisconnected");
  });
  await dialog.getByRole("button", { name: "Publish post" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Check your connection",
  );
  await expect(dialog.getByLabel("Title")).toHaveValue(
    "What keeps your phone useful?",
  );
  await page.unroute("**/api/v1/posts");
  await dialog.getByRole("button", { name: "Publish post" }).click();
  await expect(
    page.getByRole("heading", { name: "What keeps your phone useful?" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "From the author" }).click();
  await expect(page.getByText("A small phone is enough for me.")).toBeVisible();
  const url = page.url();
  expect(new URL(url).pathname).toBe(`/p/${committedId}`);
  await page.reload();
  await expect(page.getByRole("button", { name: "Post reply" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );
  const visitor = await page.context().browser()!.newPage();
  await visitor.goto(url);
  await expect(
    visitor.getByRole("heading", { name: "What keeps your phone useful?" }),
  ).toBeVisible();
  await expect(visitor.getByText(/<script>window.testCodeRan/)).toBeVisible();
  await expect(
    visitor.getByRole("button", { name: "Sign in to reply" }),
  ).toBeVisible();
  await visitor.goto(new URL("/@7-MOBILE-TESTER", url).href);
  await expect(visitor).toHaveURL(/\/@7-mobile-tester$/);
  await expect(
    visitor.getByRole("heading", { name: "@7-mobile-tester" }),
  ).toBeVisible();
  await expect(
    visitor.getByText("Profile score 1", { exact: true }),
  ).toBeVisible();
  const origin = new URL(url).origin;
  const privacy = await page.request.put(
    origin + "/api/v1/me/profile-privacy",
    {
      headers: { Origin: origin },
      data: { hideScore: true },
    },
  );
  expect(privacy.status()).toBe(200);
  await visitor.reload();
  await expect(
    visitor.getByRole("heading", { name: "@7-mobile-tester" }),
  ).toBeVisible();
  await expect(
    visitor.locator(".profile-stats").getByText(/Profile score|upvotes/),
  ).toHaveCount(0);
  await visitor.close();
  await page.goto("/settings");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("link", { name: "Go decognito" })).toBeVisible();
  await page.goto(url);
  await page.getByRole("button", { name: "Sign in to reply" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.getByLabel("Username", { exact: true }).fill("7-MOBILE-TESTER");
  await page.getByLabel("Password", { exact: true }).fill(secret);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(url);
  await expect(page.getByRole("button", { name: "Post reply" })).toBeVisible();
});

test("sign in after registration succeeds without a usable browser response", async ({
  page,
  request,
  baseURL,
}) => {
  const username = "response-loss-tester";
  const password = "dawn apricot forest rue riverside";
  let submissions = 0;
  await page.route("**/api/v1/auth/register", async (route) => {
    submissions++;
    // Commit with a separate cookie jar, then return an unreadable success to the browser.
    const accepted = await request.post("/api/v1/auth/register", {
      headers: { Origin: baseURL! },
      data: route.request().postDataJSON(),
    });
    expect(accepted.status()).toBe(201);
    await route.fulfill({ status: 201, contentType: "text/plain", body: "" });
  });

  await page.goto("/join");
  await page.getByRole("checkbox", { name: /18 or older/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page
    .getByRole("textbox", { name: "Username", exact: true })
    .fill(username);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Create a password").fill(password);
  await page.getByRole("checkbox", { name: /saved my password/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Confirm your password").fill(password);
  await page.getByRole("checkbox", { name: /username is permanent/ }).check();
  await page.getByRole("button", { name: "Create identity" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "We couldn’t confirm whether your identity was created.",
  );
  const alert = page.getByRole("alert");
  await expect(alert).toBeFocused();
  await page.getByLabel("Confirm your password").press("Enter");
  await alert.focus();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("link", { name: "Try signing in" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(
    page.getByRole("heading", { name: "Welcome back." }),
  ).toBeFocused();
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: `You’re in, @${username}.` }),
  ).toBeVisible();
  expect(submissions).toBe(1);

  // Registration succeeded in a separate cookie jar. The new sign-in must
  // be able to retire that session without losing its own access.
  const viewer = async (client: typeof request) => {
    const response = await client.get("/api/v1/me");
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe("no-store");
    return response.json();
  };
  expect(await viewer(request)).toMatchObject({ account: { username } });
  await page.goto("/settings");
  const sessions = page.getByRole("region", { name: "Active sessions" });
  const other = sessions
    .locator(".session-row")
    .filter({ hasText: "Another session" });
  await other.getByRole("button", { name: "Revoke" }).click();
  await expect(
    page.getByText("Session revoked.", { exact: true }),
  ).toBeVisible();
  await expect(sessions.getByText("This session")).toBeVisible();
  await expect(other).toHaveCount(0);
  expect(await viewer(request)).toEqual({ account: null });
  expect(await viewer(page.request)).toMatchObject({ account: { username } });

  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("link", { name: "Go decognito" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("link", { name: "Go decognito" })).toBeVisible();
  expect(await viewer(page.request)).toEqual({ account: null });
});

test("feed preference removes public navigation and theme persists", async ({
  page,
}) => {
  await page.goto("/settings");
  await page.getByRole("combobox", { name: /^Theme/ }).selectOption("light");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  const registered = await page.request.post("/api/v1/auth/register", {
    headers: { Origin: "http://localhost:3103" },
    data: {
      username: "quietmode",
      password: "Jxv1!9VK@Nr4rc9?3eaGst",
      policy: true,
      permanentUsername: true,
      savedPassword: true,
    },
  });
  expect(registered.status()).toBe(201);
  await page.reload();
  const feed = page.getByRole("checkbox", {
    name: "Show the public feed and discovery",
  });
  await expect(feed).toHaveAccessibleDescription(
    "Turning this off changes what you see. Other people can still find your public profile and posts.",
  );
  const bio = page.getByRole("textbox", { name: "Bio" });
  await bio.fill("An unsaved bio draft.");
  await page.route("**/api/v1/me", async (route) => {
    if (route.request().method() === "PUT") {
      await route.fulfill({
        status: 503,
        json: { error: "Settings unavailable." },
      });
    } else {
      await route.continue();
    }
  });
  await feed.click();
  await expect(page.getByRole("alert")).toHaveText("Settings unavailable.");
  await expect(feed).toBeChecked();
  await expect(bio).toHaveValue("An unsaved bio draft.");
  await page.unroute("**/api/v1/me");
  await feed.uncheck();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await expect(bio).toHaveValue("An unsaved bio draft.");
  const visitor = await page.context().browser()!.newPage();
  await visitor.goto(new URL("/@quietmode", page.url()).href);
  await expect(
    visitor.getByRole("heading", { name: "@quietmode" }),
  ).toBeVisible();
  await visitor.close();
  await expect(
    page.getByRole("link", { name: "Discover", exact: true }),
  ).toHaveCount(0);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Chats", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Private messaging is in development" }),
  ).toBeVisible();
});

test("discussion tabs, native reactions, voting, saving and nested replies use the API", async ({
  browser,
  page,
  baseURL,
}) => {
  if (!baseURL)
    throw new Error("The browser test needs its configured base URL.");
  const writer = await browser.newContext({ baseURL });
  const headers = { Origin: baseURL };
  const register = (context: typeof writer, username: string) =>
    context.request.post("/api/v1/auth/register", {
      headers,
      data: {
        username,
        password: "crane pebble thyme anchors starlight",
        policy: true,
        permanentUsername: true,
        savedPassword: true,
      },
    });
  expect((await register(writer, "journey-author")).status()).toBe(201);
  expect((await register(page.context(), "journey-reader")).status()).toBe(201);
  const posted = await writer.request.post("/api/v1/posts", {
    headers,
    data: {
      title: "Listening outside after dark",
      body: "What sounds tell you it is nearly night?",
      channels: ["music"],
      type: "Question",
    },
  });
  expect(posted.status()).toBe(201);
  const { id } = await posted.json();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const tabs = page.getByRole("navigation", { name: "Feed views" });
  for (const view of ["Friends", "World", "Latest", "Interests"]) {
    await tabs.getByRole("link", { name: view, exact: true }).click();
    await expect(
      tabs.getByRole("link", { name: view, exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page).toHaveURL(new RegExp("view=" + view.toLowerCase()));
  }
  const post = page
    .locator("article")
    .filter({ hasText: "Listening outside after dark" });
  await post.getByRole("button", { name: "Upvote", exact: true }).click();
  await expect(
    post.getByRole("button", { name: "Upvote", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await post.getByRole("button", { name: "Downvote", exact: true }).click();
  await expect(
    post.getByRole("button", { name: "Downvote", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await post.getByLabel("Add reaction", { exact: true }).click();
  await post.getByRole("button", { name: "React ❤️", exact: true }).click();
  await expect(
    post.getByRole("button", { name: "❤️, 1 reaction" }),
  ).toHaveAttribute("aria-pressed", "true");
  await post
    .getByRole("button", { name: "Save discussion", exact: true })
    .click();
  await expect(
    post.getByRole("button", { name: "Remove bookmark", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Saved", exact: true }).click();
  await expect(post).toBeVisible();

  await post
    .getByRole("link", { name: "Listening outside after dark" })
    .click();
  await page
    .getByRole("textbox", { name: "Your reply" })
    .fill("The buses going quiet.");
  await page.getByRole("button", { name: "Post reply" }).click();
  const original = page
    .locator(".reply")
    .filter({ hasText: "The buses going quiet." });
  await original.getByRole("button", { name: "Reply", exact: true }).click();
  await test.step("retry after losing a committed named reply returns the original receipt", async () => {
    const attempts: { status: number; id: string; payload: unknown }[] = [];
    await page.route(
      `**/api/v1/posts/${id}/replies`,
      async (route) => {
        // Forward the real write with the current browser session, then lose
        // only the response. Do not simulate either commit or deduplication.
        const response = await route.fetch();
        attempts.push({
          status: response.status(),
          id: (await response.json()).id,
          payload: route.request().postDataJSON(),
        });
        if (attempts.length === 1) return route.abort("connectionclosed");
        return route.fulfill({ response });
      },
      { times: 2 },
    );
    const editor = page.getByRole("textbox", { name: "Your reply" });
    const text = "And the streetlights clicking on.";
    await editor.fill(text);
    await page.getByRole("button", { name: "Post reply" }).click();
    await expect(page.getByRole("alert")).toContainText("couldn’t confirm");
    await expect(editor).toHaveValue(text);
    await expect(editor).toHaveAttribute("readonly", "");
    expect(attempts).toEqual([
      {
        status: 201,
        id: expect.any(String),
        payload: {
          requestId: expect.any(String),
          body: text,
          parent: expect.any(String),
        },
      },
    ]);
    await page.getByRole("button", { name: "Retry reply" }).click();
    await expect(page.locator(".reply.depth-1")).toContainText(text);
    await expect(editor).toHaveValue("");
    expect(attempts[1]).toEqual({ ...attempts[0], status: 200 });
  });
  const { post: savedPost } = await (
    await page.request.get(`/api/v1/posts/${id}`)
  ).json();
  expect(savedPost.vote).toBe(-1);
  expect(savedPost.saved).toBe(true);
  expect(savedPost.reactions).toContainEqual({
    emoji: "❤️",
    count: 1,
    active: true,
  });
  expect(savedPost.replies).toBe(2);

  await test.step("reply choices use the signed-in browser's own cookie, never the reply byline", async () => {
    const listPath = `/api/v1/posts/${id}/replies`;
    const replyId = await page.evaluate(async (path) => {
      const result = await (await fetch(path)).json();
      return result.replies.find(
        (item: { body: string }) => item.body === "The buses going quiet.",
      ).id as string;
    }, listPath);
    const replyPath = `${listPath}/${replyId}`;
    const writerPage = await writer.newPage();
    try {
      await writerPage.goto("/api/v1/status");
      const statuses = await writerPage.evaluate(async (path) => {
        async function put(suffix: string, input: unknown) {
          return (
            await fetch(path + suffix, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(input),
            })
          ).status;
        }
        return [
          await put("/vote", { value: 1 }),
          await put("/reaction", { emoji: "👀", active: true }),
        ];
      }, replyPath);
      expect(statuses).toEqual([200, 200]);
      for (const [surface, own] of [
        [page, false],
        [writerPage, true],
      ] as const) {
        const summary = await surface.evaluate(
          async ({ path, reply }) => {
            const result = await (await fetch(path)).json();
            return result.replies.find(
              (item: { id: string }) => item.id === reply,
            ).interactions;
          },
          { path: listPath, reply: replyId },
        );
        expect(summary).toEqual({
          score: 1,
          vote: own ? 1 : 0,
          reactions: [{ emoji: "👀", count: 1, active: own }],
        });
      }
    } finally {
      await writerPage.close();
    }
  });

  await test.step("mutual friendship is a status, not a removal button", async () => {
    const liked = await writer.request.put(
      "/api/v1/people/journey-reader/friend",
      { headers, data: { active: true } },
    );
    expect(liked.ok()).toBe(true);
    await page.goto("/@journey-author");
    const add = page.getByRole("button", { name: "Add friend", exact: true });
    await add.click();
    const mutual = page.getByText("You added each other", { exact: true });
    await expect(mutual).toBeVisible();
    await expect(
      page.getByRole("button", { name: "You added each other" }),
    ).toHaveCount(0);
    const remove = page.getByRole("button", {
      name: "Remove friend",
      exact: true,
    });
    await expect(remove).toBeVisible();
    await remove.click();
    await expect(add).toBeVisible();
    await expect(mutual).toHaveCount(0);
    const { person } = await (
      await writer.request.get("/api/v1/people/journey-reader")
    ).json();
    expect(person.added).toBe(true);
    expect(person.mutual).toBe(false);
  });
  await writer.close();
});

test("keyboard discussion links focus the matching heading", async ({
  page,
}) => {
  const title = "Finding the discussion by keyboard";
  const id = "keyboard-focus-fixture";
  // No registration is needed to browse a public discussion. Keep this browser
  // check independent of the shared registration rate limit.
  const post: Post = {
    id,
    title,
    author: "focus-fixture",
    body: "A synthetic discussion for the keyboard navigation check.",
    channels: ["technology"],
    type: "Discussion",
    context: "",
    createdAt: Date.UTC(2026, 0, 1),
    editedAt: null,
    solved: false,
    closesAt: null,
    score: 0,
    replies: 0,
    vote: 0,
    saved: false,
    muted: false,
    reactions: [],
    poll: [],
  };
  await page.route("**/api/v1/posts?**", (route) =>
    route.fulfill({ json: { posts: [post], next: false } }),
  );
  await page.route(`**/api/v1/posts/${id}`, (route) =>
    route.fulfill({ json: { post } }),
  );
  await page.route(`**/api/v1/posts/${id}/replies?**`, (route) =>
    route.fulfill({ json: { replies: [], next: false } }),
  );

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/discussions?view=latest");
    const card = page.getByRole("article").filter({ hasText: title });
    await card.getByRole("link", { name: title }).press("Enter");
    await expect(
      page.getByRole("heading", { level: 1, name: title }),
    ).toBeFocused();
    await page
      .getByRole("link", { name: "Back to discussions" })
      .press("Enter");
    await expect(page).toHaveURL(/\/discussions$/);

    await card.getByRole("link", { name: "0 replies" }).press("Enter");
    await expect(page).toHaveURL(new RegExp(`/p/${id}#replies$`));
    await expect(
      page.getByRole("heading", { name: "Replies", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: "Sign in to reply" }),
    ).toBeFocused();
    await page.getByRole("link", { name: "0 replies" }).press("Enter");
    await expect(
      page.getByRole("heading", { name: "Replies", exact: true }),
    ).toBeFocused();
  }

  // A shared fragment continues to work on a fresh document load.
  await page.goto("/discussions");
  await page.goto(`/p/${id}#replies`);
  await expect(
    page.getByRole("heading", { name: "Replies", exact: true }),
  ).toBeInViewport();
});
