import { lstatSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, isAbsolute } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { createApp, type NetworkBindings } from "./app.ts";
import { openDatabase } from "./db.ts";
import { attachReleaseDrain } from "./release-drain.ts";
import { isLocalPreviewOrigin } from "./preview-origin.ts";
import {
  admittedProxyClient,
  proxyClientHeader,
  proxyTokenHeader,
  readSingleProxyToken,
} from "./trusted-proxy.ts";

const portSetting = (process.env.PORT ?? "3000").trim();
const port = Number(portSetting);
if (!/^\d+$/.test(portSetting) || !Number.isInteger(port) || port > 65535)
  throw new Error("PORT must be a decimal integer from 0 to 65535.");
const host = process.env.HOST ?? "127.0.0.1";
const origin = new URL(
  process.env.DECOGNITO_ORIGIN ?? `http://localhost:${port}`,
);
const local = isLocalPreviewOrigin(origin);
if (
  (!local && origin.protocol !== "https:") ||
  origin.href !== origin.origin + "/" ||
  origin.username ||
  origin.password
) {
  throw new Error(
    "DECOGNITO_ORIGIN must be an HTTPS origin or a local HTTP origin.",
  );
}
if (!local && process.env.DECOGNITO_DEV === "1")
  throw new Error("Use a local origin in development.");
if (local && !["localhost", "127.0.0.1", "::1"].includes(host)) {
  throw new Error("Use a loopback bind for local HTTP.");
}
process.umask(0o077);
const localPrivate = process.env.DECOGNITO_PRIVATE_MESSAGES_PREVIEW === "1";
const privateHttps =
  process.env.DECOGNITO_PRIVATE_MESSAGES_HTTPS_REHEARSAL === "1";
const exactPrivateHost =
  host === "127.0.0.1" &&
  (origin.hostname === "127.0.0.1" || origin.hostname === "localhost");
const proxyTokenFile = process.env.DECOGNITO_PROXY_TOKEN_FILE;
if (
  privateHttps &&
  (!localPrivate ||
    !exactPrivateHost ||
    origin.protocol !== "https:" ||
    !proxyTokenFile ||
    process.env.DECOGNITO_DEV === "1")
) {
  throw new Error(
    "Private messaging HTTPS rehearsal requires the explicit local preview, an IPv4 loopback bind, and its authenticated TLS proxy.",
  );
}
if (
  localPrivate &&
  (!exactPrivateHost || (origin.protocol === "https:") !== privateHttps)
)
  throw new Error(
    "Private messaging preview is restricted to local HTTP or an authenticated local HTTPS rehearsal.",
  );
if (
  proxyTokenFile !== undefined &&
  (!proxyTokenFile || (local && !privateHttps) || host !== "127.0.0.1")
)
  throw new Error(
    "The single TLS proxy requires a configured HTTPS origin and HOST=127.0.0.1.",
  );
const proxyToken =
  proxyTokenFile === undefined
    ? undefined
    : readSingleProxyToken(proxyTokenFile);
if (
  !local &&
  !proxyToken &&
  (process.env.DECOGNITO_BETA_REGISTRATION === "1" ||
    process.env.DECOGNITO_BETA_ANONYMOUS === "1" ||
    process.env.DECOGNITO_MODERATION_SECRET_SHA256 !== undefined)
)
  throw new Error(
    "Hosted beta writes and moderation need the authenticated TLS proxy.",
  );

const blocklist = process.env.DECOGNITO_PASSWORD_BLOCKLIST;
let breached: Set<string> | undefined;
if (blocklist) {
  const file = statSync(blocklist);
  if (!file.isFile() || file.size > 8 * 1024 * 1024)
    throw new Error(
      "The password blocklist must be a regular file up to 8 MiB.",
    );
  const hashes = readFileSync(blocklist, "utf8")
    .split(/\r?\n/)
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  if (
    !hashes.length ||
    !hashes.every((value) => /^[a-f0-9]{64}$/.test(value))
  ) {
    throw new Error(
      "The password blocklist must contain one SHA-256 hex digest per line.",
    );
  }
  breached = new Set(hashes);
}
const development = process.env.DECOGNITO_DEV === "1";
let shell = "";
if (!development) {
  try {
    shell = readFileSync("dist/index.html", "utf8");
  } catch {
    throw new Error(
      "The release needs a readable dist/index.html. Run npm run build.",
    );
  }
  if (!shell.trim())
    throw new Error(
      "The release needs a nonempty dist/index.html. Run npm run build.",
    );
}

// An explicitly isolated local integration preview only. Public activation
// stays unavailable; configuring any other relay/port does not enable it.
function privateSettings() {
  if (!localPrivate) return;

  const path = process.env.DECOGNITO_PRIVATE_MESSAGES_DB;
  const secret = process.env.DECOGNITO_PRIVATE_MATRIX_APPSERVICE_TOKEN_FILE;
  const relay = process.env.DECOGNITO_PRIVATE_MATRIX_ORIGIN;
  const serverName = process.env.DECOGNITO_PRIVATE_MATRIX_SERVER;
  if (
    !path ||
    !isAbsolute(path) ||
    !secret ||
    !isAbsolute(secret) ||
    !relay ||
    !serverName
  )
    throw new Error(
      "Configure isolated private messaging preview files and relay.",
    );
  const parent = lstatSync(dirname(path));
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (
    !parent.isDirectory() ||
    (parent.mode & 0o077) !== 0 ||
    (existing && (!existing.isFile() || (existing.mode & 0o077) !== 0))
  )
    throw new Error(
      "Private messaging storage needs a private directory and private regular file.",
    );
  const info = lstatSync(secret);
  if (!info.isFile() || info.size > 68 || (info.mode & 0o077) !== 0)
    throw new Error(
      "Private Matrix credential must be a private regular file.",
    );
  return {
    path,
    origin: new URL(relay),
    serverName,
    appserviceBearer: readFileSync(secret, "utf8").trim(),
  };
}
const privateMessagesPreview = privateSettings();

function makeHttpApp(api: ReturnType<typeof createApp>) {
  const app = new Hono<{
    Bindings: NetworkBindings;
    Variables: { admittedClient: string };
  }>();

  app.use("*", async (c, next) => {
    // Apply these to the final response. The mounted API can return a separate
    // Response that does not inherit headers prepared before dispatch.
    await next();
    const headers = c.res.headers;
    // Base-path misses outside /api/v1 do not run its cache middleware.
    if (c.req.path === "/api" || c.req.path.startsWith("/api/"))
      headers.set("Cache-Control", "no-store");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("X-Robots-Tag", "noindex, nofollow");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("X-Frame-Options", "DENY");
    headers.set(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=(), payment=()",
    );
    headers.set(
      "Content-Security-Policy",
      `default-src 'none'; script-src 'self'${localPrivate ? " 'wasm-unsafe-eval'" : ""}; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'`,
    );
    if (!local) headers.set("Strict-Transport-Security", "max-age=31536000");
  });

  if (privateHttps) {
    app.use("*", async (c, next) => {
      const client =
        proxyToken &&
        admittedProxyClient(
          c.req.raw.headers,
          c.env?.incoming?.socket?.remoteAddress,
          proxyToken,
        );
      // This special rehearsal never trusts the direct app listener, public
      // relay ingress, a request-selected host or a non-loopback proxy client.
      if (client !== "127.0.0.1" || c.req.header("host") !== origin.host) {
        c.header("Cache-Control", "no-store");
        return c.json({ error: "Request not admitted." }, 403);
      }
      c.set("admittedClient", client);
      await next();
    });
  }

  app.all("/api/*", (c) => {
    if (!proxyToken) return api.fetch(c.req.raw, c.env);
    const client =
      c.get("admittedClient") ??
      admittedProxyClient(
        c.req.raw.headers,
        c.env?.incoming?.socket?.remoteAddress,
        proxyToken,
      );
    if (!client) return c.json({ error: "Request not admitted." }, 403);
    const headers = new Headers(c.req.raw.headers);
    headers.delete(proxyTokenHeader);
    headers.delete(proxyClientHeader);
    // API rate-limit keys receive only the validated address from this boundary.
    return api.fetch(new Request(c.req.raw, { headers }), {
      ...c.env,
      incoming: { socket: { remoteAddress: client } },
    });
  });
  app.use("*", (c, next) =>
    c.req.path.startsWith("/api/") ? next() : compress()(c, next),
  );
  app.use(
    "/assets/*",
    serveStatic({
      root: "./dist",
      onFound: (_, c) =>
        c.header("Cache-Control", "public, max-age=31536000, immutable"),
    }),
  );
  app.use("/brand/*", serveStatic({ root: "./dist" }));
  app.use("/third-party-notices.txt", serveStatic({ root: "./dist" }));
  app.get("/robots.txt", (c) => c.text("User-agent: *\nDisallow: /\n"));
  app.get("*", (c) => {
    // Reserved build paths are not SPA routes, even on a browser navigation.
    if (
      c.req.path === "/assets" ||
      c.req.path.startsWith("/assets/") ||
      c.req.path === "/brand" ||
      c.req.path.startsWith("/brand/") ||
      c.req.path === "/third-party-notices.txt"
    ) {
      c.header("Cache-Control", "no-store");
      return c.notFound();
    }
    if (development || !c.req.header("accept")?.includes("text/html"))
      return c.notFound();
    c.header("Cache-Control", "no-store");
    return c.html(shell);
  });

  return app;
}

// Keep ownership of this same listener: a temporary port probe followed by
// reopening the address would reintroduce a gap between admission and binding.
const server = createServer();
server.listen(port, host, () => {
  let db: ReturnType<typeof openDatabase> | undefined;
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Expected a bound TCP listener.");
    db = openDatabase(process.env.DECOGNITO_DB ?? ".data/decognito.sqlite");
    const api = createApp(db, origin.origin, Date.now, breached, {
      privateMessagesPreview,
      anonymousPublishing: process.env.DECOGNITO_ANONYMOUS_PREVIEW === "1",
      betaPublicRegistration: process.env.DECOGNITO_BETA_REGISTRATION === "1",
      betaAnonymousPublishing: process.env.DECOGNITO_BETA_ANONYMOUS === "1",
      opportunityFeedPreview: process.env.DECOGNITO_RANKING_PREVIEW === "1",
      moderationSecretSha256: process.env.DECOGNITO_MODERATION_SECRET_SHA256,
      stableOpportunityPreview:
        process.env.DECOGNITO_STABLE_RANKING_PREVIEW === "1",
    });
    // No HTTP handler is installed until all synchronous initialization succeeds.
    const app = makeHttpApp(api);
    const storage = db;
    const drain = attachReleaseDrain(
      server,
      getRequestListener(app.fetch, { hostname: host }),
      () => {
        api.closePrivateMessages();
        storage.close();
      },
    );
    process.on("SIGTERM", drain);
    process.on("SIGINT", drain);
    console.info(`Decognito listening on ${address.address}:${address.port}`);
  } catch (error) {
    server.close();
    db?.close();
    throw error;
  }
});
