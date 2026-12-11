// This is a test-driver precondition, NOT a production token broker or access-control layer.
const CHECK_FAILED = "private fixture binding unavailable";
function requireMatch(ok) {
  if (!ok) throw Error(CHECK_FAILED);
}
export function loopbackOrigin(value) {
  const u = new URL(value);
  requireMatch(
    ["http:", "https:"].includes(u.protocol) &&
      ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) &&
      !u.username &&
      !u.password &&
      u.href === u.origin + "/",
  );
  return u.origin;
}
export async function readAppSession(origin, cookie) {
  origin = loopbackOrigin(origin);
  // Accept only this single Decognito session cookie, never a Matrix bearer or a cookie jar.
  const name = origin.startsWith("https:") ? "__Host-decognito" : "decognito";
  if (
    typeof cookie !== "string" ||
    !new RegExp("^" + name + "=[A-Za-z0-9_-]{43}$").test(cookie)
  )
    return null;
  const read = async (path) => {
    const r = await fetch(origin + "/api/v1/" + path, {
      headers: { Cookie: cookie },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(3500),
    });
    if (!r.ok) return null;
    return r.json();
  };
  const [account, listing] = await Promise.all([
    read("me"),
    read("me/sessions"),
  ]);
  const current = listing?.sessions?.filter((s) => s.current === true);
  if (
    typeof account?.account?.id !== "string" ||
    current?.length !== 1 ||
    typeof current[0]?.id !== "string"
  )
    return null;
  return { id: account.account.id, session: current[0].id };
}

/** Each expected row is established by the trusted fixture, NOT by the browser's claim. */
export function makePairGate({ appOrigin, matrixOrigin, bindings }) {
  const app = loopbackOrigin(appOrigin),
    matrix = loopbackOrigin(matrixOrigin);
  // Host-only cookies cross ports. Separate names even on loopback.
  requireMatch(new URL(app).hostname !== new URL(matrix).hostname);
  requireMatch(Array.isArray(bindings) && bindings.length === 2);
  const rows = bindings.map((row) => {
    for (const field of ["slot", "id", "session", "mxid", "device"])
      requireMatch(typeof row[field] === "string" && row[field].length > 0);
    return Object.freeze({
      slot: row.slot,
      id: row.id,
      session: row.session,
      mxid: row.mxid,
      device: row.device,
    });
  });
  for (const field of ["slot", "id", "session", "mxid"])
    requireMatch(new Set(rows.map((r) => r[field])).size === 2);
  const slots = new Map(rows.map((r) => [r.slot, r]));
  return async function withPair(
    slot,
    { cookie, readMatrixWhoami },
    operation,
  ) {
    const row = slots.get(slot);
    requireMatch(
      row &&
        typeof operation === "function" &&
        typeof readMatrixWhoami === "function",
    );
    const live = async () => {
      const seen = await readAppSession(app, cookie);
      requireMatch(seen?.id === row.id && seen?.session === row.session);
    };
    try {
      await live();
      // Trusted fixture hook must really fetch Matrix whoami against this origin
      // from the SDK's own context. Never export its access token to this process.
      const me = await readMatrixWhoami(matrix);
      requireMatch(
        me?.origin === matrix &&
          me.user_id === row.mxid &&
          me.device_id === row.device &&
          (me.is_guest === undefined || me.is_guest === false),
      );
      await live(); // Fail closed if this app session was revoked during Matrix IO.
    } catch {
      // No bearer, private mapping, server body or user-identifying error in output.
      throw Error(CHECK_FAILED);
    }
    return operation(); // No reusable authorization grant. In-flight operations are not recalled.
  };
}
