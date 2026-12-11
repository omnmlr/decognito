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

it("preserves the release privacy gates through the real loopback listener", async () => {
  const directory = await mkdtemp(join(tmpdir(), "decognito-release-test-"));
  const dbPath = join(directory, "release.sqlite");
  const credentials = {
    username: "synthetic-reader",
    password: "Z7a!!yRQz5NmeL#U43?qqv",
  };
  const configuredOrigin = "https://discussion.example";
  let server: ReturnType<typeof spawn> | undefined;

  try {
    const db = openDatabase(dbPath);
    const local = "https://localhost";
    try {
      const source = createApp(db, local);
      const preview = await source.request(local + "/api/v1/auth/register", {
        method: "POST",
        headers: { Origin: local, "Content-Type": "application/json" },
        body: JSON.stringify({
          ...credentials,
          policy: true,
          permanentUsername: true,
          savedPassword: true,
        }),
      });
      expect(preview.status).toBe(201);
    } finally {
      db.close();
    }
    const signal = AbortSignal.timeout(7_000);
    // Unit CI precedes the Vite build. Test the actual launcher against a
    // minimal static shell; browser CI separately verifies the compiled UI.
    await mkdir(join(directory, "dist"));
    const shell = "<!doctype html><title>Release fixture</title>";
    await writeFile(join(directory, "dist/index.html"), shell);
    const child = spawn(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", launcher],
      {
        cwd: directory,
        env: {
          HOST: "127.0.0.1",
          PORT: "0",
          DECOGNITO_ORIGIN: configuredOrigin,
          DECOGNITO_DB: dbPath,
          DECOGNITO_ANONYMOUS_PREVIEW: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    server = child;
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

    const at = (path: string, init?: RequestInit) =>
      fetch(`http://${listening}${path}`, { ...init, signal });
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
      expect(response.headers.get("Permissions-Policy")).toContain("camera=()");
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
      body: JSON.stringify({
        ...credentials,
        username: "another-reader",
        policy: true,
        permanentUsername: true,
        savedPassword: true,
      }),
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
    expect((await account.json()).account.username).toBe(credentials.username);
    checkReleaseHeaders(account);
  } finally {
    // Registered first so teardown does not miss a fast child exit.
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit", {
        signal: AbortSignal.timeout(1_000),
      });
      try {
        server.kill("SIGKILL");
        await exited;
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    } else await rm(directory, { recursive: true, force: true });
  }
}, 10_000);
