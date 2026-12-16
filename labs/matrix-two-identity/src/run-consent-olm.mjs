import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { createApp } from "../../../server/app.ts";
import { sessions } from "../../../server/auth.ts";
import { openDatabase } from "../../../server/db.ts";
import { createMessageConsent } from "../../../server/message-consent.ts";
import { createClient } from "matrix-js-sdk";
import { initAsync } from "@matrix-org/matrix-sdk-crypto-wasm";
if (
  process.argv.slice(2).join(" ") !== "--private-loopback" ||
  !process.execArgv.includes("--no-use-env-proxy") ||
  process.execArgv.includes("--use-env-proxy")
) {
  console.error(
    "Start Node with --no-use-env-proxy and pass --private-loopback to the rehearsal.",
  );
  process.exit(2);
}

// The pinned SDK also has direct child loggers outside the client logger.
for (const method of ["trace", "debug", "log", "info", "warn", "error"])
  console[method] = () => {};
const quiet = {
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
  getChild() {
    return quiet;
  },
};

const setup = fileURLToPath(new URL("./setup.py", import.meta.url));
const py = resolve(
  process.env.SYNAPSE_PYTHON ??
    fileURLToPath(new URL("../.venv/bin/python", import.meta.url)),
);
const registrar = resolve(py, "../register_new_matrix_user");

const listener = createServer();
listener.listen(0, "127.0.0.1");
await once(listener, "listening");
const port = listener.address().port;
await new Promise((res, rej) =>
  listener.close((err) => (err ? rej(err) : res())),
);
const origin = "http://127.0.0.1:" + port;
const req = async (path, opts = {}) =>
  fetch(origin + path, {
    ...opts,
    redirect: "error",
    signal: opts.signal ?? AbortSignal.timeout(10_000),
  });
const scratch = await mkdtemp("/tmp/decognito-consent-olm-private-");
// Pass no ambient proxy, authentication, or Python module-search settings to
// the disposable Synapse fixture or its local registration helper.
const childEnv = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: scratch,
  LANG: "C.UTF-8",
};
const clients = [];
const marker = randomUUID();
const eventType = "com.decognito.rehearsal";
let submissions = 0;
let received;
let db;
let stage = "starting Synapse";
let service;
let close;
let finishing;
async function cleanup() {
  if (finishing) return finishing;
  finishing = (async () => {
    try {
      for (const { client } of clients) client.stopClient();
      db?.close();
    } finally {
      if (
        service?.pid &&
        service.exitCode === null &&
        service.signalCode === null
      ) {
        service.kill("SIGTERM");
        await Promise.race([close, delay(2000, undefined, { ref: false })]);
        if (service.exitCode === null && service.signalCode === null) {
          service.kill("SIGKILL");
        }
      }
      if (close) await close;
      await rm(scratch, { recursive: true, force: true });
    }
  })();
  return finishing;
}
async function finish(code, diagnostic) {
  try {
    await cleanup();
  } catch {
    code = 1;
    diagnostic = "Private consent rehearsal could not finish cleanup.";
  }
  if (diagnostic)
    await new Promise((resolve) =>
      process.stderr.write(diagnostic + "\n", resolve),
    );
  if (code === 0)
    await new Promise((resolve) =>
      process.stdout.write(
        JSON.stringify({
          decognitoRegistrations: 2,
          separatePasswordLogins: 2,
          matrixDevices: 2,
          pendingConsentRefused: true,
          mismatchedRecipientRejected: true,
          recipientWithdrawalRefused: true,
          recipientLogoutRefused: true,
          ciphertextOnlySubmissions: submissions,
          recipientSdkDecrypted: true,
          senderPublicKeyMatched: true,
          browser: false,
          productionDelivery: false,
        }) + "\n",
        resolve,
      ),
    );
  // The SDK can retain timers after stopping; no child or secret scratch remains.
  process.exit(code);
}
let exiting = false;
function stop(code, diagnostic) {
  if (exiting) return;
  exiting = true;
  return finish(code, diagnostic);
}
process.once(
  "SIGINT",
  () => void stop(130, "Private consent rehearsal interrupted."),
);
process.once(
  "SIGTERM",
  () => void stop(143, "Private consent rehearsal interrupted."),
);
const deadline = setTimeout(
  () => void stop(1, "Private consent rehearsal timed out."),
  90_000,
);
deadline.unref();
const limit = async (fn, label) => {
  for (let i = 0; i < 100; i++) {
    try {
      if (await fn()) return;
    } catch {}
    await delay(100);
  }
  throw Error(label);
};
try {
  execFileSync(py, [setup, scratch, String(port)], {
    stdio: "ignore",
    timeout: 10_000,
    env: childEnv,
  });
  service = spawn(
    py,
    ["-m", "synapse.app.homeserver", "-c", join(scratch, "server.yaml")],
    { cwd: scratch, stdio: "ignore", env: childEnv },
  );
  close = new Promise((resolve) => service.once("close", resolve));
  await once(service, "spawn");
  await limit(
    async () =>
      (
        await req("/_matrix/client/versions", {
          signal: AbortSignal.timeout(300),
        })
      ).ok,
    "Synapse readiness",
  );
  const version = await req("/_matrix/client/versions").then((r) => r.json());
  assert.equal(Array.isArray(version.versions), true);
  await initAsync();
  stage = "provisioning synthetic devices";
  for (const [user, deviceId] of [
    ["a", "OLM-LOCAL-A"],
    ["b", "OLM-LOCAL-B"],
  ]) {
    execFileSync(
      registrar,
      [
        "-u",
        user,
        "--no-admin",
        "-c",
        join(scratch, "server.yaml"),
        "--password-file",
        join(scratch, user + ".pwd"),
        origin,
      ],
      { stdio: "ignore", timeout: 10_000, env: childEnv },
    );
    const password = (
      await readFile(join(scratch, user + ".pwd"), "utf8")
    ).trim();
    const login = await req("/_matrix/client/v3/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "m.login.password",
        identifier: { type: "m.id.user", user },
        password,
        device_id: deviceId,
      }),
    });
    assert.equal(login.status, 200);
    const result = await login.json();
    assert.equal(result.device_id === deviceId, true);
    const identity = await req("/_matrix/client/v3/account/whoami", {
      headers: { Authorization: "Bearer " + result.access_token },
    });
    assert.equal(identity.status, 200);
    const whoami = await identity.json();
    assert.equal(
      whoami.user_id === result.user_id && whoami.device_id === deviceId,
      true,
    );
    const client = createClient({
      logger: quiet,
      baseUrl: origin,
      userId: result.user_id,
      deviceId,
      accessToken: result.access_token,
      disableVoip: true,
      fetchFn: async (input, options = {}) => {
        const url = new URL(
          typeof input === "string" || input instanceof URL ? input : input.url,
        );
        if (url.origin !== origin) throw Error("non-loopback relay request");
        if (url.pathname.includes("/sendToDevice/")) {
          if (
            !url.pathname.includes("/sendToDevice/m.room.encrypted/") ||
            options.method !== "PUT" ||
            typeof options.body !== "string" ||
            options.body.includes(marker)
          )
            throw Error("unexpected delivery request");
          submissions += 1;
        }
        return fetch(input, { ...options, redirect: "error" });
      },
    });
    clients.push({ client, device: { userId: result.user_id, deviceId } });
    await client.initRustCrypto({ useIndexedDB: false });
    await client.startClient({ initialSyncLimit: 1, disablePresence: true });
    await limit(
      () => ["PREPARED", "SYNCING"].includes(client.getSyncState()),
      "client initial sync",
    );
    Object.assign(
      clients.at(-1).device,
      await client.getCrypto().getOwnDeviceKeys(),
    );
  }
  const [sender, recipient] = clients;
  stage = "tracking the provisioned devices";
  recipient.client.on("receivedToDeviceMessage", (value) => {
    if (value.message.type === eventType) received = value;
  });
  const room = await sender.client.createRoom({
    preset: "private_chat",
    visibility: "private",
    invite: [recipient.device.userId],
    creation_content: { "m.federate": false },
    initial_state: [
      {
        type: "m.room.encryption",
        state_key: "",
        content: { algorithm: "m.megolm.v1.aes-sha2" },
      },
    ],
  });
  await recipient.client.joinRoom(room.room_id);
  await limit(
    () =>
      sender.client.getRoom(room.room_id)?.getJoinedMemberCount() === 2 &&
      recipient.client.getRoom(room.room_id)?.getJoinedMemberCount() === 2,
    "both SDKs tracked the joined room",
  );
  // Wait for the real SDK's tracked device upload to be known to the Olm store.
  await limit(
    async () =>
      Boolean(
        (
          await sender.client
            .getCrypto()
            .getUserDeviceInfo([recipient.device.userId], false)
        )
          .get(recipient.device.userId)
          ?.get(recipient.device.deviceId),
      ),
    "recipient keys upload",
  );
  stage = "registering two real Decognito sessions";
  db = openDatabase(":memory:");
  const appOrigin = "https://localhost";
  const app = createApp(db, appOrigin);
  const appPost = (path, { cookie, body } = {}) =>
    app.request(
      appOrigin + "/api/v1" + path,
      {
        method: "POST",
        headers: {
          Origin: appOrigin,
          ...(cookie ? { Cookie: cookie } : {}),
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
    );
  // An in-process Hono Context supplies the real application cookie to the
  // unmounted boundary. No Decognito listener or broker is created.
  async function as(actor, action) {
    let result;
    const context = new Hono();
    context.post("/", (c) => {
      result = action(c);
      return c.body(null, 204);
    });
    const response = await context.request(appOrigin, {
      method: "POST",
      headers: { Cookie: actor.cookie },
    });
    assert.equal(response.status, 204);
    return result;
  }

  const enrollments = new Map();
  const auth = sessions(db, true, Date.now);
  function cookie(res) {
    const value = res.headers
      .getSetCookie()
      .find((value) => value.startsWith("__Host-decognito="))
      ?.split(";")[0];
    assert.equal(typeof value, "string");
    return value;
  }
  for (const [index, entry] of clients.entries()) {
    const username = ["alder", "birch"][index];
    const password = randomUUID() + "-" + randomUUID();
    const res = await appPost("/auth/register", {
      body: {
        username,
        password,
        policy: true,
        permanentUsername: true,
        savedPassword: true,
      },
    });
    stage = "registering a synthetic account";
    assert.equal(res.status, 201);
    const registered = (await res.json()).account;
    assert.equal(registered.username === username, true);
    stage = "replacing the registration session with a normal password login";
    assert.equal(
      (await appPost("/auth/logout", { cookie: cookie(res) })).status,
      200,
    );
    const login = await appPost("/auth/login", {
      body: { username, password },
    });
    assert.equal(login.status, 200);
    entry.cookie = cookie(login);
    stage = "reading the current application session";
    const user = await as(entry, (c) => auth.read(c));
    assert.equal(
      user?.id === registered.id && typeof user.session === "string",
      true,
    );
    entry.identity = user.id;
    enrollments.set(user.id, {
      identity: user.id,
      session: user.session,
      generation: randomUUID(),
      device: entry.device,
    });
  }
  assert.equal(sender.identity !== recipient.identity, true);
  const consent = createMessageConsent(db, {
    secure: true,
    capacity: 2,
    lifetimeMs: 60_000,
    now: Date.now,
    currentEnrollment: (id) => enrollments.get(id),
  });
  async function request() {
    const pending = await as(sender, (c) =>
      consent.request(c, recipient.identity, sender.device, recipient.device),
    );
    assert.equal(pending.state, "pending");
    return pending.request;
  }
  async function accept(id) {
    const result = await as(recipient, (c) =>
      consent.accept(c, id, recipient.device, sender.device),
    );
    assert.equal(result.state, "accepted");
  }
  async function send(id, batch) {
    const approved = await as(sender, (c) =>
      consent.admitOlmBatch(c, id, batch),
    );
    if (!approved) return false;
    assert.equal(approved !== batch, true);
    const [item] = approved.batch;
    await sender.client.sendToDevice(
      approved.eventType,
      new Map([[item.userId, new Map([[item.deviceId, item.payload]])]]),
    );
    return true;
  }

  stage = "creating the real Olm envelope";
  const batch = await sender.client.getCrypto().encryptToDeviceMessages(
    eventType,
    [
      {
        userId: recipient.device.userId,
        deviceId: recipient.device.deviceId,
      },
    ],
    { marker },
  );
  assert.equal(batch.batch.length, 1);
  assert.equal(JSON.stringify(batch).includes(marker), false);

  stage = "checking pending and accepted consent";
  const consentId = await request();
  assert.equal(await send(consentId, batch), false);
  assert.equal(submissions, 0);
  await accept(consentId);
  const mismatched = structuredClone(batch);
  mismatched.batch[0].deviceId = sender.device.deviceId;
  assert.equal(await send(consentId, mismatched), false);
  assert.equal(submissions, 0);
  assert.equal(await send(consentId, batch), true);
  await limit(() => received, "recipient actual SDK decryption");
  assert.equal(received.message.content.marker === marker, true);
  assert.equal(received.message.sender === sender.device.userId, true);
  assert.equal(
    received.encryptionInfo?.senderCurve25519KeyBase64 ===
      sender.device.curve25519,
    true,
  );
  assert.equal(submissions, 1);

  stage = "checking recipient withdrawal and logout";
  assert.equal(
    await as(recipient, (c) => consent.withdraw(c, consentId)),
    true,
  );
  assert.equal(await send(consentId, batch), false);
  const next = await request();
  await accept(next);
  assert.equal(
    (await appPost("/auth/logout", { cookie: recipient.cookie })).status,
    200,
  );
  assert.equal(await send(next, batch), false);
  assert.equal(submissions, 1);
} catch {
  await stop(1, "Private consent rehearsal failed at: " + stage);
}
await stop(0);
