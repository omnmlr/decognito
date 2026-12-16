import { createServer } from "node:net";
import { request as httpRequest } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/db.ts";

const launcher = fileURLToPath(new URL("../server/index.ts", import.meta.url));

const configuredOrigin = "https://discussion.example";
const shell = "<!doctype html><title>Release fixture</title>";
function proxySideHttp(
  address: string,
  path: string,
  headers: Record<string, string>,
  body?: object,
) {
  // Simulate the owned proxy's normal origin-preserving request. Fetch
  // recomputes Host from the private listener URL; core HTTP retains it.
  return new Promise<Response>((resolve, reject) => {
    const encoded = body ? JSON.stringify(body) : undefined;
    const req = httpRequest(
      new URL("http://" + address + path),
      {
        method: encoded ? "POST" : "GET",
        headers: {
          ...headers,
          ...(encoded
            ? { "Content-Length": String(Buffer.byteLength(encoded)) }
            : {}),
        },
        signal: AbortSignal.timeout(3000),
      },
      (res) => {
        const parts: Buffer[] = [];
        res.on("data", (chunk) => parts.push(Buffer.from(chunk)));
        res.on("error", reject);
        res.on("end", () => {
          const responseHeaders = new Headers();
          for (let i = 0; i < res.rawHeaders.length; i += 2)
            responseHeaders.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
          resolve(
            new Response(Buffer.concat(parts), {
              headers: responseHeaders,
              status: res.statusCode ?? 500,
            }),
          );
        });
      },
    );
    req.on("error", reject);
    req.end(encoded);
  });
}

const credentials = {
  username: "synthetic-reader",
  password: "Z7a!!yRQz5NmeL#U43?qqv",
};
function enrollment(username: string) {
  return {
    ...credentials,
    username,
    policy: true,
    permanentUsername: true,
    savedPassword: true,
  };
}

function registeredSession(response: Response) {
  const cookie = response.headers
    .getSetCookie()
    .find((value) => value.startsWith("__Host-decognito="));
  if (!cookie) throw new Error("Missing synthetic session cookie.");
  return cookie.split(";")[0]!;
}

async function enroll(dbPath: string, username: string) {
  const db = openDatabase(dbPath);
  try {
    const local = "https://localhost";
    const source = createApp(db, local);
    const response = await source.request(local + "/api/v1/auth/register", {
      method: "POST",
      headers: { Origin: local, "Content-Type": "application/json" },
      body: JSON.stringify(enrollment(username)),
    });
    expect(response.status).toBe(201);
    return registeredSession(response);
  } finally {
    db.close();
  }
}

function releaseEnvironment(
  dbPath: string,
  overrides: Record<string, string> = {},
) {
  return {
    HOST: "127.0.0.1",
    PORT: "0",
    DECOGNITO_ORIGIN: configuredOrigin,
    DECOGNITO_DB: dbPath,
    DECOGNITO_ANONYMOUS_PREVIEW: "1",
    ...overrides,
  };
}

type Listener = (path: string, init?: RequestInit) => Promise<Response>;
async function withListener<T>(
  directory: string,
  run: (at: Listener, address: string) => Promise<T>,
  overrides: Record<string, string> = {},
) {
  const signal = AbortSignal.timeout(7_000);
  const child = spawn(
    process.execPath,
    ["--no-use-env-proxy", "--disable-warning=ExperimentalWarning", launcher],
    {
      cwd: directory,
      env: releaseEnvironment(join(directory, "release.sqlite"), overrides),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  try {
    let stdout = "";
    let stderr = "";
    child.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    const listening = await new Promise<string>((resolve, reject) => {
      const abort = () => reject(new Error("Release listener did not start."));
      signal.addEventListener("abort", abort, { once: true });
      child.once("error", reject);
      child.once("exit", (code) => {
        reject(new Error(`Release listener exited (${code}): ${stderr}`));
      });
      child.stdout.on("data", (data: Buffer) => {
        stdout += data.toString();
        const address = /Decognito listening on (127\.0\.0\.1:\d+)/.exec(
          stdout,
        )?.[1];
        if (address) {
          signal.removeEventListener("abort", abort);
          resolve(address);
        }
      });
    });

    return await run(
      (path, init) => fetch(`http://${listening}${path}`, { ...init, signal }),
      listening,
    );
  } finally {
    if (
      child.exitCode === null &&
      child.signalCode === null &&
      child.pid !== undefined
    ) {
      const exited = once(child, "exit", {
        signal: AbortSignal.timeout(2_000),
      });
      try {
        child.kill("SIGTERM");
        await exited;
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          const stopped = once(child, "exit", {
            signal: AbortSignal.timeout(2_000),
          });
          child.kill("SIGKILL");
          await stopped;
        }
      }
    }
  }
}

async function withRelease(
  run: (directory: string, dbPath: string) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), "decognito-release-test-"));
  try {
    // Unit CI precedes the Vite build. Browser CI covers the compiled UI.
    await mkdir(join(directory, "dist"));
    await writeFile(join(directory, "dist/index.html"), shell);
    await run(directory, join(directory, "release.sqlite"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

it("preserves the release privacy gates through the real loopback listener", async () => {
  await withRelease(async (directory, dbPath) => {
    await enroll(dbPath, credentials.username);
    await withListener(directory, async (at) => {
      const checkReleaseHeaders = (response: Response) => {
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        expect(response.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
        expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
        expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
        expect(response.headers.get("Strict-Transport-Security")).toBe(
          "max-age=31536000",
        );
        expect(response.headers.get("Content-Security-Policy")).toContain(
          "frame-ancestors 'none'",
        );
        expect(response.headers.get("X-Frame-Options")).toBe("DENY");
        expect(response.headers.get("Permissions-Policy")).toContain(
          "camera=()",
        );
      };

      const landing = await at("/", { headers: { Accept: "text/html" } });
      expect(landing.status).toBe(200);
      expect(await landing.text()).toBe(shell);
      checkReleaseHeaders(landing);

      const status = await at("/api/v1/status");
      expect(status.status).toBe(200);
      expect(await status.json()).toEqual({
        anonymousPublishing: false,
        registrationOpen: false,
        previewData: false,
      });
      checkReleaseHeaders(status);

      const registration = await at("/api/v1/auth/register", {
        method: "POST",
        headers: {
          Origin: configuredOrigin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(enrollment("another-reader")),
      });
      expect(registration.status).toBe(403);
      expect(registration.headers.get("Set-Cookie")).toBeNull();
      expect(await registration.json()).toEqual({
        error: "New registrations are closed right now.",
      });
      checkReleaseHeaders(registration);

      const login = await at("/api/v1/auth/login", {
        method: "POST",
        headers: {
          Origin: configuredOrigin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(credentials),
      });
      expect(login.status).toBe(200);
      expect(await login.json()).toEqual({ ok: true });
      checkReleaseHeaders(login);
      const cookies = login.headers.getSetCookie();
      expect(cookies).toHaveLength(2);
      expect(cookies.every((cookie) => cookie.includes("; Secure"))).toBe(true);
      const sessionCookie = cookies
        .map((cookie) => cookie.split(";")[0])
        .find((cookie) => cookie?.startsWith("__Host-decognito="));
      if (!sessionCookie) throw new Error("Missing synthetic session cookie.");

      const account = await at("/api/v1/me", {
        headers: { Cookie: sessionCookie },
      });
      expect(account.status).toBe(200);
      expect((await account.json()).account.username).toBe(
        credentials.username,
      );
      checkReleaseHeaders(account);
    });
  });
}, 10_000);

it("keeps API and static misses out of the release shell and cache", async () => {
  await withRelease(async (directory) => {
    await mkdir(join(directory, "dist/assets"));
    await mkdir(join(directory, "dist/brand"));
    await withListener(directory, async (at) => {
      for (const method of ["GET", "HEAD"]) {
        const navigation = { method, headers: { Accept: "text/html" } };
        for (const path of [
          "/assets",
          "/assets/",
          "/assets/missing.js",
          "/brand",
          "/brand/",
          "/brand/missing.svg",
          "/third-party-notices.txt",
        ]) {
          const miss = await at(path, navigation);
          expect(miss.status, path).toBe(404);
          expect(miss.headers.get("Cache-Control"), path).toBe("no-store");
          const body = await miss.text();
          expect(body, path).not.toBe(shell);
          if (method === "HEAD") expect(body, path).toBe("");
        }
        for (const path of [
          "/api",
          "/api/",
          "/api/v1/missing",
          "/api/v2/missing",
        ]) {
          const miss = await at(path, navigation);
          expect(miss.status, path).toBe(404);
          expect(miss.headers.get("Cache-Control"), path).toBe("no-store");
          expect(miss.headers.get("Content-Type"), path).toContain(
            "application/json",
          );
          if (method === "HEAD") expect(await miss.text(), path).toBe("");
          else expect((await miss.json()).error, path).toBeTypeOf("string");
        }
        for (const path of [
          "/@ordinary-reader",
          "/assets-place",
          "/brands",
          "/apiary",
        ]) {
          const page = await at(path, navigation);
          expect(page.status, path).toBe(200);
          expect(page.headers.get("Content-Type"), path).toContain("text/html");
          expect(page.headers.get("Cache-Control"), path).toBe("no-store");
          expect(await page.text(), path).toBe(method === "HEAD" ? "" : shell);
        }
      }
    });
  });
}, 10_000);

it("preserves an owner’s session revocation, an unrelated session, its privacy choice and closed enrollment across a service restart", async () => {
  await withRelease(async (directory, dbPath) => {
    const owner = await enroll(dbPath, "restart-owner");
    const reader = await enroll(dbPath, "restart-reader");
    const account = async (at: Listener, cookie: string) => {
      const response = await at("/api/v1/me", { headers: { Cookie: cookie } });
      expect(response.status).toBe(200);
      return (await response.json()).account;
    };
    await withListener(directory, async (at) => {
      expect((await account(at, owner)).username).toBe("restart-owner");
      const preference = await at("/api/v1/me/profile-privacy", {
        method: "PUT",
        headers: {
          Cookie: reader,
          Origin: configuredOrigin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ hideScore: true }),
      });
      expect(preference.status).toBe(200);
      const list = await at("/api/v1/me/sessions", {
        headers: { Cookie: owner },
      });
      expect(list.status).toBe(200);
      const { sessions } = await list.json();
      expect(sessions).toHaveLength(1);
      expect(sessions[0].current).toBe(true);
      const revoked = await at("/api/v1/me/sessions/" + sessions[0].id, {
        method: "DELETE",
        headers: { Cookie: owner, Origin: configuredOrigin },
      });
      expect(revoked.status).toBe(200);
      expect(await revoked.json()).toEqual({ ok: true });
      expect(await account(at, owner)).toBeNull();
    });

    // The previous process has exited. No file copying, reseeding or new login.
    await withListener(directory, async (at) => {
      expect(await account(at, owner)).toBeNull();
      expect((await account(at, reader)).username).toBe("restart-reader");
      const privacy = await at("/api/v1/me/profile-privacy", {
        headers: { Cookie: reader },
      });
      expect(privacy.status).toBe(200);
      expect(await privacy.json()).toEqual({ hideScore: true });
      const signup = await at("/api/v1/auth/register", {
        method: "POST",
        headers: {
          Origin: configuredOrigin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(enrollment("restart-new")),
      });
      expect(signup.status).toBe(403);
      expect(signup.headers.get("Set-Cookie")).toBeNull();
    });
  });
}, 15_000);

it("expires only stale post and reply receipts on startup before the first retry", async () => {
  await withRelease(async (directory, database) => {
    const origin = "https://localhost";
    const env = { DECOGNITO_ORIGIN: origin, DECOGNITO_ANONYMOUS_PREVIEW: "0" };
    const headers = { Origin: origin, "Content-Type": "application/json" };
    const drafts = (title: string) => ({
      post: {
        requestId: randomUUID(),
        type: "Discussion",
        title,
        body: "Field notes.",
        channels: ["life"],
      },
      reply: { requestId: randomUUID(), body: "One observation." },
    });
    const publish = async (
      at: Listener,
      cookie: string,
      input: ReturnType<typeof drafts>,
      status: 201 | 200,
    ) => {
      const send = async (path: string, data: object) => {
        const result = await at(path, {
          method: "POST",
          headers: { ...headers, Cookie: cookie },
          body: JSON.stringify(data),
        });
        expect(result.status).toBe(status);
        const { id } = await result.json();
        if (typeof id !== "string") throw new Error("Missing publication ID.");
        return id;
      };
      const post = await send("/api/v1/posts", input.post);
      const reply = await send(
        "/api/v1/posts/" + post + "/replies",
        input.reply,
      );
      return { post, reply };
    };

    const current = drafts("Recent notes");
    const { cookie, older, recent } = await withListener(
      directory,
      async (at) => {
        // The real launcher creates the database. Only this loopback origin can enroll here.
        const signup = await at("/api/v1/auth/register", {
          method: "POST",
          headers,
          body: JSON.stringify(enrollment("field-writer")),
        });
        expect(signup.status).toBe(201);
        const cookie = registeredSession(signup);
        const older = await publish(at, cookie, drafts("Older notes"), 201);
        const recent = await publish(at, cookie, current, 201);
        return { cookie, older, recent };
      },
      env,
    );

    // Only age one receipt of each kind, with the disposable service stopped.
    {
      using fixture = new DatabaseSync(database);
      expect(
        fixture
          .prepare("UPDATE post_requests SET expires_at = 1 WHERE post = ?")
          .run(older.post).changes,
      ).toBe(1);
      expect(
        fixture
          .prepare("UPDATE reply_requests SET expires_at = 1 WHERE reply = ?")
          .run(older.reply).changes,
      ).toBe(1);
    }

    await withListener(
      directory,
      async (at) => {
        // A publication also sweeps expired receipts, so inspect before any API write.
        {
          using reader = new DatabaseSync(database, { readOnly: true });
          expect(
            reader.prepare("SELECT post FROM post_requests").all(),
          ).toEqual([{ post: recent.post }]);
          expect(
            reader.prepare("SELECT reply FROM reply_requests").all(),
          ).toEqual([{ reply: recent.reply }]);
        }
        expect(await publish(at, cookie, current, 200)).toEqual(recent);
        const feed = await at("/api/v1/posts");
        expect(feed.status).toBe(200);
        expect((await feed.json()).posts).toHaveLength(2);
        for (const { post, reply } of [older, recent]) {
          const result = await at("/api/v1/posts/" + post + "/replies");
          expect(result.status).toBe(200);
          expect((await result.json()).replies).toEqual([
            expect.objectContaining({ id: reply, body: "One observation." }),
          ]);
        }
      },
      env,
    );
  });
}, 15_000);

// No existing app account or user input is involved. The deliberately unversioned
// SQLite fixture would be migrated on open, so byte equality detects accidental opens.
const invalidInputs: [string, Record<string, string>, string][] = [
  ["missing build", {}, "needs a readable dist/index.html"],
  ["empty build", {}, "needs a nonempty dist/index.html"],
  ["missing corpus", { DECOGNITO_PASSWORD_BLOCKLIST: "absent.txt" }, "ENOENT"],
  [
    "invalid corpus",
    { DECOGNITO_PASSWORD_BLOCKLIST: "invalid.txt" },
    "one SHA-256 hex digest per line",
  ],
  ["invalid port", { PORT: "65536" }, "PORT must be a decimal integer"],
  ["fractional port", { PORT: "0.5" }, "PORT must be a decimal integer"],
  [
    "invalid origin",
    { DECOGNITO_ORIGIN: "http://discussion.example" },
    "DECOGNITO_ORIGIN must be an HTTPS origin",
  ],
];

it.each(invalidInputs)(
  "rejects %s before touching fresh or existing storage",
  async (name, overrides, reason) => {
    await withRelease(async (directory) => {
      if (name === "missing build")
        await rm(join(directory, "dist/index.html"));
      if (name === "empty build")
        await writeFile(join(directory, "dist/index.html"), "  \n");
      if (name === "invalid corpus")
        await writeFile(
          join(directory, "invalid.txt"),
          "synthetic invalid digest",
        );
      const existing = join(directory, "existing");
      const fresh = join(directory, "fresh");
      await mkdir(existing);
      const previous = join(existing, "release.sqlite");
      const fixture = new DatabaseSync(previous);
      try {
        fixture.exec(
          "CREATE TABLE synthetic_marker (value INTEGER); INSERT INTO synthetic_marker VALUES (1);",
        );
      } finally {
        fixture.close();
      }
      const before = await readFile(previous);
      for (const database of [join(fresh, "release.sqlite"), previous]) {
        const result = spawnSync(
          process.execPath,
          [
            "--no-use-env-proxy",
            "--disable-warning=ExperimentalWarning",
            launcher,
          ],
          {
            cwd: directory,
            env: releaseEnvironment(database, overrides),
            encoding: "utf8",
            timeout: 6_000,
          },
        );
        expect(result.error).toBeUndefined();
        expect(result.signal).toBeNull();
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(reason);
        expect(result.stdout).not.toContain("Decognito listening");
      }
      await expect(readdir(fresh)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readdir(existing)).toEqual(["release.sqlite"]);
      expect((await readFile(previous)).equals(before)).toBe(true);
    });
  },
  20_000,
);

it("starts fresh with valid release inputs and keeps registration and ranking preview closed", async () => {
  await withRelease(async (directory, database) => {
    await writeFile(join(directory, "corpus.txt"), "a".repeat(64) + "\n");
    await withListener(
      directory,
      async (at) => {
        const landing = await at("/", { headers: { Accept: "text/html" } });
        expect(landing.status).toBe(200);
        expect(await landing.text()).toBe(shell);
        const status = await at("/api/v1/status");
        expect(status.status).toBe(200);
        expect(await status.json()).toEqual({
          anonymousPublishing: false,
          registrationOpen: false,
          previewData: false,
        });
        expect((await at("/api/v1/preview/interests/opportunity")).status).toBe(
          404,
        );
        const registration = await at("/api/v1/auth/register", {
          method: "POST",
          headers: {
            Origin: configuredOrigin,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(enrollment("synthetic-candidate")),
        });
        expect(registration.status).toBe(403);
        expect(registration.headers.get("Set-Cookie")).toBeNull();
      },
      {
        DECOGNITO_PASSWORD_BLOCKLIST: "corpus.txt",
        DECOGNITO_RANKING_PREVIEW: "1",
      },
    );
    const created = new DatabaseSync(database, { readOnly: true });
    try {
      expect(
        created.prepare("SELECT count(*) AS total FROM identities").get()
          ?.total,
      ).toBe(0);
    } finally {
      created.close();
    }
  });
}, 12_000);

it("keeps local development independent of the compiled shell", async () => {
  await withRelease(async (directory) => {
    await rm(join(directory, "dist/index.html"));
    await withListener(
      directory,
      async (at) => {
        const status = await at("/api/v1/status");
        expect(status.status).toBe(200);
        expect((await status.json()).previewData).toBe(false);
        expect(
          (await at("/", { headers: { Accept: "text/html" } })).status,
        ).toBe(404);
      },
      { DECOGNITO_DEV: "1", DECOGNITO_ORIGIN: "http://localhost:3000" },
    );
  });
}, 12_000);

it("leaves fresh and existing storage untouched when another listener owns the port", async () => {
  await withRelease(async (directory, existing) => {
    const fixture = new DatabaseSync(existing);
    fixture.exec("CREATE TABLE synthetic_marker(value INTEGER)");
    fixture.close();
    const before = await readFile(existing);
    const fresh = join(directory, "not-created", "release.sqlite");
    const holder = createServer();
    try {
      holder.listen(0, "127.0.0.1");
      await once(holder, "listening");
      const address = holder.address();
      if (!address || typeof address === "string")
        throw new Error("No test port");
      for (const database of [existing, fresh]) {
        const result = spawnSync(process.execPath, [launcher], {
          cwd: directory,
          env: releaseEnvironment(database, { PORT: String(address.port) }),
          encoding: "utf8",
          timeout: 6000,
        });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("EADDRINUSE");
        expect(result.stdout).not.toContain("Decognito listening");
      }
      expect(await readFile(existing)).toEqual(before);
      expect((await readdir(directory)).sort()).toEqual([
        "dist",
        "release.sqlite",
      ]);
    } finally {
      holder.close();
    }
  });
}, 15_000);

it("releases the requested address without announcing readiness when storage cannot open", async () => {
  await withRelease(async (directory) => {
    const reserved = createServer();
    reserved.listen(0, "127.0.0.1");
    await once(reserved, "listening");
    const address = reserved.address();
    if (!address || typeof address === "string")
      throw new Error("No test port");
    const closed = once(reserved, "close");
    reserved.close();
    await closed;
    const blocker = join(directory, "not-a-directory");
    await writeFile(blocker, "synthetic");
    const result = spawnSync(process.execPath, [launcher], {
      cwd: directory,
      env: releaseEnvironment(join(blocker, "release.sqlite"), {
        PORT: String(address.port),
      }),
      encoding: "utf8",
      timeout: 6000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain("Decognito listening");
    expect(await readFile(blocker, "utf8")).toBe("synthetic");
    // A normal launch can immediately own the same address and answer.
    await withListener(
      directory,
      async (at) => {
        expect((await at("/api/v1/status")).status).toBe(200);
      },
      { PORT: String(address.port) },
    );
  });
}, 12_000);

it.skipIf(process.platform === "win32")(
  "runs account enrollment and anonymous recovery through the opted-in HTTPS-origin release API",
  async () => {
    await withRelease(async (directory) => {
      const proxyCredential = Buffer.alloc(32, 14).toString("base64url");
      const tokenFile = join(directory, "proxy-token");
      await writeFile(tokenFile, proxyCredential, { mode: 0o400 });
      const secret = Buffer.alloc(32, 45).toString("base64url");
      const options = {
        DECOGNITO_BETA_REGISTRATION: "1",
        DECOGNITO_BETA_ANONYMOUS: "1",
        DECOGNITO_PROXY_TOKEN_FILE: tokenFile,
        DECOGNITO_MODERATION_SECRET_SHA256: createHash("sha256")
          .update(secret)
          .digest("hex"),
      };
      const runTrusted = <T>(
        run: (at: Listener) => Promise<T>,
        overrides: Record<string, string>,
      ) =>
        withListener(
          directory,
          (at) =>
            run((path, init) => {
              const headers = new Headers(init?.headers);
              headers.set("X-Decognito-Client-IP", "192.0.2.8");
              headers.set("X-Decognito-Proxy-Token", proxyCredential);
              return at(path, { ...init, headers });
            }),
          overrides,
        );
      function post(at: Listener, path: string, input: object, cookie = "") {
        return at("/api/v1" + path, {
          method: "POST",
          headers: {
            Origin: configuredOrigin,
            "Content-Type": "application/json",
            ...(cookie ? { Cookie: cookie } : {}),
          },
          body: JSON.stringify(input),
        });
      }
      const { author, discussionId } = await runTrusted(async (at) => {
        expect(await (await at("/api/v1/status")).json()).toMatchObject({
          registrationOpen: true,
          anonymousPublishing: true,
        });
        async function register(handle: string) {
          const res = await post(at, "/auth/register", enrollment(handle));
          expect(res.status).toBe(201);
          const { account } = await res.json();
          return { ...account, cookie: registeredSession(res) };
        }
        const author = await register("masked-fern");
        const reader = await register("hidden-orbit");
        const input = {
          title: "Synthetic beta discussion",
          body: "A private test run with public-shaped evidence.",
          type: "Discussion",
          channels: ["technology"],
          requestId: randomUUID(),
        };
        const created = await post(
          at,
          "/anonymous/posts",
          input,
          author.cookie,
        );
        expect(created.status).toBe(201);
        const { id: discussionId } = await created.json();
        const replay = await post(at, "/anonymous/posts", input, author.cookie);
        expect(replay.status).toBe(200);
        expect(await replay.json()).toEqual({ id: discussionId });
        expect((await post(at, "/posts", input, author.cookie)).status).toBe(
          409,
        );

        const reply = { body: "A neutral reply.", requestId: randomUUID() };
        const replyPath = "/anonymous/posts/" + discussionId + "/replies";
        const posted = await post(at, replyPath, reply, reader.cookie);
        expect(posted.status).toBe(201);
        const replayed = await post(at, replyPath, reply, reader.cookie);
        expect(replayed.status).toBe(200);
        expect(await replayed.json()).toEqual(await posted.json());

        const guestThread = await (
          await at("/api/v1/posts/" + discussionId)
        ).json();
        expect(guestThread.post).toMatchObject({
          author: "nobody",
          authorKind: "anonymous",
          canManage: false,
        });
        const guestReplies = await (
          await at("/api/v1/posts/" + discussionId + "/replies")
        ).json();
        expect(guestReplies.replies).toHaveLength(1);
        expect(guestReplies.replies[0]).toMatchObject({
          author: "nobody",
          authorKind: "anonymous",
          canManage: false,
        });
        const visible = JSON.stringify([guestThread, guestReplies]);
        for (const account of [author, reader]) {
          expect(visible).not.toContain(account.id);
          expect(visible).not.toContain(account.username);
        }
        const admin = await post(at, "/admin/session", { secret });
        expect(admin.status).toBe(200);
        const cookie = admin.headers.getSetCookie()[0]?.split(";")[0];
        expect(cookie).toMatch(/^__Host-decognito-admin=/);
        const paused = await at("/api/v1/admin/controls/registration", {
          method: "PUT",
          headers: {
            Origin: configuredOrigin,
            "Content-Type": "application/json",
            Cookie: cookie!,
          },
          body: JSON.stringify({
            paused: true,
            secret,
            reason: "Synthetic rehearsal pause",
          }),
        });
        expect(paused.status).toBe(200);
        expect(await (await at("/api/v1/status")).json()).toMatchObject({
          registrationOpen: false,
          anonymousPublishing: true,
        });
        expect(
          (await post(at, "/auth/register", enrollment("closed-in-rehearsal")))
            .status,
        ).toBe(403);
        return { author, discussionId };
      }, options);
      // Closing enrollment does not close the anonymous route or remove the
      // existing session. The restarted release reads the same durable SQLite.
      await runTrusted(
        async (at) => {
          expect(await (await at("/api/v1/status")).json()).toMatchObject({
            registrationOpen: false,
            anonymousPublishing: true,
          });
          expect(
            (await post(at, "/auth/register", enrollment("not-enrolled")))
              .status,
          ).toBe(403);
          expect(
            await (
              await at("/api/v1/me", { headers: { Cookie: author.cookie } })
            ).json(),
          ).toMatchObject({ account: { username: "masked-fern" } });
          const posted = await post(
            at,
            "/anonymous/posts/" + discussionId + "/replies",
            { body: "A reply after restart.", requestId: randomUUID() },
            author.cookie,
          );
          expect(posted.status).toBe(201);
        },
        { ...options, DECOGNITO_BETA_REGISTRATION: "0" },
      );
    });
  },
  15_000,
);
it.skipIf(process.platform === "win32")(
  "accepts a normal API session and JSON body through the direct proxy boundary",
  async () => {
    await withRelease(async (directory, dbPath) => {
      await enroll(dbPath, credentials.username);
      const token = Buffer.alloc(32, 35).toString("base64url");
      const tokenFile = join(directory, "proxy-token");
      await writeFile(tokenFile, token, { mode: 0o400 });
      await withListener(
        directory,
        async (at) => {
          const trusted = {
            "X-Decognito-Client-IP": "192.0.2.8",
            "X-Decognito-Proxy-Token": token,
          };
          const direct = await at("/api/v1/status");
          expect(direct.status).toBe(403);
          expect(direct.headers.get("cache-control")).toBe("no-store");
          expect(
            (await at("/api/v1/status", { headers: trusted })).status,
          ).toBe(200);
          const response = await at("/api/v1/auth/login", {
            method: "POST",
            headers: {
              ...trusted,
              Origin: configuredOrigin,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(credentials),
          });
          expect(response.status).toBe(200);
          expect(response.headers.getSetCookie().join(" ")).toContain("Secure");
          expect(await response.text()).not.toContain(token);
        },
        { DECOGNITO_PROXY_TOKEN_FILE: tokenFile },
      );
    });
  },
);

it("admits only the exact private messaging rehearsal through its local TLS proxy boundary", async () => {
  await withRelease(async (directory, dbPath) => {
    const accountCookie = await enroll(dbPath, credentials.username);
    const proxyToken = randomBytes(32).toString("base64url");
    const proxyPath = join(directory, "proxy-token");
    const matrixToken = join(directory, "matrix-token");
    await writeFile(proxyPath, proxyToken, { mode: 0o600 });
    await writeFile(matrixToken, randomBytes(32).toString("hex"), {
      mode: 0o600,
    });
    const rehearsal = "https://127.0.0.1:3443";
    const opts = {
      DECOGNITO_ORIGIN: rehearsal,
      DECOGNITO_PROXY_TOKEN_FILE: proxyPath,
      DECOGNITO_PRIVATE_MESSAGES_PREVIEW: "1",
      DECOGNITO_PRIVATE_MESSAGES_HTTPS_REHEARSAL: "1",
      DECOGNITO_PRIVATE_MESSAGES_DB: join(directory, "private.sqlite"),
      DECOGNITO_PRIVATE_MATRIX_ORIGIN: "http://127.0.0.1:3472",
      DECOGNITO_PRIVATE_MATRIX_SERVER: "isolated.invalid",
      DECOGNITO_PRIVATE_MATRIX_APPSERVICE_TOKEN_FILE: matrixToken,
      DECOGNITO_BETA_REGISTRATION: "1",
      DECOGNITO_BETA_ANONYMOUS: "1",
    };
    await withListener(
      directory,
      async (at, address) => {
        const direct = await at("/", { headers: { Accept: "text/html" } });
        expect(direct.status).toBe(403);
        expect(direct.headers.get("Cache-Control")).toBe("no-store");
        expect((await at("/api/v1/private/messages/status")).status).toBe(403);
        const headers = {
          Host: new URL(rehearsal).host,
          "X-Decognito-Proxy-Token": proxyToken,
          "X-Decognito-Client-IP": "127.0.0.1",
          Accept: "text/html",
        };
        const landing = await proxySideHttp(address, "/", headers);
        expect(landing.status).toBe(200);
        expect(await landing.text()).toBe(shell);
        expect(landing.headers.get("Content-Security-Policy")).toContain(
          "'wasm-unsafe-eval'",
        );
        expect(landing.headers.get("X-Decognito-Proxy-Token")).toBeNull();
        const check = await proxySideHttp(
          address,
          "/api/v1/private/messages/status",
          headers,
        );
        expect(await check.json()).toEqual({ enabled: true });
        const status = await proxySideHttp(address, "/api/v1/status", headers);
        expect(await status.json()).toEqual({
          registrationOpen: false,
          anonymousPublishing: false,
          previewData: false,
        });
        const member = await proxySideHttp(address, "/api/v1/me", {
          ...headers,
          Cookie: accountCookie,
        });
        expect((await member.json()).account.username).toBe(
          credentials.username,
        );
        const registration = await proxySideHttp(
          address,
          "/api/v1/auth/register",
          {
            ...headers,
            Origin: rehearsal,
            "Content-Type": "application/json",
          },
          enrollment("unexpected-reader"),
        );
        expect(registration.status).toBe(403);
        expect(registration.headers.get("Set-Cookie")).toBeNull();
      },
      opts,
    );
    for (const invalid of [
      { DECOGNITO_PROXY_TOKEN_FILE: "" },
      { DECOGNITO_ORIGIN: "https://not-a-local-rehearsal.invalid" },
      { HOST: "0.0.0.0" },
      { DECOGNITO_PRIVATE_MESSAGES_PREVIEW: "0" },
    ]) {
      const proc = spawnSync(
        process.execPath,
        ["--no-use-env-proxy", launcher],
        {
          cwd: directory,
          env: releaseEnvironment(dbPath, { ...opts, ...invalid }),
          encoding: "utf8",
          timeout: 4000,
        },
      );
      expect(proc.status).toBe(1);
      expect(proc.stdout).not.toContain("listening");
      expect(proc.stderr).toMatch(
        /Private messaging HTTPS rehearsal requires|Use a loopback bind/,
      );
    }
  });
}, 15_000);
