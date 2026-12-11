import { expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/db.ts";

const enrollment = {
  username: "reader-seven",
  password: "Z7a!!yRQz5NmeL#U43?qqv",
  policy: true,
  permanentUsername: true,
  savedPassword: true,
};

function send(
  app: ReturnType<typeof createApp>,
  origin: string,
  path: string,
  payload: unknown,
) {
  return app.request(origin + "/api/v1" + path, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

it.each(["http://localhost:3103", "https://127.0.0.1", "http://[::1]:3103"])(
  "retains local preview enrollment at %s",
  async (origin) => {
    const db = openDatabase(":memory:");
    try {
      const app = createApp(db, origin);
      expect(
        (await send(app, origin, "/auth/register", enrollment)).status,
      ).toBe(201);
    } finally {
      db.close();
    }
  },
);

it("keeps enrollment closed on a nonlocal origin while existing accounts can sign in", async () => {
  const db = openDatabase(":memory:");
  try {
    const local = "http://localhost:3103";
    const nonlocal = "https://discussion.example";
    const preview = createApp(db, local);
    const closed = createApp(db, nonlocal);
    expect(
      (await send(preview, local, "/auth/register", enrollment)).status,
    ).toBe(201);

    const storedCounts = () => [
      db.prepare("SELECT count(*) AS n FROM identities").get()?.n,
      db.prepare("SELECT count(*) AS n FROM sessions").get()?.n,
    ];
    const counts = storedCounts();
    const response = await send(closed, nonlocal, "/auth/register", {
      ...enrollment,
      username: "reader-eight",
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.json()).toEqual({
      error: "Registration is only available in the local preview.",
    });
    expect(storedCounts()).toEqual(counts);
    expect(
      (
        await send(closed, nonlocal, "/auth/login", {
          username: enrollment.username,
          password: enrollment.password,
        })
      ).status,
    ).toBe(200);
  } finally {
    db.close();
  }
});
