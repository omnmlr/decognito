import { expect, test } from "@playwright/test";
import type { Post } from "../../src/model";

function post(id: string, type: Post["type"]): Post {
  return {
    id,
    type,
    author: "page-tester",
    title: id,
    body: "A test discussion.",
    context: "",
    createdAt: 1_800_000_000_000,
    editedAt: null,
    solved: false,
    closesAt: null,
    channels: [],
    score: 0,
    replies: 0,
    vote: 0,
    saved: false,
    muted: false,
    reactions: [],
    poll: [],
  };
}

test("changing feed filters discards an in-flight next page", async ({
  page,
}) => {
  const oldPageRequested = Promise.withResolvers<void>();
  const releaseOldPage = Promise.withResolvers<void>();
  const oldPageFinished = Promise.withResolvers<void>();
  const filteredPages: string[] = [];
  await page.route("**/api/v1/posts?**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const number = params.get("page") ?? "1";
    if (params.get("type") === "Question") {
      filteredPages.push(number);
      return route.fulfill({
        json: {
          posts: [post("Filtered page " + number, "Question")],
          next: number === "1",
        },
      });
    }
    if (number === "2") {
      oldPageRequested.resolve();
      await releaseOldPage.promise;
      try {
        await route.fulfill({
          json: {
            posts: [post("Stale discussion", "Discussion")],
            next: false,
          },
        });
      } finally {
        oldPageFinished.resolve();
      }
      return;
    }
    await route.fulfill({
      json: { posts: [post("Original discussion", "Discussion")], next: true },
    });
  });

  try {
    await page.goto("/discussions");
    const more = page.getByRole("button", { name: "Load more" });
    await more.click();
    await oldPageRequested.promise;
    await page.getByRole("button", { name: "Filter posts" }).click();
    await page.getByLabel("Post type").selectOption("Question");
    await expect(
      page.getByRole("heading", { name: "Filtered page 1" }),
    ).toBeVisible();
    // The new feed must be pageable even if the previous request never settles.
    await expect(more).toBeEnabled();
    releaseOldPage.resolve();
    await oldPageFinished.promise;
    await more.click();
    await expect(
      page.getByRole("heading", { name: "Filtered page 2" }),
    ).toBeVisible();
    await expect(page.locator(".post-card h2")).toHaveText([
      "Filtered page 1",
      "Filtered page 2",
    ]);
    await expect(more).toHaveCount(0);
    expect(filteredPages).toEqual(["1", "2"]);
  } finally {
    releaseOldPage.resolve();
  }
});
