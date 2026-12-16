import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile, access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { createApp } from "../../../server/app.ts";
import { openDatabase } from "../../../server/db.ts";
import { createPrivateMatrixBroker } from "../../../server/private-matrix-broker.ts";
import { setTimeout as delay } from "node:timers/promises";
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
const py = resolve(
  process.env.SYNAPSE_PYTHON ??
    fileURLToPath(new URL("../.venv/bin/python", import.meta.url)),
);
const confTool = fileURLToPath(new URL("./setup.py", import.meta.url));
const srv = createServer();
srv.listen(0, "127.0.0.1");
await once(srv, "listening");
const port = srv.address().port;
await new Promise((resolve) => srv.close(resolve));
const origin = "http://127.0.0.1:" + port;
const scratch = await mkdtemp("/tmp/decognito-namespace-fixture-");
const env = { PATH: "/usr/bin:/bin", HOME: scratch, LANG: "C.UTF-8" };
const asToken = randomBytes(32).toString("hex"),
  hsToken = randomBytes(32).toString("hex");
const appservice = {
  id: "decognito-disposable",
  url: null,
  as_token: asToken,
  hs_token: hsToken,
  sender_localpart: "decognito_service_lab",
  namespaces: {
    users: [{ regex: "^@dc_[0-9a-f]{32}:lab\\.invalid$", exclusive: true }],
    aliases: [],
    rooms: [],
  },
  rate_limited: true,
};
const asPath = join(scratch, "appservice.json");
const config = join(scratch, "server.yaml");
const auth = (token) => (token ? { Authorization: "Bearer " + token } : {});
const call = (p, { method = "GET", token, body } = {}) =>
  fetch(origin + p, {
    method,
    headers: {
      ...auth(token),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: "error",
    signal: AbortSignal.timeout(1200),
  });
const appserviceType = "m.login.application_service";
const clients = [];
let proc,
  closed,
  passed = false,
  stage = "setup";
let db;
let cleanupTask;
async function cleanup() {
  if (cleanupTask) return cleanupTask;
  cleanupTask = (async () => {
    try {
      db?.close();
    } finally {
      if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
        proc.kill("SIGTERM");
        await Promise.race([closed, delay(2000, undefined, { ref: false })]);
        if (proc.exitCode === null && proc.signalCode === null)
          proc.kill("SIGKILL");
      }
      if (closed) await closed;
      await rm(scratch, { recursive: true, force: true });
      await assert.rejects(access(scratch));
    }
  })();
  return cleanupTask;
}
let stopping = false;
function interrupt(code) {
  if (stopping) return;
  stopping = true;
  void cleanup().then(
    () => process.exit(code),
    () => process.exit(1),
  );
}
process.once("SIGINT", () => interrupt(130));
process.once("SIGTERM", () => interrupt(143));
setTimeout(() => interrupt(1), 75_000).unref();
try {
  execFileSync(py, [confTool, scratch, String(port)], {
    env,
    stdio: "ignore",
    timeout: 10000,
  });
  await writeFile(asPath, JSON.stringify(appservice), {
    flag: "wx",
    mode: 0o600,
  });
  execFileSync(
    py,
    [
      "-c",
      "import os,sys,yaml; p,a=sys.argv[1:]; d=yaml.safe_load(open(p)); d.update(app_service_config_files=[a], password_config={'enabled':False}, registration_shared_secret=None); open(p,'w').write(yaml.safe_dump(d))",
      config,
      asPath,
    ],
    { env, stdio: "ignore", timeout: 10000 },
  );
  proc = spawn(py, ["-m", "synapse.app.homeserver", "-c", config], {
    cwd: scratch,
    env,
    stdio: "ignore",
  });
  closed = new Promise((r) => proc.once("close", r));
  await once(proc, "spawn");
  for (let i = 0, ready = false; !ready; i++) {
    try {
      ready = (await call("/_matrix/client/versions")).ok;
    } catch {}
    if (!ready) {
      assert.ok(i < 80, "not ready");
      await delay(125);
    }
  }
  stage = "disabled direct signup";
  assert.equal(
    (await call("/_matrix/client/v3/register", { method: "POST", body: {} }))
      .status,
    403,
  );
  stage = "service authorized namespace";
  for (let i = 0; i < 2; i++) {
    const local = "dc_" + randomBytes(16).toString("hex");
    const device = "D" + randomBytes(16).toString("hex");
    const registered = await call("/_matrix/client/v3/register", {
      method: "POST",
      token: asToken,
      body: { type: appserviceType, username: local, inhibit_login: true },
    });
    assert.equal(registered.status, 200);
    const returned = await registered.json();
    assert.equal(returned.user_id === "@" + local + ":lab.invalid", true);
    assert.equal(returned.access_token, undefined);
    const credentials = await call("/_matrix/client/v3/login", {
      method: "POST",
      token: asToken,
      body: {
        type: appserviceType,
        identifier: { type: "m.id.user", user: returned.user_id },
        device_id: device,
      },
    });
    assert.equal(credentials.status, 200);
    const issued = await credentials.json();
    assert.equal(
      issued.device_id === device &&
        issued.user_id === returned.user_id &&
        typeof issued.access_token === "string" &&
        !issued.refresh_token,
      true,
    );
    const who = await call("/_matrix/client/v3/account/whoami", {
      token: issued.access_token,
    });
    assert.equal(who.status, 200);
    const w = await who.json();
    assert.equal(
      w.user_id === returned.user_id && w.device_id === device && !w.is_guest,
      true,
    );
    clients.push({ token: issued.access_token, user: w.user_id, device });
  }
  assert.equal(
    clients[0].user !== clients[1].user &&
      clients[0].device !== clients[1].device,
    true,
  );
  stage = "scope enforcement";
  const outside = await call("/_matrix/client/v3/register", {
    method: "POST",
    token: asToken,
    body: {
      type: appserviceType,
      username: "unrelated_disposable_probe",
      inhibit_login: true,
    },
  });
  assert.equal(outside.status, 400);
  assert.equal((await outside.json()).errcode, "M_EXCLUSIVE");
  const noServiceLogin = await call("/_matrix/client/v3/login", {
    method: "POST",
    body: {
      type: appserviceType,
      identifier: { type: "m.id.user", user: clients[0].user },
      device_id: clients[0].device,
    },
  });
  assert.equal([401, 403].includes(noServiceLogin.status), true);
  stage = "single device logout";
  assert.equal(
    (
      await call("/_matrix/client/v3/logout", {
        method: "POST",
        token: clients[0].token,
        body: {},
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call("/_matrix/client/v3/account/whoami", {
        token: clients[0].token,
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await call("/_matrix/client/v3/account/whoami", {
        token: clients[1].token,
      })
    ).status,
    200,
  );
  stage = "exact provider device deletion without its bearer";
  const current = clients[1];
  const deletePath =
    "/_matrix/client/v3/devices/" +
    encodeURIComponent(current.device) +
    "?user_id=" +
    encodeURIComponent(current.user);
  assert.equal(
    (await call(deletePath, { method: "DELETE", token: asToken, body: {} }))
      .status,
    200,
  );
  assert.equal(
    (await call("/_matrix/client/v3/account/whoami", { token: current.token }))
      .status,
    401,
  );
  stage = "real Decognito reauthentication and provider broker";
  db = openDatabase(":memory:");
  const appOrigin = "https://localhost";
  const app = createApp(db, appOrigin);
  async function post(path, body, cookie) {
    return app.request(
      appOrigin + "/api/v1/auth/" + path,
      {
        method: "POST",
        headers: {
          Origin: appOrigin,
          ...(body ? { "Content-Type": "application/json" } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
    );
  }
  function cookie(response) {
    const value = response.headers
      .getSetCookie()
      .find((header) => header.startsWith("__Host-decognito="))
      ?.split(";")[0];
    assert.equal(typeof value, "string");
    return value;
  }
  const broker = createPrivateMatrixBroker(db, {
    relay: new URL(origin),
    serverName: "lab.invalid",
    appserviceBearer: asToken,
    capacity: 2,
  });
  async function enroll(cookie, password) {
    const fixture = new Hono();
    let result;
    fixture.post("/", async (c) => {
      result = await broker.enroll(c, password);
      return c.body(null, 204);
    });
    assert.equal(
      (
        await fixture.request(appOrigin, {
          method: "POST",
          headers: cookie ? { Cookie: cookie } : {},
        })
      ).status,
      204,
    );
    return result;
  }
  const username = "alder";
  const password = randomBytes(40).toString("base64url");
  const form = {
    username,
    password,
    policy: true,
    permanentUsername: true,
    savedPassword: true,
  };
  const registered = await post("register", form);
  assert.equal(registered.status, 201);
  assert.equal((await enroll(null, password)).state, "unavailable");
  assert.equal(
    (await enroll(cookie(registered), password + "wrong")).state,
    "unavailable",
  );
  const bound = await enroll(cookie(registered), password);
  assert.equal(bound.state, "provisioned");
  assert.deepEqual(Object.keys(bound.address).sort(), ["deviceId", "userId"]);
  assert.equal(bound.address.userId.includes(username), false);
  async function deviceStatus(address) {
    return (
      await call(
        "/_matrix/client/v3/devices/" +
          encodeURIComponent(address.deviceId) +
          "?user_id=" +
          encodeURIComponent(address.userId),
        { token: asToken },
      )
    ).status;
  }
  assert.equal(await deviceStatus(bound.address), 200);
  const other = await post("login", { username, password });
  assert.equal(other.status, 200);
  assert.equal((await enroll(cookie(other), password)).state, "unavailable");
  assert.equal(
    (await post("logout", undefined, cookie(registered))).status,
    200,
  );
  assert.equal(
    (await enroll(cookie(registered), password)).state,
    "unavailable",
  );
  await broker.sweepExpired();
  assert.equal(await deviceStatus(bound.address), 404);
  const fresh = await enroll(cookie(other), password);
  assert.equal(fresh.state, "provisioned");
  assert.equal(
    fresh.address.userId !== bound.address.userId &&
      fresh.address.deviceId !== bound.address.deviceId,
    true,
  );
  assert.equal((await post("logout", undefined, cookie(other))).status, 200);
  await broker.sweepExpired();
  assert.equal(await deviceStatus(fresh.address), 404);
  passed = true;
} catch {
  await new Promise((resolve) =>
    process.stderr.write(
      "Private backend qualification refused at: " + stage + "\n",
      resolve,
    ),
  );
} finally {
  await cleanup();
}
if (passed)
  console.log(
    JSON.stringify({
      synapse: "1.167.0",
      serviceAuth: "m.login.application_service",
      directSignupClosed: true,
      insideNamespaceProvisioned: 2,
      outsideNamespaceRegistrationRejected: true,
      serviceTokenRequired: true,
      whoamiExactPairs: 2,
      revokedDeviceDenied: true,
      otherDeviceStillAuthorized: true,
      serviceExactDeviceDeletionRevokesToken: true,
      realDecognitoEnrollment: true,
      wrongPasswordRefused: true,
      secondLiveAppSessionCannotReplaceDevice: true,
      revokedAppSessionRefused: true,
      deviceRemovedAfterSweep: true,
      freshEnrollmentHasNewOpaquePair: true,
      productionBroker: false,
      publicDeployment: false,
    }),
  );
process.exitCode = passed ? 0 : 1;
