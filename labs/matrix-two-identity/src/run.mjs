import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";
const D = path.dirname(fileURLToPath(import.meta.url)),
  T = await fs.mkdtemp(path.join(tmpdir(), "dec-test-matrix-"));
const PY = path.resolve(process.env.SYNAPSE_PYTHON ?? ".venv/bin/python"),
  REG = path.join(path.dirname(PY), "register_new_matrix_user");
const freePort = async () => {
  const s = createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const p = s.address().port;
  s.close();
  await once(s, "close");
  return p;
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms)),
  hsPort = await freePort(),
  base = "http://127.0.0.1:" + hsPort;
let hs, sv, browser;
const homeserverLog = path.join(T, "server.log"),
  hsOut = createWriteStream(homeserverLog, { flags: "wx", mode: 0o600 });
const run = (p, method, args) =>
  p.evaluate(([m, a]) => window.lab[m](a), [method, args]);
try {
  execFileSync(PY, [path.join(D, "setup.py"), T, String(hsPort)]);
  hs = spawn(
    PY,
    ["-m", "synapse.app.homeserver", "-c", path.join(T, "server.yaml")],
    { cwd: T, stdio: ["ignore", "pipe", "pipe"] },
  );
  hs.stdout.pipe(hsOut, { end: false });
  hs.stderr.pipe(hsOut, { end: false });
  let ready = false;
  for (let i = 0; i < 200 && hs.exitCode === null; i++) {
    try {
      if ((await fetch(base + "/_matrix/client/versions")).ok) {
        ready = true;
        break;
      }
    } catch {}
    await pause(100);
  }
  if (!ready)
    throw Error(
      "local Synapse did not start; check the documented Python version and dependency lock",
    );
  for (const n of ["a", "b"])
    execFileSync(
      REG,
      [
        "-u",
        n,
        "--no-admin",
        "-c",
        path.join(T, "server.yaml"),
        "--password-file",
        path.join(T, n + ".pwd"),
        base,
      ],
      { stdio: "pipe" },
    );
  const reg = await fetch(base + "/_matrix/client/v3/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(reg.status, 403);
  const bundle = await build({
    entryPoints: [path.join(D, "client.mjs")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: false,
    logLevel: "silent",
  });
  const wasm = await fs.readFile(
    new URL(
      "../node_modules/@matrix-org/matrix-sdk-crypto-wasm/pkg/matrix_sdk_crypto_wasm_bg.wasm",
      import.meta.url,
    ),
  );
  const files = new Map([
    [
      "/",
      [
        "text/html",
        '<!doctype html><script type="module" src="/lab.mjs"></script>',
      ],
    ],
    ["/lab.mjs", ["application/javascript", bundle.outputFiles[0].contents]],
    ["/pkg/matrix_sdk_crypto_wasm_bg.wasm", ["application/wasm", wasm]],
  ]);
  sv = createServer((q, s) => {
    const v = files.get(q.url);
    s.writeHead(v ? 200 : 404, {
      "content-type": v?.[0] ?? "text/plain",
      "cache-control": "no-store",
    });
    s.end(v?.[1] ?? "");
  });
  sv.listen(0, "127.0.0.1");
  await once(sv, "listening");
  const web = "http://127.0.0.1:" + sv.address().port;
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROMIUM_BIN
      ? { executablePath: process.env.CHROMIUM_BIN }
      : {}),
    args: [
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
    ],
  });
  const pages = [],
    peers = [],
    markers = new Set(),
    guard = {
      nonlocal: 0,
      receipts: 0,
      online: 0,
      plaintextInRelayRequests: 0,
    };
  for (const [user, device] of [
    ["a", "DEVICEA"],
    ["b", "DEVICEB"],
    ["b", "BUNTRUSTED"],
  ]) {
    const cx = await browser.newContext({ serviceWorkers: "block" });
    await cx.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      if (![base, web].includes(u.origin)) {
        guard.nonlocal++;
        return route.abort();
      }
      if (u.origin === base) {
        const request = route.request();
        const body = request.postData() ?? "";
        for (const marker of markers)
          if (u.href.includes(marker) || body.includes(marker))
            guard.plaintextInRelayRequests++;
      }
      if (/\/receipt\/|\/read_markers$/.test(u.pathname)) guard.receipts++;
      if (
        u.pathname.endsWith("/sync") &&
        u.searchParams.get("set_presence") !== "offline"
      )
        guard.online++;
      return route.continue();
    });
    const page = await cx.newPage();
    pages.push(page);
    await page.goto(web);
    await page.waitForFunction(() => !!window.lab);
    peers.push(
      await run(page, "start", {
        base,
        user,
        password: (
          await fs.readFile(path.join(T, user + ".pwd"), "utf8")
        ).trim(),
        device,
      }),
    );
  }
  assert.notEqual(peers[0].user, peers[1].user);
  assert.equal(peers[1].user, peers[2].user);
  assert.equal(new Set(peers.map((d) => d.fingerprint)).size, 3);
  const room = await run(pages[0], "room", peers[1].user);
  await run(pages[1], "join", room);
  await Promise.all(
    pages.map((p, i) =>
      run(p, "ready", { room, user: peers[i === 0 ? 1 : 0].user }),
    ),
  );
  await assert.rejects(
    () => run(pages[0], "send", { room, peer: peers[1], body: "not sent" }),
    /unverified intended device/,
  );
  await run(pages[0], "verify", peers[1]);
  await run(pages[1], "verify", peers[0]);
  assert.equal((await run(pages[0], "peer", peers[2]))?.verified, false);
  const results = [];
  for (const [from, to] of [
    [0, 1],
    [1, 0],
  ]) {
    const body = "synthetic " + randomUUID();
    markers.add(body);
    const id = await run(pages[from], "send", { room, peer: peers[to], body });
    assert(
      await run(pages[to], "receive", {
        room,
        id,
        body,
        sender: peers[from].user,
      }),
    );
    const raw = await run(pages[to], "raw", { room, id, body });
    assert.equal(raw.algorithm, "m.megolm.v1.aes-sha2");
    assert.equal(
      execFileSync(
        PY,
        [path.join(D, "check_event.py"), path.join(T, "relay.sqlite")],
        {
          input: JSON.stringify([id, body]),
          encoding: "utf8",
          stdio: ["pipe", "pipe", "pipe"],
        },
      ).trim(),
      "verified",
    );
    const untrusted = await run(pages[2], "withheld", { room, id });
    assert(untrusted.encrypted);
    assert.equal(
      untrusted.failure,
      "MEGOLM_KEY_WITHHELD_FOR_UNVERIFIED_DEVICE",
    );
    results.push({
      direction: from === 0 ? "A to B" : "B to A",
      recipientDecrypted: true,
      persistedRelayRowChecked: true,
      raw,
      unverifiedDevice: untrusted,
    });
  }
  assert.deepEqual(guard, {
    nonlocal: 0,
    receipts: 0,
    online: 0,
    plaintextInRelayRequests: 0,
  });
  console.log(
    JSON.stringify(
      {
        chromium: browser.version(),
        synapse: execFileSync(
          PY,
          [
            "-c",
            "from importlib.metadata import version; print(version('matrix-synapse'))",
          ],
          { encoding: "utf8" },
        ).trim(),
        sdk: JSON.parse(
          await fs.readFile(
            new URL(
              "../node_modules/matrix-js-sdk/package.json",
              import.meta.url,
            ),
          ),
        ).version,
        wasm: JSON.parse(
          await fs.readFile(
            new URL(
              "../node_modules/@matrix-org/matrix-sdk-crypto-wasm/package.json",
              import.meta.url,
            ),
          ),
        ).version,
        crypto: peers[0].version,
        independentIdentities: 2,
        isolatedBrowserContexts: 3,
        distinctFingerprints: 3,
        indexedDbStoreCounts: peers.map((x) => x.indexedDbStores),
        publicRegistrationHttpStatus: reg.status,
        unverifiedIntendedSendBlocked: true,
        verifiedBy:
          "test controller compared independently read device fingerprints before local SDK verification",
        results,
        guard,
      },
      null,
      2,
    ),
  );
} finally {
  if (browser) await browser.close();
  if (sv) await new Promise((r) => sv.close(r));
  if (hs && hs.exitCode === null) {
    const done = once(hs, "exit");
    hs.kill("SIGTERM");
    await done;
  }
  hsOut.end();
  await fs.rm(T, { recursive: true, force: true });
}
