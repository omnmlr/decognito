import { randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";

const origin = "http://localhost:3104";
test.use({ baseURL: origin });

async function register(request: APIRequestContext, handle: string) {
  const result = await request.post("/api/v1/auth/register", {
    headers: { Origin: origin },
    data: {
      username: handle,
      password: randomBytes(32).toString("base64url"),
      policy: true,
      permanentUsername: true,
      savedPassword: true,
    },
  });
  expect(result.status()).toBe(201);
}

test("submit only the selected public reply and profile to separate report paths", async ({
  browser,
  page,
}) => {
  const writer = await browser.newContext({ baseURL: origin });
  const suffix = randomBytes(3).toString("hex");
  const author = `cattail-${suffix}`;
  try {
    await register(writer.request, author);
    await register(page.request, `reedfin-${suffix}`);
    const posted = await writer.request.post("/api/v1/posts", {
      headers: { Origin: origin },
      data: {
        title: "A report practice thread",
        body: "Synthetic test content",
        context: "",
        type: "Discussion",
        channels: ["life"],
      },
    });
    expect(posted.status()).toBe(201);
    const { id: post } = (await posted.json()) as { id: string };
    const sentReply = await writer.request.post(
      `/api/v1/posts/${post}/replies`,
      {
        headers: { Origin: origin },
        data: { body: "A specifically reportable synthetic reply." },
      },
    );
    expect(sentReply.status()).toBe(201);
    const { id: reply } = (await sentReply.json()) as { id: string };

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/p/${post}`);
    await page
      .getByRole("button", { name: "Report reply", exact: true })
      .click();
    let dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("heading", { name: "Report reply" }),
    ).toBeVisible();
    await dialog
      .getByLabel("What happened?")
      .fill("Specific private reply context.");
    const [replyReport] = await Promise.all([
      page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname ===
          `/api/v1/posts/${post}/replies/${reply}/reports`,
      ),
      dialog.getByRole("button", { name: "Send report" }).click(),
    ]);
    expect(replyReport.status()).toBe(201);
    await expect(dialog).toHaveCount(0);

    await page.goto(`/@${author}`);
    await page.getByRole("button", { name: "Report account" }).click();
    dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("heading", { name: "Report account" }),
    ).toBeVisible();
    await expect(dialog.getByLabel("What happened?")).toHaveValue("");
    await dialog
      .getByLabel("What happened?")
      .fill("Specific private profile context.");
    const [accountReport] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === `/api/v1/people/${author}/reports`,
      ),
      dialog.getByRole("button", { name: "Send report" }).click(),
    ]);
    expect(accountReport.status()).toBe(201);
    await expect(dialog).toHaveCount(0);
  } finally {
    await writer.close();
  }
});
