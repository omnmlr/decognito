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
import { privateRestartFixture } from "./restart-fixture.mjs";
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
let hs, sv, browser, appFixture, guardDrain, measuredReport, restartFixture;
const guardedContexts = new Set();
async function drainContext(context) {
  try {
    await Promise.all(
      context.pages().map((page) => page.evaluate(() => window.lab?.stop())),
    );
  } finally {
    await context.setOffline(true);
    await context.unrouteAll({ behavior: "wait" });
    guardedContexts.delete(context);
  }
}
// Keep interception installed while stopping every SDK (including the unverified
// device), then keep Chromium offline while Playwright drains intercepted work.
async function quiesceRouteGuards() {
  if (!browser) return;
  guardDrain ??= Promise.allSettled(
    [...guardedContexts].map(drainContext),
  ).then((results) => {
    const failures = results.filter((result) => result.status === "rejected");
    if (failures.length)
      throw new AggregateError(
        failures.map((failure) => failure.reason),
        "Matrix fixture route shutdown failed",
      );
  });
  return guardDrain;
}
const bindingRequested = process.env.DECOGNITO_APP_BINDING === "1";
const homeserverLog = path.join(T, "server.log"),
  hsOut = createWriteStream(homeserverLog, { flags: "wx", mode: 0o600 });
const run = (p, method, args) =>
  p.evaluate(([m, a]) => window.lab[m](a), [method, args]);
const declining = process.argv.includes("--decline");
const reconnecting = process.argv.includes("--reconnect");
const restarting = process.argv.includes("--restart");
try {
  const flags = process.argv.slice(2);
  assert(
    flags.length === new Set(flags).size &&
      flags.every((f) => ["--decline", "--reconnect", "--restart"].includes(f)),
    "unexpected or duplicate fixture argument",
  );
  assert(
    !reconnecting || (bindingRequested && !declining),
    "reconnect requires an accepted, Decognito-bound verification run",
  );
  assert(
    !restarting || (bindingRequested && !declining && !reconnecting),
    "restart requires its own accepted, Decognito-bound verification run",
  );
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
  const launchOptions = {
    headless: true,
    ...(process.env.CHROMIUM_BIN
      ? { executablePath: process.env.CHROMIUM_BIN }
      : {}),
    args: [
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
    ],
  };
  browser = await chromium.launch(launchOptions);
  if (restarting)
    restartFixture = privateRestartFixture(
      path.join(T, "receiver-browser"),
      launchOptions,
    );
  let appCookiesAtMatrix = 0,
    contextCreations = 0;
  const visibleControlTypes = new Set();
  const pages = [],
    peers = [],
    markers = new Set(),
    guard = {
      nonlocal: 0,
      receipts: 0,
      online: 0,
      plaintextInRelayRequests: 0,
    };
  async function openFixturePage(cx) {
    contextCreations++;
    guardedContexts.add(cx);
    await cx.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      if (![base, web].includes(u.origin)) {
        guard.nonlocal++;
        return route.abort();
      }
      if (u.origin === base) {
        const request = route.request();
        if (
          bindingRequested &&
          ((await request.allHeaders()).cookie ?? "").includes("decognito=")
        ) {
          appCookiesAtMatrix++;
          return route.abort();
        }
        const body = request.postData() ?? "";
        const eventType = /\/send\/([^/]+)\//.exec(u.pathname)?.[1];
        if (eventType === "m.room.message") {
          if (JSON.parse(body).msgtype !== "m.key.verification.request")
            throw Error("nonverification clear room message");
          visibleControlTypes.add("m.key.verification.request");
        } else if (eventType?.startsWith("m.key.verification."))
          visibleControlTypes.add(eventType);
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
    const page = cx.pages()[0] ?? (await cx.newPage());
    await page.goto(web);
    await page.waitForFunction(() => !!window.lab);
    return page;
  }
  const startDevice = async (page, user, device, resume = false) =>
    run(page, "start", {
      base,
      user,
      device,
      resume,
      password: (await fs.readFile(path.join(T, user + ".pwd"), "utf8")).trim(),
      ...(restartFixture && device === "DEVICEB"
        ? { labStorageKey: restartFixture.keyForFixture() }
        : {}),
    });
  for (const [user, device] of [
    ["a", "DEVICEA"],
    ["b", "DEVICEB"],
    ["b", "BUNTRUSTED"],
  ]) {
    const cx =
      restartFixture && device === "DEVICEB"
        ? await restartFixture.open()
        : await browser.newContext({ serviceWorkers: "block" });
    const page = await openFixturePage(cx);
    pages.push(page);
    peers.push(await startDevice(page, user, device));
  }
  assert.notEqual(peers[0].user, peers[1].user);
  assert.equal(peers[1].user, peers[2].user);
  assert.equal(new Set(peers.map((d) => d.fingerprint)).size, 3);
  const slots = ["a", "b"];
  let gate = null,
    bindingProof = null;
  const matrixWho = (i) => (origin) =>
    run(pages[i], "whoamiForFixture", origin);
  const asBound = (appIndex, matrixIndex, operation, cookie) =>
    gate(
      slots[appIndex],
      {
        cookie: cookie ?? appFixture.cookie(slots[appIndex]),
        readMatrixWhoami: matrixWho(matrixIndex),
      },
      operation,
    );
  const sendAs = (from, to, body) => {
    const op = () => run(pages[from], "send", { room, peer: peers[to], body });
    return gate ? asBound(from, from, op) : op();
  };
  if (bindingRequested) {
    const [{ openFixture }, { makePairGate }] = await Promise.all([
      import("../../session-binding/app-fixture.mjs"),
      import("../../session-binding/gate.mjs"),
    ]);
    appFixture = await openFixture();
    const bindings = slots.map((slot, i) => ({
      slot,
      ...appFixture.binding(slot),
      mxid: "@" + slot + ":lab.invalid",
      device: i === 0 ? "DEVICEA" : "DEVICEB",
    }));
    gate = makePairGate({
      appOrigin: appFixture.origin,
      matrixOrigin: base,
      bindings,
    });
    let calls = 0;
    const unused = () => {
      calls++;
    };
    await assert.rejects(
      () => asBound(0, 1, unused),
      /fixture binding unavailable/,
    );
    await assert.rejects(
      () => asBound(1, 2, unused),
      /fixture binding unavailable/,
    );
    await assert.rejects(
      () => asBound(0, 0, unused, appFixture.cookie("b")),
      /fixture binding unavailable/,
    );
    assert.equal(calls, 0);
    bindingProof = {
      twoNormalDecognitoPasswordLogins: true,
      setup:
        "two Node-side Decognito cookie contexts; two distinct enrolled Matrix users in separate Chromium profiles",
      wrongMatrixAccountDenied: true,
      wrongMatrixDeviceDenied: true,
      switchedAppAccountDenied: true,
      gateChecksBeforeAcceptedEncryptedSends: 0,
    };
  }
  const room = await run(pages[0], "room", peers[1].user);
  await run(pages[1], "join", room);
  await Promise.all(
    pages.map((p, i) =>
      run(p, "ready", { room, user: peers[i === 0 ? 1 : 0].user }),
    ),
  );
  const refusedMarker = "refused " + randomUUID();
  markers.add(refusedMarker);
  await assert.rejects(
    () => sendAs(0, 1, refusedMarker),
    /unverified intended device/,
  );
  const ceremony = async (reject) => {
    const id = await run(pages[0], "initiateSas", { room, peer: peers[1] });
    await run(pages[1], "acceptSas", { room, peer: peers[0], id });
    const [aa, bb] = await Promise.all([
      run(pages[0], "takeSas", { start: true }),
      run(pages[1], "takeSas", { start: false }),
    ]);
    assert.equal(aa.decimal?.length, 3);
    assert.equal(aa.emoji?.length, 7);
    assert.equal(
      JSON.stringify(aa) === JSON.stringify(bb),
      true,
      "independent SAS displays did not agree",
    );
    if (reject) {
      await run(pages[1], "rejectSas");
      const cancelled = await Promise.all([
        run(pages[0], "cancelledSas", { peer: peers[1] }),
        run(pages[1], "cancelledSas", { peer: peers[0] }),
      ]);
      assert.deepEqual(cancelled, [true, true]);
      await assert.rejects(
        () => sendAs(0, 1, refusedMarker),
        /unverified intended device/,
      );
      return;
    }
    await Promise.all(pages.slice(0, 2).map((p) => run(p, "confirmSas")));
    const done = await Promise.all([
      run(pages[0], "doneSas", { peer: peers[1] }),
      run(pages[1], "doneSas", { peer: peers[0] }),
    ]);
    assert.deepEqual(done, [true, true]);
  };
  await ceremony(declining);
  assert.equal((await run(pages[0], "peer", peers[2]))?.verified, false);
  const results = [];
  let reconnectProof, restartProof;
  for (const [from, to] of declining
    ? []
    : [
        [0, 1],
        [1, 0],
      ]) {
    const offlineRecipient = reconnecting && from === 0;
    const receiverContext = pages[to].context();
    const closedRecipient = restarting && from === 0;
    if (closedRecipient) {
      await restartFixture.closeForRestart(drainContext);
      assert.equal(
        pages[to].isClosed(),
        true,
        "old recipient page remained open",
      );
    }
    if (offlineRecipient) {
      await receiverContext.setOffline(true);
      assert.equal(
        await pages[to].evaluate(() => navigator.onLine),
        false,
        "receiver never went offline",
      );
    }
    const body = "synthetic " + randomUUID();
    markers.add(body);
    const id = await sendAs(from, to, body);
    if (bindingProof) bindingProof.gateChecksBeforeAcceptedEncryptedSends++;
    const raw = await run(
      pages[offlineRecipient || closedRecipient ? from : to],
      "raw",
      {
        room,
        id,
        body,
      },
    );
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
    if (closedRecipient) {
      // Old process is confirmed dead and the encrypted event is already in
      // the relay's DB. No second SAS ceremony or cross-signing bootstrap.
      pages[to] = await openFixturePage(await restartFixture.open());
      assert.equal(
        await run(pages[to], "probeLockedStore", {
          device: "DEVICEB",
          wrongKey: restartFixture.wrongKeyForFixture(),
        }),
        true,
      );
      const again = await startDevice(pages[to], "b", "DEVICEB", true);
      assert.equal(
        again.user === peers[to].user &&
          again.device === peers[to].device &&
          again.fingerprint === peers[to].fingerprint,
        true,
        "reopened recipient identity or fingerprint changed",
      );
      await run(pages[to], "ready", { room, user: peers[from].user });
      const peer = await run(pages[to], "peer", peers[from]);
      assert.equal(
        peer?.verified && peer.fingerprint === peers[from].fingerprint,
        true,
        "recipient lost previously verified sender after restart",
      );
    }
    if (offlineRecipient) {
      assert.equal(
        await run(pages[to], "liveTimelineMatches", { room, id }),
        0,
        "offline recipient already received the encrypted event",
      );
      await receiverContext.setOffline(false);
      assert.equal(
        await pages[to].evaluate(() => navigator.onLine),
        true,
        "receiver never came back online",
      );
      await run(pages[to], "retrySync");
    }
    assert(
      await run(pages[to], "receive", {
        room,
        id,
        body,
        sender: peers[from].user,
      }),
    );
    if (offlineRecipient) {
      assert.equal(
        await run(pages[to], "liveTimelineMatches", { room, id }),
        1,
      );
      reconnectProof = {
        direction: "A to B",
        relayPersistedWhileRecipientOffline: true,
        recipientHadEventWhileOffline: false,
        sameEventDecryptedAfterReconnect: true,
        liveTimelineEntriesAfterReconnect: 1,
        durableDeliveryAcknowledgementProven: false,
      };
    }
    if (closedRecipient) {
      assert.equal(
        await run(pages[to], "liveTimelineMatches", { room, id }),
        1,
      );
      restartProof = {
        direction: "A to B",
        previousRecipientProcessExitedBeforeSend: true,
        newRecipientProcessSameProfile: true,
        relayPersistedWhileRecipientClosed: true,
        incorrectCryptoStoreKeyRejectedBeforeLogin: true,
        freshMatrixPasswordLoginSameDevice: true,
        recipientFingerprintUnchanged: true,
        senderStillVerifiedWithoutSecondCeremonyOrBootstrap: true,
        sameEncryptedEventDecryptedAfterRelaunch: true,
        liveTimelineEntriesAfterRelaunch: 1,
        durableDeliveryAcknowledgementProven: false,
        productionKeyCustodyProven: false,
      };
    }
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
  if (gate) {
    let calls = 0;
    const shouldNeverSend = () => {
      calls++;
    };
    await appFixture.revoke("a");
    await assert.rejects(
      () => asBound(0, 0, shouldNeverSend),
      /fixture binding unavailable/,
    );
    assert.equal(
      (await run(pages[0], "whoamiForFixture", base)).device_id,
      "DEVICEA",
    );
    assert.equal(await asBound(1, 1, () => true), true);
    const retired = await run(pages[0], "endFixtureSession");
    await appFixture.logout("b");
    await assert.rejects(
      () => asBound(1, 1, shouldNeverSend),
      /fixture binding unavailable/,
    );
    const second = await run(pages[1], "endFixtureSession");
    assert.equal(calls, 0);
    const { authorizationHeadersAtApp } = appFixture.boundary();
    assert.equal(appCookiesAtMatrix, 0);
    assert.equal(authorizationHeadersAtApp, 0);
    Object.assign(bindingProof, {
      appCookiesObservedAtMatrix: appCookiesAtMatrix,
      authorizationHeadersObservedAtApp: authorizationHeadersAtApp,
      appRemoteSessionRevoked: true,
      appLogoutDenied: true,
      otherActiveSessionUnaffected: true,
      matrixSessionStillValidAfterAppRevocation: true,
      separateMatrixLogoutOldTokenStatus: [
        retired.httpStatus,
        second.httpStatus,
      ],
      oldMatrixTokenErrors: [retired.errcode, second.errcode],
      deniedCallbacksInvoked: calls,
    });
  }
  if (reconnecting) assert(reconnectProof, "reconnect scenario did not run");
  if (restarting) assert(restartProof, "restart scenario did not run");
  await quiesceRouteGuards();
  assert.equal(appCookiesAtMatrix, 0);
  assert.deepEqual(guard, {
    nonlocal: 0,
    receipts: 0,
    online: 0,
    plaintextInRelayRequests: 0,
  });
  for (const suffix of declining
    ? ["request", "cancel"]
    : ["request", "ready", "start", "accept", "key", "mac", "done"])
    assert(
      visibleControlTypes.has("m.key.verification." + suffix),
      "expected standard verification event: " + suffix,
    );
  measuredReport = JSON.stringify(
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
      ...(bindingProof ? { decognitoBinding: bindingProof } : {}),
      ...(reconnectProof ? { reconnect: reconnectProof } : {}),
      ...(restartProof ? { restart: restartProof } : {}),
      independentIdentities: 2,
      isolatedBrowserContexts: contextCreations,
      distinctFingerprints: 3,
      indexedDbStoreCounts: peers.map((x) => x.indexedDbStores),
      publicRegistrationHttpStatus: reg.status,
      unverifiedIntendedSendBlocked: true,
      verifiedBy: declining
        ? null
        : "official Matrix in-room m.sas.v1; controller matched SAS from separate browser contexts and confirmed both SDK prompts",
      sas: {
        method: "m.sas.v1",
        displayComparison:
          "3 decimal values and 7 emoji on separate browser contexts",
        comparisonPerformedBy: "test controller, not a human",
        result: declining ? "cancelled" : "verified",
        rejectionCodeOnBothDevices: declining ? "m.mismatched_sas" : null,
        trustAbsentAfterRejection: declining ? true : null,
        successfulCeremonyDoneOnBoth: declining ? false : true,
        clearVerificationControlTypesObserved: [...visibleControlTypes].sort(),
      },
      results,
      guard,
    },
    null,
    2,
  );
} finally {
  try {
    await quiesceRouteGuards();
  } finally {
    if (appFixture) await appFixture.close();
    if (restartFixture) await restartFixture.destroy();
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
}
console.log(measuredReport);
