import { expect, test, type Page } from "@playwright/test";

async function asSignedIn(page: Page) {
  await page.route("**/api/v1/me", (route) =>
    route.fulfill({
      json: {
        account: {
          id: "gate-reader",
          username: "gate-reader",
          bio: "",
          feedEnabled: true,
        },
      },
    }),
  );
}

test("default instance does not provision chats or load browser crypto", async ({
  page,
}) => {
  await asSignedIn(page);
  const privateReads: string[] = [];
  const scripts: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes("/private/messages/")) privateReads.push(path);
    if (request.resourceType() === "script") scripts.push(path);
  });
  await page.goto("/messages");
  await expect(
    page.getByRole("heading", { name: "Private messaging is in development" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Enable chats on this browser" }),
  ).toHaveCount(0);
  expect(privateReads).toEqual(["/api/v1/private/messages/status"]);
  expect(scripts.some((path) => /private-crypto|matrix-sdk/i.test(path))).toBe(
    false,
  );
});

test("server capability alone does not submit a device or expose the composer", async ({
  page,
}) => {
  await asSignedIn(page);
  const writes: string[] = [];
  await page.route("**/api/v1/private/messages/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET") writes.push(path);
    if (path.endsWith("/status"))
      return route.fulfill({ json: { enabled: true } });
    if (path.endsWith("/device"))
      return route.fulfill({ json: { device: null } });
    return route.abort();
  });
  await page.setViewportSize({ width: 390, height: 790 });
  await page.goto("/messages");
  await expect(
    page.getByRole("heading", { name: "Set up chats on this browser" }),
  ).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute(
    "type",
    "password",
  );
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
});

test("a signed-out browser can erase all local chat copies without seeing them", async ({
  page,
}) => {
  await page.route("**/api/v1/me", (route) =>
    route.fulfill({ json: { account: null } }),
  );
  await page.goto("/messages");
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("decognito-local-chats-v1", 1);
      request.onupgradeneeded = () => {
        request.result
          .createObjectStore("messages")
          .createIndex("owner", "scope");
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("messages", "readwrite");
        tx.objectStore("messages").put({ scope: "one", text: "fixture one" }, [
          "one",
          "chat",
          "one",
        ]);
        tx.objectStore("messages").put({ scope: "two", text: "fixture two" }, [
          "two",
          "chat",
          "two",
        ]);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onabort = () => reject(tx.error);
      };
    });
  });
  const privateCalls: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes("/private/messages/")) privateCalls.push(path);
  });
  await page.reload();
  const clear = page.getByRole("button", {
    name: "Clear chat history on this browser",
  });
  await expect(clear).toBeVisible();
  await expect(page.getByText("fixture one", { exact: true })).toHaveCount(0);
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("every Decognito account");
    await dialog.dismiss();
  });
  await clear.click();
  await expect(clear).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await clear.click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "Chat history cleared from this browser." }),
  ).toBeVisible();
  await page.reload();
  await expect(clear).toHaveCount(0);
  expect(privateCalls).toEqual([]);
});
