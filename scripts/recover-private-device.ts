import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createPrivateMatrixRelay } from "../server/private-matrix-relay.ts";

const generationId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type ExactUnknown = {
  generation: string;
  userId: string;
  deviceId: string;
};

// The offline operator supplies a separate relay fence. The local write lock
// cannot prove an old provider request has finished, but prevents replacement
// of the slot between our selection, blocking network call and settlement.
export async function recoverUnknownPrivateDevice(
  store: DatabaseSync,
  generation: string,
  serverName: string,
  deleteExact: (device: Readonly<ExactUnknown>) => Promise<boolean>,
): Promise<"revoked" | "not-unknown" | "unconfirmed"> {
  if (!generationId.test(generation)) throw Error("Invalid generation.");
  store.exec("BEGIN IMMEDIATE");
  try {
    const target = store
      .prepare(
        `SELECT generation,userId,deviceId FROM slots
         WHERE generation=? AND state='unknown' AND bearer IS NULL`,
      )
      .get(generation) as ExactUnknown | undefined;
    if (!target) return "not-unknown";
    if (
      !/^@dc_[0-9a-f]{32}$/.test(target.userId.split(":")[0] ?? "") ||
      !target.userId.endsWith(":" + serverName) ||
      target.userId.split(":").length !== 2 ||
      !/^D[0-9a-f]{32}$/.test(target.deviceId)
    )
      throw Error("Unexpected private device identity.");
    let removed = false;
    try {
      removed = (await deleteExact(Object.freeze(target))) === true;
    } catch {
      // Timeouts and protocol errors are not evidence of cleanup.
    }
    if (!removed) return "unconfirmed";
    const result = store
      .prepare(
        `UPDATE slots SET state='revoked',bearer=NULL,curve25519=NULL,ed25519=NULL
         WHERE generation=? AND userId=? AND deviceId=? AND state='unknown'`,
      )
      .run(generation, target.userId, target.deviceId);
    if (result.changes !== 1) throw Error("Recovery identity changed.");
    store.exec("COMMIT");
    return "revoked";
  } finally {
    if (store.isTransaction) store.exec("ROLLBACK");
  }
}

function existingPrivateFile(path: string | undefined, limit?: number) {
  if (!path || !isAbsolute(path) || realpathSync(path) !== path)
    throw Error("An existing canonical absolute path is required.");
  const stats = lstatSync(path);
  const parent = lstatSync(dirname(path));
  const uid = process.getuid?.();
  if (
    uid === undefined ||
    !stats.isFile() ||
    !parent.isDirectory() ||
    stats.uid !== uid ||
    parent.uid !== uid ||
    (stats.mode & 0o077) !== 0 ||
    (parent.mode & 0o077) !== 0 ||
    (limit !== undefined && stats.size > limit)
  )
    throw Error("Use private files owned by the service account.");
  return path;
}

async function runCli([operation, generation, ...rest]: string[]) {
  if (
    rest.length > 0 ||
    (operation !== "--list-unknown" &&
      operation !== "--after-fenced-relay-restart") ||
    (operation === "--list-unknown" && generation !== undefined) ||
    (operation === "--after-fenced-relay-restart" &&
      (!generation || !generationId.test(generation)))
  )
    throw Error("Invalid operator arguments.");
  const path = existingPrivateFile(process.env.DECOGNITO_PRIVATE_MESSAGES_DB);
  process.umask(0o077);
  const inventory = operation === "--list-unknown";
  const store = new DatabaseSync(path, { readOnly: inventory, timeout: 0 });
  try {
    if (inventory) {
      const rows = store
        .prepare(
          "SELECT generation FROM slots WHERE state='unknown' ORDER BY generation LIMIT 128",
        )
        .all();
      for (const row of rows) {
        if (
          typeof row.generation !== "string" ||
          !generationId.test(row.generation)
        )
          throw Error("Invalid recovery record.");
        console.log(row.generation);
      }
      return;
    }
    const origin = process.env.DECOGNITO_PRIVATE_MATRIX_ORIGIN;
    const serverName = process.env.DECOGNITO_PRIVATE_MATRIX_SERVER;
    const tokenFile = existingPrivateFile(
      process.env.DECOGNITO_PRIVATE_MATRIX_APPSERVICE_TOKEN_FILE,
      68,
    );
    if (!origin || !serverName || !generation)
      throw Error("Missing relay settings.");
    const relay = createPrivateMatrixRelay({
      origin: new URL(origin),
      serverName,
      appserviceBearer: readFileSync(tokenFile, "utf8").trim(),
    });
    const outcome = await recoverUnknownPrivateDevice(
      store,
      generation,
      serverName,
      (slot) => relay.remove(slot),
    );
    if (outcome === "revoked")
      console.log("Exact device revocation confirmed.");
    else {
      process.exitCode = 1;
      console.error(
        outcome === "not-unknown"
          ? "No matching quarantined generation."
          : "Provider did not confirm cleanup. Hold preserved.",
      );
    }
  } finally {
    store.close();
  }
}

if (import.meta.main)
  await runCli(process.argv.slice(2)).catch(() => {
    process.exitCode = 2;
    console.error("Private device recovery did not confirm settlement.");
  });
