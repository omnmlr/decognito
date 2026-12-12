import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.ts";
import {
  admission,
  hashPassword,
  passwordIssue,
  verifyPassword,
} from "../server/auth.ts";
import { openDatabase, row } from "../server/db.ts";
import * as social from "../server/social.ts";
import type { Account, Person, Post, Reply } from "../src/model.ts";

const origin = "https://localhost";
const secret = "Z7a!!yRQz5NmeL#U43?qqv";
const replacement = "U43?qqvX&8pkR5DLz72mW$";
let now: number;
let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  now = Date.UTC(2026, 10, 9, 12);
  db = openDatabase(":memory:");
  app = createApp(db, origin, () => now);
});
afterEach(() => db.close());

function call(
  path: string,
  method = "GET",
  body?: unknown,
  cookie = "",
  source = origin,
) {
  const headers = new Headers({ Origin: source, Cookie: cookie });
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return app.request(
    origin + "/api/v1" + path,
    {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    { incoming: { socket: { remoteAddress: "192.0.2.1" } } },
  );
}

async function register(username: string) {
  const response = await call("/auth/register", "POST", {
    username,
    password: secret,
    policy: true,
    permanentUsername: true,
    savedPassword: true,
  });
  expect(response.status).toBe(201);
  const header = response.headers.get("set-cookie") ?? "";
  expect(header).toMatch(/^__Host-decognito=/);
  for (const attr of ["Secure", "HttpOnly", "SameSite=Strict", "Path=/"])
    expect(header.split("; ")).toContain(attr);
  const payload = (await response.json()) as { account: Account };
  return {
    ...payload.account,
    cookie: response.headers.get("set-cookie")!.split(";")[0]!,
  };
}

const postData = {
  title: "Field notes on a quiet evening",
  body: "A thing worth discussing. <script>fake</script>",
  context: "Useful background",
  type: "Question",
  channels: ["life", "technology"],
};

async function publish(cookie: string, overrides = {}) {
  const result = await call(
    "/posts",
    "POST",
    { ...postData, ...overrides },
    cookie,
  );
  expect(result.status).toBe(201);
  return ((await result.json()) as { id: string }).id;
}

describe("identity boundaries", () => {
  it("case-folds uniqueness, blocks cross-origin changes, and retires a deleted name", async () => {
    const owner = await register("MoonWare");
    expect(owner.username).toBe("moonware");
    expect(
      (
        await call(
          "/me",
          "PUT",
          { bio: "cross origin" },
          owner.cookie,
          "https://other.test",
        )
      ).status,
    ).toBe(403);
    expect(
      (await call("/me", "PUT", { bio: "Visible bio" }, owner.cookie)).status,
    ).toBe(200);
    expect(
      (await call("/me", "DELETE", { password: secret }, owner.cookie)).status,
    ).toBe(200);
    expect((await call("/people/moonware")).status).toBe(404);
    expect((await call("/me", "GET", undefined, owner.cookie)).status).toBe(
      200,
    );
    expect(
      await (await call("/me", "GET", undefined, owner.cookie)).json(),
    ).toEqual({ account: null });
    expect(
      (
        await call("/auth/register", "POST", {
          username: "MOONWARE",
          password: secret,
          policy: true,
          permanentUsername: true,
          savedPassword: true,
        })
      ).status,
    ).toBe(409);
    expect(
      row(
        db,
        "SELECT password, bio, created_at FROM identities WHERE id = ?",
        owner.id,
      ),
    ).toEqual({
      password: null,
      bio: "",
      created_at: 0,
    });
  });

  it("requires an active session when a profile edit commits", async () => {
    const owner = await register("papertrail");
    const payload = JSON.stringify({ bio: "A pending edit" });
    const request = new Request(origin + "/api/v1/me", {
      method: "PUT",
      body: payload,
      headers: {
        origin,
        cookie: owner.cookie,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(payload)),
      },
    });
    const read = request.text.bind(request);
    vi.spyOn(request, "text").mockImplementationOnce(async () => {
      const value = await read();
      expect(
        (await call("/auth/logout", "POST", undefined, owner.cookie)).status,
      ).toBe(200);
      return value;
    });
    expect((await app.fetch(request)).status).toBe(401);
    expect(
      row(db, "SELECT bio FROM identities WHERE id = ?", owner.id),
    ).toEqual({ bio: "" });
  });

  it("uses canonical numeric and hyphenated usernames across registration, login, discovery and profiles", async () => {
    const owner = await register("7-Paper-2");
    expect(owner.username).toBe("7-paper-2");
    for (const name of [
      "@7-Paper-2",
      "paper_trail",
      "Kay",
      "a--b",
      "-abc",
      "abc-",
    ]) {
      expect(
        (
          await call("/auth/register", "POST", {
            username: name,
            password: secret,
            policy: true,
            permanentUsername: true,
            savedPassword: true,
          })
        ).status,
      ).toBe(400);
    }
    expect(
      (
        await call("/auth/register", "POST", {
          username: "admin-7",
          password: secret,
          policy: true,
          permanentUsername: true,
          savedPassword: true,
        })
      ).status,
    ).toBe(422);
    expect(
      (await (await call("/people/7-PAPER-2")).json()).person.username,
    ).toBe(owner.username);
    expect(
      (await (await call("/people?q=7-PAP")).json()).people.map(
        (p: Person) => p.username,
      ),
    ).toContain(owner.username);
    expect(
      (
        await call("/auth/login", "POST", {
          username: "7-PAPER-2",
          password: secret,
        })
      ).status,
    ).toBe(200);
  });

  it("commits only one account when normalized usernames are registered concurrently", async () => {
    const form = {
      password: secret,
      policy: true,
      permanentUsername: true,
      savedPassword: true,
    };
    const responses = await Promise.all(
      ["2-Aa", "2-aa"].map((username) =>
        call("/auth/register", "POST", { ...form, username }),
      ),
    );
    expect(responses.map((response) => response.status).sort()).toEqual([
      201, 409,
    ]);
    expect(row(db, "SELECT COUNT(*) AS count FROM identities")).toEqual({
      count: 1,
    });
    expect(row(db, "SELECT COUNT(*) AS count FROM sessions")).toEqual({
      count: 1,
    });
  });

  it("requires acknowledgements and rejects a username-derived password", async () => {
    expect(
      (
        await call("/auth/register", "POST", {
          username: "moonware",
          password: secret,
          policy: false,
        })
      ).status,
    ).toBe(400);
    expect(passwordIssue("moonware", `moonware${secret}`)).toMatch(/username/);
    expect(
      passwordIssue("moonware", "Password123!!!Password123!!!Password123!!!"),
    ).toMatch(/common pattern/);
    expect(passwordIssue("moonware", secret)).toBeUndefined();
    expect(
      passwordIssue("moonware", "lagoon velvet oar orchard pewter"),
    ).toBeUndefined();
    expect(passwordIssue("moonware", "small phrase")).toMatch(/20/);
    const corpus = new Set([createHash("sha256").update(secret).digest("hex")]);
    expect(passwordIssue("moonware", secret, corpus)).toMatch(
      /known or commonly used/,
    );
  });

  it("screens new credentials against the optional offline corpus without locking out existing accounts", async () => {
    // Enrolled before the operator enabled screening. All credentials are synthetic.
    const prior = await register("prioruser");
    const corpus = new Set([createHash("sha256").update(secret).digest("hex")]);
    app = createApp(db, origin, () => now, corpus);
    const enroll = (password: string) =>
      call("/auth/register", "POST", {
        username: "newreader",
        password,
        policy: true,
        permanentUsername: true,
        savedPassword: true,
      });
    const expectScreened = async (response: Response) => {
      expect(response.status).toBe(422);
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(await response.json()).toEqual({
        error:
          "This password is known or commonly used. Choose a unique password.",
      });
    };

    await expectScreened(await enroll(secret));
    const accepted = await enroll(replacement);
    expect(accepted.status).toBe(201); // The rejected attempt did not reserve the name.
    const cookie = accepted.headers.get("set-cookie")!.split(";")[0]!;
    await expectScreened(
      await call(
        "/me/password",
        "PUT",
        { current: replacement, next: secret },
        cookie,
      ),
    );
    // Neither the existing session nor its old credential was altered by rejection.
    expect((await call("/me/sessions", "GET", undefined, cookie)).status).toBe(
      200,
    );
    expect(
      (
        await call("/auth/login", "POST", {
          username: "newreader",
          password: replacement,
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await call("/auth/login", "POST", {
          username: prior.username,
          password: secret,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          "/me/password",
          "PUT",
          { current: secret, next: replacement },
          prior.cookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call("/auth/login", "POST", {
          username: prior.username,
          password: replacement,
        })
      ).status,
    ).toBe(200);
  });

  it("uses randomized Argon2id hashes and gives the same failure for unknown usernames", async () => {
    const first = await hashPassword(secret);
    const second = await hashPassword(secret);
    expect(first).not.toBe(second);
    expect(await verifyPassword(first, secret)).toBe(true);
    expect(await verifyPassword(first + "$unexpected", secret)).toBe(false);
    expect(await verifyPassword(second, replacement)).toBe(false);
    await register("moonware");
    const unknown = await call("/auth/login", "POST", {
      username: "unknownuser",
      password: replacement,
    });
    const bad = await call("/auth/login", "POST", {
      username: "moonware",
      password: replacement,
    });
    expect(unknown.status).toBe(401);
    expect(bad.status).toBe(401);
    expect(await unknown.json()).toEqual(await bad.json());
  });

  it("revokes only the requested session, rotates after password change and expires credentials", async () => {
    const owner = await register("moonware");
    const other = await register("pebble");
    const login = await call("/auth/login", "POST", {
      username: owner.username,
      password: secret,
    });
    expect(login.status).toBe(200);
    const old = login.headers
      .getSetCookie()
      .find((value) => value.startsWith("__Host-decognito="))!
      .split(";")[0]!;
    const list = (await (
      await call("/me/sessions", "GET", undefined, owner.cookie)
    ).json()) as {
      sessions: { id: string; current: boolean }[];
    };
    expect(list.sessions).toHaveLength(2);
    const otherSession = list.sessions.find((item) => !item.current)!;
    expect(
      (
        await call(
          `/me/sessions/${otherSession.id}`,
          "DELETE",
          undefined,
          other.cookie,
        )
      ).status,
    ).toBe(404);
    const changed = await call(
      "/me/password",
      "PUT",
      { current: secret, next: replacement },
      owner.cookie,
    );
    expect(changed.status).toBe(200);
    const fresh = changed.headers
      .getSetCookie()
      .find((value) => value.startsWith("__Host-decognito="))!
      .split(";")[0]!;
    for (const cookie of [old, owner.cookie]) {
      expect(
        await (await call("/me", "GET", undefined, cookie)).json(),
      ).toEqual({ account: null });
    }
    expect((await call("/me/sessions", "GET", undefined, fresh)).status).toBe(
      200,
    );
    now += 31 * 86_400_000;
    expect((await call("/me/sessions", "GET", undefined, fresh)).status).toBe(
      401,
    );
  });

  it("applies the exact cooldown sequence on one browser lane without a username-only lock", async () => {
    const limiter = admission(() => now);
    const invalid = async () => false;
    const attempt = () => limiter.login("network", "one", "moonware", invalid);
    for (let index = 0; index < 3; index++)
      expect(await attempt()).toEqual({ ok: false, wait: 0 });
    expect((await attempt()).wait).toBe(300);
    expect(
      await limiter.login("network", "two", "moonware", async () => true),
    ).toEqual({ ok: true, wait: 0 });
    now += 300_000;
    expect((await attempt()).wait).toBe(0);
    expect((await attempt()).wait).toBe(0);
    expect((await attempt()).wait).toBe(3600);
    now += 3_600_000;
    expect((await attempt()).wait).toBe(0);
    expect((await attempt()).wait).toBe(3600);
    now += 3_600_000;
    expect(
      (await limiter.login("network", "one", "moonware", async () => true)).ok,
    ).toBe(true);
    expect((await attempt()).wait).toBe(0);
  });

  it("bounds simultaneous expensive work", async () => {
    const limiter = admission(() => now);
    let release!: () => void;
    const waiting = new Promise<boolean>((resolve) => {
      release = () => resolve(true);
    });
    const first = limiter.login("network", "one", "moonware", () => waiting);
    const second = limiter.login("network", "two", "moonware", () => waiting);
    expect(
      (await limiter.login("network", "one", "moonware", () => waiting)).wait,
    ).toBe(1);
    expect(
      (await limiter.login("network", "three", "moonware", () => waiting)).wait,
    ).toBe(2);
    release();
    expect((await first).ok).toBe(true);
    expect((await second).ok).toBe(true);
  });
});

describe("public discussions", () => {
  it("keeps ownership and self-votes independent of byline formatting", async ({
    onTestFinished,
  }) => {
    const owner = await register("papertrail");
    const reader = await register("quietorbit");
    const id = await publish(owner.cookie);
    const path = `/posts/${id}`;

    // Change only presentation in this test; the real identities and sessions stay intact.
    const project = social.post;
    const byline = vi.spyOn(social, "post").mockImplementation((...args) => {
      const post = project(...args);
      return post && { ...post, author: post.author.toUpperCase() };
    });
    onTestFinished(() => byline.mockRestore());

    const edit = { ...postData, title: "Revised notes" };
    expect((await call(path, "PUT", edit, owner.cookie)).status).toBe(200);
    expect(
      (await call(path + "/vote", "PUT", { value: 1 }, owner.cookie)).status,
    ).toBe(422);
    expect((await call(path, "PUT", edit, reader.cookie)).status).toBe(403);
    expect((await call(path, "DELETE", undefined, reader.cookie)).status).toBe(
      403,
    );
    expect(
      (await call(path + "/vote", "PUT", { value: 1 }, reader.cookie)).status,
    ).toBe(200);
    const publicPayload = await (await call(path)).json();
    expect(publicPayload).toMatchObject({
      post: { id, author: "PAPERTRAIL", title: edit.title, score: 1, vote: 0 },
    });
    expect(JSON.stringify(publicPayload)).not.toContain(owner.id);

    expect(
      (
        await call(
          "/people/quietorbit/block",
          "PUT",
          { active: true },
          owner.cookie,
        )
      ).status,
    ).toBe(200);
    for (const response of [
      await call(path, "PUT", edit, reader.cookie),
      await call(path, "DELETE", undefined, reader.cookie),
      await call(path + "/vote", "PUT", { value: 0 }, reader.cookie),
    ]) {
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        error: "That discussion is unavailable.",
      });
    }
    expect((await call(path, "DELETE", undefined, owner.cookie)).status).toBe(
      200,
    );
    expect((await call(path)).status).toBe(404);
  });

  it("replays a committed publication once per author and draft", async () => {
    const owner = await register("papertrail");
    const other = await register("quietorbit");
    const input = { ...postData, requestId: randomUUID() };
    const responses = await Promise.all(
      [1, 2].map(() => call("/posts", "POST", input, owner.cookie)),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
    const [first, retry] = await Promise.all(responses.map((r) => r.json()));
    expect(retry.id).toBe(first.id);
    expect(row(db, "SELECT COUNT(*) AS n FROM posts")).toEqual({ n: 1 });
    expect(
      (
        await call(
          "/posts",
          "POST",
          { ...input, title: "Another draft" },
          owner.cookie,
        )
      ).status,
    ).toBe(409);
    expect((await call("/posts", "POST", input, other.cookie)).status).toBe(
      201,
    );
    expect(
      (await call(`/posts/${first.id}`, "DELETE", undefined, owner.cookie))
        .status,
    ).toBe(200);
    expect((await call("/posts", "POST", input, owner.cookie)).status).toBe(
      409,
    );
  });

  it("honours a draft receipt after a poll closes, and releases it after 24 hours", async () => {
    const owner = await register("papertrail");
    const input = {
      ...postData,
      type: "Poll",
      options: ["Morning", "Evening"],
      closesAt: new Date(now + 60_000).toISOString(),
      requestId: randomUUID(),
    };
    const id = await publish(owner.cookie, input);
    now += 60_000;
    expect(
      await (await call("/posts", "POST", input, owner.cookie)).json(),
    ).toEqual({ id });
    now += 86_400_000;
    expect(
      (
        await call(
          "/posts",
          "POST",
          { ...postData, requestId: input.requestId },
          owner.cookie,
        )
      ).status,
    ).toBe(201);
    expect(
      (await call("/me", "DELETE", { password: secret }, owner.cookie)).status,
    ).toBe(200);
    expect(row(db, "SELECT COUNT(*) AS n FROM post_requests")).toEqual({
      n: 0,
    });
  });

  it("acknowledges report retries accurately and erases reports with their source", async () => {
    const owner = await register("papertrail");
    const reader = await register("quietorbit");
    const id = await publish(owner.cookie);
    const send = (reason: string) =>
      call(`/posts/${id}/reports`, "POST", { reason }, reader.cookie);
    expect((await send("Example reason")).status).toBe(201);
    expect((await send("Example reason")).status).toBe(200);
    expect((await send("A different reason")).status).toBe(409);
    expect(row(db, "SELECT reason FROM reports WHERE post=?", id)).toEqual({
      reason: "Example reason",
    });
    expect(
      (await call(`/posts/${id}`, "DELETE", undefined, owner.cookie)).status,
    ).toBe(200);
    expect(row(db, "SELECT COUNT(*) AS n FROM reports")).toEqual({ n: 0 });
  });

  it("keeps the private report intake limit isolated by reporter", async () => {
    const author = await register("papertrail");
    const first = await register("quietorbit");
    const second = await register("moonware");
    const posts: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      posts.push(
        await publish(author.cookie, { title: `Field notes ${i + 1}` }),
      );
    }
    const reason = "Synthetic report for an intake contract test.";
    const report = (id: string, cookie: string) =>
      call(`/posts/${id}/reports`, "POST", { reason }, cookie);

    for (const id of posts.slice(0, 5)) {
      expect((await report(id, first.cookie)).status).toBe(201);
    }
    const pending = posts[5]!;
    const refused = await report(pending, first.cookie);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("3600");
    expect((await report(posts[0]!, first.cookie)).status).toBe(200);
    expect(
      row(db, "SELECT COUNT(*) AS n FROM reports WHERE reporter=?", first.id),
    ).toEqual({ n: 5 });

    expect((await report(pending, second.cookie)).status).toBe(201);
    now += 60 * 60_000;
    expect((await report(pending, first.cookie)).status).toBe(201);
    expect(
      row(db, "SELECT COUNT(*) AS n FROM reports WHERE post=?", pending),
    ).toEqual({ n: 2 });
  });

  it("keeps independent reports out of public discussion and profile reads", async () => {
    const author = await register("papertrail");
    const first = await register("quietorbit");
    const second = await register("moonware");
    const id = await publish(author.cookie, { body: "An ordinary question." });
    const thread = `/posts/${id}`;
    expect(
      (
        await call(
          `${thread}/replies`,
          "POST",
          { body: "An ordinary answer." },
          author.cookie,
        )
      ).status,
    ).toBe(201);

    async function readSurfaces(cookie: string) {
      const values: unknown[] = [];
      for (const path of [
        thread,
        "/posts?view=latest",
        `${thread}/replies`,
        `/people/${author.username}`,
        `/people/${first.username}`,
        `/people/${second.username}`,
      ]) {
        const response = await call(path, "GET", undefined, cookie);
        expect(response.status, path).toBe(200);
        values.push(await response.json());
      }
      return values;
    }

    const viewers = ["", author.cookie, first.cookie];
    const before = await Promise.all(viewers.map(readSurfaces));
    const reports = [
      { account: first, reason: "Private context from the first reader." },
      { account: second, reason: "Private context from the second reader." },
    ];
    for (const { account, reason } of reports) {
      const response = await call(
        `${thread}/reports`,
        "POST",
        { reason },
        account.cookie,
      );
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ ok: true });
    }
    expect(
      db
        .prepare(
          "SELECT reporter, reason FROM reports WHERE post = ? ORDER BY reason",
        )
        .all(id),
    ).toEqual(
      reports.map(({ account, reason }) => ({ reporter: account.id, reason })),
    );

    const after = await Promise.all(viewers.map(readSurfaces));
    expect(after).toEqual(before);
    const publicJson = JSON.stringify(after);
    for (const { account, reason } of reports) {
      expect(publicJson).not.toContain(account.id);
      expect(publicJson).not.toContain(reason);
    }
  });

  it("only records reports from signed-in viewers of the discussion", async () => {
    const author = await register("papertrail");
    const reader = await register("quietorbit");
    const id = await publish(author.cookie, { body: "An ordinary question." });
    const report = (cookie: string) =>
      call(
        `/posts/${id}/reports`,
        "POST",
        { reason: "A sample report." },
        cookie,
      );
    expect((await report("")).status).toBe(401);
    expect(
      (
        await call(
          `/people/${reader.username}/block`,
          "PUT",
          { active: true },
          author.cookie,
        )
      ).status,
    ).toBe(200);
    expect((await report(reader.cookie)).status).toBe(404);
    expect(
      row(db, "SELECT COUNT(*) AS n FROM reports WHERE post = ?", id),
    ).toEqual({ n: 0 });
  });

  it("validates report text without rejecting regular Unicode", async () => {
    const owner = await register("papertrail");
    const reader = await register("quietorbit");
    const shortId = await publish(owner.cookie);
    const longId = await publish(owner.cookie, { title: "Second discussion" });
    const send = (id: string, reason: string) =>
      call(`/posts/${id}/reports`, "POST", { reason }, reader.cookie);

    const long = "📝".repeat(500);
    expect((await send(longId, " " + long + " ")).status).toBe(201);
    expect((await send(longId, long)).status).toBe(200);
    expect(row(db, "SELECT reason FROM reports WHERE post=?", longId)).toEqual({
      reason: long,
    });
    for (const reason of [
      "📝abcd" + "\0",
      "📝📝📝📝",
      "\ud800abcd",
      long + "a",
    ]) {
      expect((await send(shortId, reason)).status).toBe(400);
    }
    expect(
      row(db, "SELECT reason FROM reports WHERE post=?", shortId),
    ).toBeUndefined();
    expect((await send(shortId, " 📝abéc ")).status).toBe(201);
    expect(row(db, "SELECT reason FROM reports WHERE post=?", shortId)).toEqual(
      {
        reason: "📝abéc",
      },
    );
  });

  it("keeps saves, interest preferences and individual votes private and restricts edits", async () => {
    const creator = await register("moonware");
    const reader = await register("paperclip");
    const id = await publish(creator.cookie);
    expect(
      (await call(`/posts/${id}`, "PUT", postData, reader.cookie)).status,
    ).toBe(403);
    expect(
      (await call(`/posts/${id}`, "DELETE", undefined, reader.cookie)).status,
    ).toBe(403);
    expect(
      (await call(`/posts/${id}/vote`, "PUT", { value: 1 }, reader.cookie))
        .status,
    ).toBe(200);
    expect(
      (await call(`/posts/${id}/vote`, "PUT", { value: 1 }, reader.cookie))
        .status,
    ).toBe(200);
    expect(
      (
        await call(
          `/posts/${id}/preferences`,
          "PUT",
          { saved: true },
          reader.cookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          "/channels/art",
          "PUT",
          { subscribed: true, pinned: true },
          reader.cookie,
        )
      ).status,
    ).toBe(200);
    const publicPost = (
      (await (await call(`/posts/${id}`)).json()) as { post: Post }
    ).post;
    expect(publicPost).toMatchObject({
      score: 1,
      vote: 0,
      saved: false,
      channels: ["life", "technology"],
    });
    const readerProfile = (
      (await (await call("/people/paperclip")).json()) as { person: Person }
    ).person;
    expect(readerProfile.channels).toEqual([]);
    const saved = (await (
      await call("/posts?view=saved", "GET", undefined, reader.cookie)
    ).json()) as { posts: Post[] };
    expect(saved.posts[0]).toMatchObject({ id, vote: 1, saved: true });
    expect((await call("/posts?view=saved")).status).toBe(401);
  });

  it("keeps polls distinct from regular votes, fixes the question and honours closing", async () => {
    const author = await register("moonware");
    const reader = await register("paperclip");
    const id = await publish(author.cookie, {
      type: "Poll",
      options: ["One", "Two"],
      closesAt: new Date(now + 60_000).toISOString(),
    });
    await Promise.all(
      [0, 1, 1, 0].map(async (position) => {
        expect(
          (
            await call(
              `/posts/${id}/choices`,
              "PUT",
              { position },
              reader.cookie,
            )
          ).status,
        ).toBe(200);
      }),
    );
    const result = (await (await call(`/posts/${id}`)).json()) as {
      post: Post;
    };
    expect(result.post.score).toBe(0);
    expect(
      result.post.poll.reduce((sum, option) => sum + option.votes, 0),
    ).toBe(1);
    expect(result.post.poll.some((option) => option.active)).toBe(false);
    expect(
      (
        await call(
          `/posts/${id}`,
          "PUT",
          { ...postData, title: "Replaced question" },
          author.cookie,
        )
      ).status,
    ).toBe(422);
    now += 60_000;
    expect(
      (
        await call(
          `/posts/${id}/choices`,
          "PUT",
          { position: 1 },
          reader.cookie,
        )
      ).status,
    ).toBe(409);
  });

  it("enforces asymmetric and mutual friendship plus two-way authenticated blocking", async () => {
    const author = await register("moonware");
    const reader = await register("paperclip");
    const id = await publish(author.cookie);
    const friend = (name: string, cookie: string) =>
      call(`/people/${name}/friend`, "PUT", { active: true }, cookie);
    expect((await friend(author.username, reader.cookie)).status).toBe(200);
    const getProfile = async () =>
      (
        (await (
          await call("/people/moonware", "GET", undefined, reader.cookie)
        ).json()) as { person: Person }
      ).person;
    expect(await getProfile()).toMatchObject({
      friends: 1,
      added: true,
      mutual: false,
    });
    expect((await friend(reader.username, author.cookie)).status).toBe(200);
    expect(await getProfile()).toMatchObject({
      friends: 1,
      added: true,
      mutual: true,
    });
    expect(
      (
        await call(
          "/people/paperclip/block",
          "PUT",
          { active: true },
          author.cookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (await call(`/posts/${id}`, "GET", undefined, reader.cookie)).status,
    ).toBe(404);
    expect(
      (
        await call(
          `/posts/${id}/replies`,
          "POST",
          { body: "Should be refused" },
          reader.cookie,
        )
      ).status,
    ).toBe(404);
    expect((await call(`/posts/${id}`)).status).toBe(200);
    expect((await friend(author.username, reader.cookie)).status).toBe(404);
  });

  it("classifies questions as unanswered only when their visible reply count is zero", async () => {
    const author = await register("moonware");
    const viewer = await register("paperclip");
    const replier = await register("quietorbit");
    const id = await publish(author.cookie);

    async function check(cookie: string, count: number, unanswered: boolean) {
      const path = "/posts?view=latest";
      const all = await call(path, "GET", undefined, cookie);
      const filtered = await call(
        path + "&status=unanswered",
        "GET",
        undefined,
        cookie,
      );
      expect(all.status).toBe(200);
      expect(filtered.status).toBe(200);
      expect((await all.json()) as { posts: Post[] }).toMatchObject({
        posts: [{ id, replies: count }],
      });
      expect((await filtered.json()) as { posts: Post[] }).toMatchObject({
        posts: unanswered ? [{ id, replies: count }] : [],
      });
    }

    async function addReply(cookie: string) {
      const result = await call(
        `/posts/${id}/replies`,
        "POST",
        { body: "An ordinary answer" },
        cookie,
      );
      expect(result.status).toBe(201);
      return ((await result.json()) as { id: string }).id;
    }

    const block = (
      owner: typeof viewer,
      target: typeof replier,
      active: boolean,
    ) =>
      call(`/people/${target.username}/block`, "PUT", { active }, owner.cookie);

    await check(viewer.cookie, 0, true);
    const first = await addReply(replier.cookie);
    await check(viewer.cookie, 1, false);

    expect((await block(viewer, replier, true)).status).toBe(200);
    await check(viewer.cookie, 0, true);
    await check("", 1, false);

    expect((await block(viewer, replier, false)).status).toBe(200);
    expect((await block(replier, viewer, true)).status).toBe(200);
    await check(viewer.cookie, 0, true);

    const second = await addReply(author.cookie);
    await check(viewer.cookie, 1, false);
    expect(
      (
        await call(
          `/posts/${id}/replies/${second}`,
          "DELETE",
          undefined,
          author.cookie,
        )
      ).status,
    ).toBe(200);
    await check(viewer.cookie, 0, true);
    await check("", 1, false);

    expect(
      (
        await call(
          `/posts/${id}/replies/${first}`,
          "DELETE",
          undefined,
          replier.cookie,
        )
      ).status,
    ).toBe(200);
    await check("", 0, true);

    expect(
      (
        await call(
          `/posts/${id}`,
          "PUT",
          { ...postData, solved: true },
          author.cookie,
        )
      ).status,
    ).toBe(200);
    await check(viewer.cookie, 0, false);
  });

  it("indexes replies, preserves children of removed replies and removes deleted posts from FTS", async () => {
    const author = await register("moonware");
    const reader = await register("paperclip");
    const id = await publish(author.cookie);
    const reply = await call(
      `/posts/${id}/replies`,
      "POST",
      { body: "Gardenias by the gate" },
      reader.cookie,
    );
    expect(reply.status).toBe(201);
    const { id: parent } = (await reply.json()) as { id: string };
    expect(
      (
        await call(
          `/posts/${id}/replies`,
          "POST",
          { body: "Good to know", parent },
          author.cookie,
        )
      ).status,
    ).toBe(201);
    async function search(q: string) {
      return ((await (await call(`/posts?q=${q}`)).json()) as { posts: Post[] })
        .posts;
    }
    expect(await search("Gardenias")).toHaveLength(1);
    expect(
      (
        await call(
          `/posts/${id}/replies/${parent}`,
          "DELETE",
          undefined,
          reader.cookie,
        )
      ).status,
    ).toBe(200);
    const replies = (
      (await (await call(`/posts/${id}/replies`)).json()) as {
        replies: Reply[];
      }
    ).replies;
    expect(replies).toHaveLength(2);
    expect(replies.find((reply) => reply.id === parent)).toMatchObject({
      author: null,
      body: "",
    });
    expect(replies.find((reply) => reply.parent === parent)?.body).toBe(
      "Good to know",
    );
    expect(await search("Gardenias")).toHaveLength(0);
    expect(await search("Field")).toHaveLength(1);
    expect(
      (await call(`/posts/${id}`, "DELETE", undefined, author.cookie)).status,
    ).toBe(200);
    expect(await search("Field")).toHaveLength(0);
  });
});
