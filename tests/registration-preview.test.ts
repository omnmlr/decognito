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
      error: "New registrations are closed right now.",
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

it("opts into HTTPS registration without enabling anonymous writing or weakening session handling", async () => {
  const db = openDatabase(":memory:");
  try {
    const origin = "https://discussion.example";
    const open = createApp(db, origin, undefined, undefined, {
      betaPublicRegistration: true,
    });
    const status = await open.request(origin + "/api/v1/status");
    expect(await status.json()).toEqual({
      registrationOpen: true,
      anonymousPublishing: false,
      previewData: false,
    });
    const rejected = await open.request(origin + "/api/v1/auth/register", {
      method: "POST",
      headers: {
        Origin: "https://other.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(enrollment),
    });
    expect(rejected.status).toBe(403);
    expect(rejected.headers.get("Set-Cookie")).toBeNull();

    const accepted = await send(open, origin, "/auth/register", enrollment);
    expect(accepted.status).toBe(201);
    expect(accepted.headers.get("Set-Cookie")).toMatch(/^__Host-decognito=/);
    expect(accepted.headers.get("Set-Cookie")).toMatch(/; Secure(?:;|$)/i);
    expect(accepted.headers.get("Set-Cookie")).toMatch(/; HttpOnly(?:;|$)/i);
    expect(accepted.headers.get("Set-Cookie")).toMatch(
      /; SameSite=Strict(?:;|$)/i,
    );

    const insecure = "http://discussion.example";
    const closed = createApp(db, insecure, undefined, undefined, {
      betaPublicRegistration: true,
      betaAnonymousPublishing: true,
    });
    expect(
      await (await closed.request(insecure + "/api/v1/status")).json(),
    ).toMatchObject({ registrationOpen: false, anonymousPublishing: false });
    expect(
      (await send(closed, insecure, "/auth/register", enrollment)).status,
    ).toBe(403);
  } finally {
    db.close();
  }
});

it("never serves a demo-marked database to a non-loopback origin, even with registration closed", async () => {
  const db = openDatabase(":memory:");
  try {
    db.exec("INSERT INTO metadata VALUES ('demo', 'true')");
    expect(() => createApp(db, "https://discussion.example")).toThrow(
      "A demo database may only be served on a loopback origin.",
    );
    const preview = createApp(db, "http://localhost");
    expect(
      await (await preview.request("http://localhost/api/v1/status")).json(),
    ).toMatchObject({ registrationOpen: true, previewData: true });
  } finally {
    db.close();
  }
});
