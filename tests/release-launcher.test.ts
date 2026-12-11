import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/db.ts";

const launcher = fileURLToPath(new URL("../server/index.ts", import.meta.url));

const configuredOrigin = "https://discussion.example";
const shell = "<!doctype html><title>Release fixture</title>";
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
    const cookie = response.headers
      .getSetCookie()
      .find((value) => value.startsWith("__Host-decognito="));
    if (!cookie) throw new Error("Missing synthetic session cookie.");
    return cookie.split(";")[0]!;
  } finally {
    db.close();
  }
}

type Listener = (path: string, init?: RequestInit) => Promise<Response>;
async function withListener(
  directory: string,
  run: (at: Listener) => Promise<void>,
) {
  const signal = AbortSignal.timeout(7_000);
  const child = spawn(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", launcher],
    {
      cwd: directory,
      env: {
        HOST: "127.0.0.1",
        PORT: "0",
        DECOGNITO_ORIGIN: configuredOrigin,
        DECOGNITO_DB: join(directory, "release.sqlite"),
        DECOGNITO_ANONYMOUS_PREVIEW: "1",
      },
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

    await run((path, init) =>
      fetch(`http://${listening}${path}`, { ...init, signal }),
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
        error: "Registration is only available in the local preview.",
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
