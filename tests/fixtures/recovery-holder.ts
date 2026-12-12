// Child of the recovery test only. Its working directory is the disposable source.
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

if (!process.send || !existsSync("fixture.sqlite"))
  throw new Error("Missing fixture");
const db = new DatabaseSync("fixture.sqlite", { timeout: 0 });
try {
  db.exec("BEGIN IMMEDIATE");
  // An uncommitted marker lets the parent distinguish rollback from commit.
  db.exec("INSERT INTO metadata VALUES ('pending', 'fixture')");
  process.once("message", (command) => {
    if (command !== "release") throw new Error("Unexpected control");
    db.exec("ROLLBACK");
    db.close();
    process.disconnect();
  });
  process.send("held");
} catch (error) {
  if (!(error instanceof Error && "errcode" in error && error.errcode === 5))
    throw error;
  db.close();
  process.send("busy");
  process.disconnect();
}
