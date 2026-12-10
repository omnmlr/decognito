import { expect, test } from "@playwright/test";

test("complete mobile onboarding and publishing with persistent sign-in", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "The feed" })).toBeVisible();
  await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("button", { name: "Create identity" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: /18 or older/ }).check();
  await dialog.getByRole("button", { name: "Continue" }).click();
  await dialog
    .getByRole("textbox", { name: "Username", exact: true })
    .fill("7-Mobile-Tester");
  await dialog.getByRole("checkbox", { name: /can’t change/ }).check();
  await dialog.getByRole("button", { name: "Continue" }).click();
  await dialog.getByRole("button", { name: "Generate" }).click();
  const generated = await dialog
    .getByLabel("Password", { exact: true })
    .inputValue();
  expect(generated).toHaveLength(28);
  const secret = "fjord rivière 🧑‍💻 amber + moss";
  await dialog.getByLabel("Password", { exact: true }).fill(secret);
  await dialog.getByRole("checkbox", { name: /saved my password/ }).check();
  await dialog.getByRole("button", { name: "Continue" }).click();
  await dialog.getByLabel("Enter your password again").fill(secret);
  await dialog.getByRole("button", { name: "Create identity" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Make it yours" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Skip" }).click();
  await dialog.getByRole("button", { name: "Technology" }).click();
  await dialog.getByRole("button", { name: "Enter Decognito" }).click();
  await expect(dialog).toHaveCount(0);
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
  await page.getByRole("button", { name: "Author context" }).click();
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
  await visitor.close();
});

test("feed preference removes public navigation and theme persists", async ({
  page,
}) => {
  await page.goto("/settings");
  await page.getByRole("combobox", { name: /^Theme/ }).selectOption("light");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.request.post("/api/v1/auth/register", {
    headers: { Origin: "http://localhost:3103" },
    data: {
      username: "quietmode",
      password: "Jxv1!9VK@Nr4rc9?3eaGst",
      policy: true,
      permanentUsername: true,
      savedPassword: true,
    },
  });
  await page.reload();
  await page
    .getByRole("checkbox", { name: "Show the public feed and discovery" })
    .uncheck();
  await expect(
    page.getByRole("link", { name: "Discover", exact: true }),
  ).toHaveCount(0);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Messages", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Private messaging is in development" }),
  ).toBeVisible();
});
