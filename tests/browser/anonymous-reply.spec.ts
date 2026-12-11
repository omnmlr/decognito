import { expect, test, type Page } from "@playwright/test";
import type { ReplyPageItem } from "../../src/model";

async function fixture(page: Page, signedIn = true) {
  const replies: ReplyPageItem[] = [
    {
      id: "other",
      parent: null,
      author: "river",
      authorKind: "named",
      canManage: false,
      body: "A good place to start is with a smaller, quieter conversation.",
      createdAt: Date.now(),
      editedAt: null,
      interactions: {
        score: 2,
        vote: 0,
        reactions: [{ emoji: "👍", count: 1, active: false }],
      },
    },
    {
      id: "own",
      parent: null,
      author: "nobody",
      authorKind: "anonymous",
      canManage: true,
      body: "Some room to think before replying helps too.",
      createdAt: Date.now(),
      editedAt: null,
      interactions: { score: 0, vote: 0, reactions: [] },
    },
    {
      id: "deleted",
      parent: null,
      author: null,
      authorKind: "deleted",
      canManage: false,
      body: "",
      createdAt: Date.now(),
      editedAt: null,
    },
  ];
  let viewerId = "reader";
  let failWrite = false;
  let capability: unknown = true;
  let statusWait: Promise<void> | undefined;
  let failAnonymous = false;
  let lostAnonymous = false;
  let malformedReceipt = false;
  const publications: { path: string; body: unknown }[] = [];
  let failRead = false;
  let delay: Promise<void> | undefined;
  const writes: unknown[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    const method = route.request().method();
    if (path === "/me")
      return route.fulfill({
        json: {
          account: signedIn
            ? { id: viewerId, username: "reader", bio: "", feedEnabled: true }
            : null,
        },
      });
    if (path === "/status") {
      if (statusWait) await statusWait;
      return route.fulfill({
        json: { previewData: false, anonymousPublishing: capability },
      });
    }
    if (method === "POST" && path.endsWith("/replies")) {
      publications.push({ path, body: route.request().postDataJSON() });
      if (lostAnonymous)
        return route.fulfill({ status: 503, json: { error: "Unavailable" } });
      if (failAnonymous)
        return route.fulfill({ status: 404, json: { error: "Unavailable" } });
      return route.fulfill({
        status: 201,
        json: malformedReceipt
          ? {}
          : { id: "d4f9f121-7c2e-4b95-a117-39cf8b1c1e12" },
      });
    }
    if (path === "/auth/logout") {
      signedIn = false;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/me/sessions")
      return route.fulfill({ json: { sessions: [] } });
    if (path === "/channels") return route.fulfill({ json: { channels: [] } });
    if (path === "/posts/thread")
      return route.fulfill({
        json: {
          post: {
            id: "thread",
            author: "river",
            title: "What makes a conversation comfortable?",
            body: "Small details matter. What works for you?",
            type: "Discussion",
            context: "",
            channels: [],
            createdAt: Date.now(),
            editedAt: null,
            solved: false,
            closesAt: null,
            score: 3,
            vote: 0,
            replies: 3,
            saved: false,
            muted: false,
            reactions: [],
            poll: [],
          },
        },
      });
    if (path === "/posts/thread/replies")
      return route.fulfill(
        failRead
          ? { status: 503, json: { error: "Read unavailable" } }
          : { json: { replies, next: false } },
      );
    if (path.includes("/replies/") && method === "PUT") {
      const body = route.request().postDataJSON();
      writes.push(body);
      if (delay) await delay;
      if (failWrite)
        return route.fulfill({
          status: 503,
          json: { error: "Couldn’t save this change. Try again." },
        });
      const reply = replies.find((item) => path.includes(`/${item.id}/`))!;
      if (path.endsWith("/vote")) {
        reply.interactions!.score += body.value - reply.interactions!.vote;
        reply.interactions!.vote = body.value;
      } else {
        const reactions = reply.interactions!.reactions;
        const reaction = reactions.find((item) => item.emoji === body.emoji);
        if (reaction) {
          reaction.count += body.active ? 1 : -1;
          reaction.active = body.active;
        } else reactions.push({ emoji: body.emoji, count: 1, active: true });
        reply.interactions!.reactions = reactions.filter(
          (item) => item.count > 0,
        );
      }
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({
      status: 404,
      json: { error: "Unexpected test endpoint" },
    });
  });
  return {
    publications,
    signedIn: (value: boolean) => (signedIn = value),
    viewer: (value: string) => (viewerId = value),
    malformedReceipt: (value: boolean) => (malformedReceipt = value),
    capability: (value: unknown) => (capability = value),
    statusWait: (value: Promise<void> | undefined) => (statusWait = value),
    failAnonymous: (value: boolean) => (failAnonymous = value),
    lostAnonymous: (value: boolean) => (lostAnonymous = value),
    writes,
    failWrite: (value: boolean) => (failWrite = value),
    failRead: (value: boolean) => (failRead = value),
    delay: (value: Promise<void> | undefined) => (delay = value),
  };
}

test("anonymous reply is explicitly chosen, rechecked and never falls back to named", async ({
  page,
}) => {
  const api = await fixture(page);
  await page.goto("/p/thread");
  const editor = page.getByRole("textbox", { name: "Your reply" });
  await expect(
    page.getByRole("radio", { name: "@reader", exact: true }),
  ).toBeChecked();
  await page.getByRole("radio", { name: "@nobody", exact: true }).check();
  await editor.fill("An anonymous public reply");
  api.capability(false);
  await page.getByRole("button", { name: "Post reply", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("isn’t available");
  await expect(editor).toHaveValue("An anonymous public reply");
  await expect(
    page.getByRole("radio", { name: "@nobody", exact: true }),
  ).toBeChecked();
  expect(api.publications).toHaveLength(0);
  api.capability(true);
  api.failAnonymous(true);
  await page.getByRole("button", { name: "Post reply", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Unavailable");
  expect(api.publications[0]!.path).toBe("/anonymous/posts/thread/replies");
  await expect(editor).toHaveValue("An anonymous public reply");
  api.failAnonymous(false);
  await page.getByRole("button", { name: "Post reply", exact: true }).click();
  await expect(editor).toHaveValue("");
  expect(
    api.publications.every((value) => value.path.startsWith("/anonymous/")),
  ).toBe(true);
});

test("uncertain anonymous retry preserves exact request, byline, parent and keyboard focus", async ({
  page,
}) => {
  const api = await fixture(page);
  await page.goto("/p/thread");
  await page
    .locator("#reply-other")
    .getByRole("button", { name: "Reply", exact: true })
    .click();
  await page.getByRole("radio", { name: "@nobody", exact: true }).check();
  const editor = page.getByRole("textbox", { name: "Your reply" });
  await editor.fill("  Keep the exact text  ");
  api.lostAnonymous(true);
  const submit = page.getByRole("button", { name: "Post reply", exact: true });
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("couldn’t confirm");
  const retry = page.getByRole("button", { name: "Retry reply" });
  await expect(retry).toBeFocused();
  await expect(editor).toHaveAttribute("readonly", "");
  await expect(
    page.getByRole("radio", { name: "@nobody", exact: true }),
  ).toBeDisabled();
  api.lostAnonymous(false);
  await retry.click();
  await expect(editor).toHaveValue("");
  expect(api.publications).toHaveLength(2);
  expect(api.publications[1]).toEqual(api.publications[0]);
  expect(api.publications[0]!.body).toMatchObject({
    body: "  Keep the exact text  ",
    parent: "other",
    requestId: expect.any(String),
  });
});

test("editing restores anonymous draft and strict capability values do not enable publishing", async ({
  page,
}) => {
  const api = await fixture(page);
  api.capability("true");
  await page.goto("/p/thread");
  await expect(page.getByRole("radio")).toHaveCount(0);
  api.capability(true);
  await page.reload();
  await page.getByRole("radio", { name: "@nobody", exact: true }).check();
  const editor = page.getByRole("textbox", { name: "Your reply" });
  await editor.fill("Keep my anonymous draft");
  await page
    .locator("#reply-own")
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  await expect(page.getByRole("radio")).toHaveCount(0);
  await editor.fill("Edited published text");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toHaveValue("Keep my anonymous draft");
  await expect(
    page.getByRole("radio", { name: "@nobody", exact: true }),
  ).toBeChecked();
  expect(api.publications).toHaveLength(0);
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
  }
  await page.screenshot({
    path: "/tmp/decognito-anonymous-reply.png",
    fullPage: true,
  });
});

test("leaving for sign-out during the status recheck cannot publish the abandoned reply", async ({
  page,
}) => {
  const api = await fixture(page);
  await page.goto("/p/thread");
  await page.getByRole("radio", { name: "@nobody", exact: true }).check();
  await page
    .getByRole("textbox", { name: "Your reply" })
    .fill("Not after sign out");
  let release!: () => void;
  api.statusWait(new Promise<void>((resolve) => (release = resolve)));
  await page.getByRole("button", { name: "Post reply", exact: true }).click();
  await page.locator(".account-menu summary").click();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("link", { name: "Go decognito" })).toBeVisible();
  release();
  api.statusWait(undefined);
  // A subsequent completed HTTP request establishes a round trip after release.
  await page.request.get("/api/v1/status");
  expect(api.publications).toHaveLength(0);
});

test("an uncertain reply is not automatically republished after its receipt expires", async ({
  page,
}) => {
  await page.clock.install();
  const api = await fixture(page);
  await page.goto("/p/thread");
  await page.getByRole("radio", { name: "@nobody", exact: true }).check();
  await page
    .getByRole("textbox", { name: "Your reply" })
    .fill("Keep this expired attempt");
  api.lostAnonymous(true);
  await page.getByRole("button", { name: "Post reply", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("couldn’t confirm");
  await page.clock.fastForward(86_400_001);
  await page.getByRole("button", { name: "Retry reply" }).click();
  await expect(page.getByRole("alert")).toContainText("retry window has ended");
  expect(api.publications).toHaveLength(1);
  await expect(page.getByRole("textbox", { name: "Your reply" })).toHaveValue(
    "Keep this expired attempt",
  );
});

test("malformed success keeps the exact anonymous request for an explicit retry", async ({
  page,
}) => {
  const api = await fixture(page);
  await page.goto("/p/thread");
  await page.getByRole("radio", { name: "@nobody", exact: true }).check();
  await expect(
    page.getByText("The service still links this reply to your account.", {
      exact: false,
    }),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "Your reply" })
    .fill("Wait for a valid receipt");
  api.malformedReceipt(true);
  await page.getByRole("button", { name: "Post reply", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("couldn’t confirm");
  api.malformedReceipt(false);
  await page.getByRole("button", { name: "Retry reply" }).click();
  await expect(page.getByRole("textbox", { name: "Your reply" })).toHaveValue(
    "",
  );
  expect(api.publications[1]).toEqual(api.publications[0]);
});

test("receipt expiry is rechecked after a delayed capability response", async ({
  page,
}) => {
  await page.clock.install();
  const api = await fixture(page);
  await page.goto("/p/thread");
  await page.getByRole("radio", { name: "@nobody", exact: true }).check();
  await page
    .getByRole("textbox", { name: "Your reply" })
    .fill("Do not duplicate after expiry");
  api.lostAnonymous(true);
  await page.getByRole("button", { name: "Post reply", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("couldn’t confirm");
  await page.clock.fastForward(86_399_000);
  let release!: () => void;
  api.statusWait(new Promise<void>((resolve) => (release = resolve)));
  const status = page.waitForRequest((request) =>
    request.url().endsWith("/api/v1/status"),
  );
  await page.getByRole("button", { name: "Retry reply" }).click();
  await status;
  await page.clock.fastForward(2000);
  release();
  api.statusWait(undefined);
  await expect(page.getByRole("alert")).toContainText("retry window has ended");
  expect(api.publications).toHaveLength(1);
});

for (const changedViewer of ["signed-out", "other-account"])
  test(`a ${changedViewer} during capability check cannot receive the current draft`, async ({
    page,
  }) => {
    const api = await fixture(page);
    await page.goto("/p/thread");
    await page.getByRole("radio", { name: "@nobody", exact: true }).check();
    await page
      .getByRole("textbox", { name: "Your reply" })
      .fill("Keep this for my sign-in");
    let release!: () => void;
    api.statusWait(new Promise<void>((resolve) => (release = resolve)));
    const status = page.waitForRequest((request) =>
      request.url().endsWith("/api/v1/status"),
    );
    await page.getByRole("button", { name: "Post reply", exact: true }).click();
    await status;
    if (changedViewer === "signed-out") api.signedIn(false);
    else api.viewer("other-account");
    release();
    api.statusWait(undefined);
    await expect(page.getByRole("alert")).toContainText("Your sign-in changed");
    expect(api.publications).toHaveLength(0);
    await expect(page.getByRole("textbox", { name: "Your reply" })).toHaveValue(
      "Keep this for my sign-in",
    );
    await expect(
      page.getByRole("radio", { name: "@nobody", exact: true }),
    ).toBeChecked();
  });
