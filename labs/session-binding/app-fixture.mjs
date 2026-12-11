// Synthetic loopback server, two independent *real* Decognito sessions, nothing deployed.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { serve } from "@hono/node-server";
import { createApp } from "../../server/app.ts";
import { openDatabase } from "../../server/db.ts";
import { readAppSession } from "./gate.mjs";
const need = (condition, description) =>
  assert(condition, "local fixture: " + description);
async function request(origin, path, method, data, cookie) {
  return fetch(origin + "/api/v1/" + path, {
    method,
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(6000),
  });
}
function cookie(res) {
  const value = res.headers
    .getSetCookie()
    .find((v) => v.startsWith("decognito="))
    ?.split(";")[0];
  need(
    typeof value === "string",
    "expected a fresh host-only application cookie",
  );
  return value;
}
export async function openFixture() {
  const db = openDatabase(":memory:");
  let api, server;
  let authorizationHeadersAtApp = 0;
  const actors = new Map();
  const close = async () => {
    actors.clear();
    if (server?.listening) {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    }
    db.close();
  };
  try {
    server = serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request, env) => {
        if (request.headers.has("authorization")) authorizationHeadersAtApp++;
        return api.fetch(request, env);
      },
    });
    await once(server, "listening");
    const origin = "http://localhost:" + server.address().port;
    api = createApp(db, origin);
    for (const key of ["a", "b"]) {
      const username = "lab-" + randomBytes(7).toString("hex");
      const password = randomBytes(40).toString("base64url");
      const res = await request(origin, "auth/register", "POST", {
        username,
        password,
        policy: true,
        permanentUsername: true,
        savedPassword: true,
      });
      need(res.status === 201, "registration failed");
      const expected = (await res.json()).account.id;
      // Registration auto-signs in. End that session: the exercise proves a *new* password login.
      need(
        (await request(origin, "auth/logout", "POST", undefined, cookie(res)))
          .status === 200,
        "fixture logout failed",
      );
      const login = async () => {
        const signed = await request(origin, "auth/login", "POST", {
          username,
          password,
        });
        need(signed.status === 200, "normal account login failed");
        return cookie(signed);
      };
      const active = await login(),
        current = await readAppSession(origin, active);
      need(
        current?.id === expected,
        "new session did not match the independent registered identity",
      );
      actors.set(key, {
        row: { id: expected, session: current.session },
        cookie: active,
        login,
      });
    }
    return {
      origin,
      boundary: () => ({ authorizationHeadersAtApp }),
      binding: (slot) => ({ ...actors.get(slot).row }),
      cookie: (slot) => actors.get(slot)?.cookie,
      async logout(slot) {
        const a = actors.get(slot);
        need(
          (await request(origin, "auth/logout", "POST", undefined, a.cookie))
            .status === 200,
          "logout failed",
        );
      },
      async relogin(slot) {
        return actors.get(slot).login();
      },
      async revoke(slot) {
        const a = actors.get(slot),
          otherCookie = await a.login();
        need(
          (
            await request(
              origin,
              "me/sessions/" + a.row.session,
              "DELETE",
              undefined,
              otherCookie,
            )
          ).status === 200,
          "remote session removal failed",
        );
        need(
          (await request(origin, "auth/logout", "POST", undefined, otherCookie))
            .status === 200,
          "cleanup logout failed",
        );
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
