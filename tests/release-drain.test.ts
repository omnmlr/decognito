import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const launcher = fileURLToPath(new URL("../server/index.ts", import.meta.url));
const fixture = fileURLToPath(
  new URL("./fixtures/release-drain.ts", import.meta.url),
);

async function childAt(
  path: string,
  directory: string,
  body: (app: {
    child: ReturnType<typeof spawn>;
    url: string;
    line: () => Promise<string>;
    exit: Promise<unknown[]>;
    stderr: () => string;
  }) => Promise<void>,
) {
  const child = spawn(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", path],
    {
      cwd: directory,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        HOST: "127.0.0.1",
        PORT: "0",
        DECOGNITO_DEV: "1",
        DECOGNITO_ORIGIN: "http://localhost:3000",
        DECOGNITO_DB: join(directory, "private.sqlite"),
      },
    },
  );
  const exit = once(child, "exit");
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const line = async () => {
    const entry = await lines.next();
    if (entry.done) throw new Error("Missing shutdown checkpoint: " + stderr);
    return entry.value;
  };
  // Bound the test even if the expected signal is never handled.
  const safety = setTimeout(() => child.kill("SIGKILL"), 8000);
  try {
    const address = /^Decognito listening on (127\.0\.0\.1:\d+)$/.exec(
      await line(),
    )?.[1];
    if (!address) throw new Error("No loopback address");
    await body({
      child,
      url: "http://" + address,
      line,
      exit,
      stderr: () => stderr,
    });
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    clearTimeout(safety);
    await exit;
  }
}

it("the packaged server finishes an admitted enrolment, rejects new connections and reopens its commit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "release-drain-test-"));
  try {
    await childAt(launcher, directory, async ({ child, url, line, exit }) => {
      const payload = JSON.stringify({
        username: "drain-reader",
        password: "Z7a!!yRQz5NmeL#U43?qqv",
        policy: true,
        permanentUsername: true,
        savedPassword: true,
      });
      // Expect/continue tells the test when the ordinary upload has been admitted.
      const req = request(url + "/api/v1/auth/register", {
        method: "POST",
        headers: {
          Origin: "http://localhost:3000",
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(payload)),
          Expect: "100-continue",
          Connection: "close",
        },
      });
      const ready = once(req, "continue");
      const reply = once(req, "response");
      req.flushHeaders();
      await ready;
      child.kill("SIGTERM");
      expect(await line()).toBe("Decognito draining.");
      child.kill("SIGINT");
      await expect(fetch(url + "/api/v1/status")).rejects.toThrow();
      req.end(payload);
      const [response] = await reply;
      response.resume();
      await once(response, "end");
      expect(response.statusCode).toBe(201);
      expect(await line()).toBe("Decognito stopped cleanly.");
      expect(await exit).toEqual([0, null]);
    });
    const db = new DatabaseSync(join(directory, "private.sqlite"), {
      readOnly: true,
    });
    try {
      expect(
        db
          .prepare(
            "SELECT count(*) AS n FROM identities WHERE username='drain-reader'",
          )
          .get()?.n,
      ).toBe(1);
    } finally {
      db.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 12_000);

it.each([false, true])(
  "keeps disconnected in-flight work alive until it settles or its deadline (expire=%s)",
  async (expire) => {
    const directory = await mkdtemp(join(tmpdir(), "release-drain-test-"));
    try {
      await childAt(
        fixture,
        directory,
        async ({ child, url, line, exit, stderr }) => {
          const req = request(url);
          req.on("error", () => {});
          req.end();
          expect(await line()).toBe("fixture admitted");
          const closed = once(req, "close").catch(() => {});
          req.destroy();
          await closed;
          child.kill("SIGINT");
          expect(await line()).toBe("Decognito draining.");
          child.kill("SIGTERM");
          if (expire) {
            expect(await exit).toEqual([1, null]);
            expect(stderr()).toBe(
              "Decognito drain timed out; stopping without a clean shutdown.\n",
            );
            return;
          }
          child.stdin!.end("finish");
          expect(await line()).toBe("fixture committed");
          expect(await line()).toBe("fixture closed once");
          expect(await line()).toBe("Decognito stopped cleanly.");
          expect(await exit).toEqual([0, null]);
        },
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  12_000,
);
