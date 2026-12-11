// Only launched by the test, on loopback with an in-memory SQLite database.
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { attachReleaseDrain } from "../../server/release-drain.ts";

const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE events(value INTEGER)");
let release!: () => void;
const work = new Promise<void>((resolve) => {
  release = resolve;
});
const server = createServer();
const drain = attachReleaseDrain(
  server,
  async (_req, res) => {
    console.info("fixture admitted");
    await work;
    db.exec("INSERT INTO events VALUES (1)");
    console.info("fixture committed");
    res.end("complete");
  },
  () => {
    if (db.prepare("SELECT count(*) AS n FROM events").get()?.n !== 1)
      throw new Error("Storage closed before commit");
    db.close();
    console.info("fixture closed once");
  },
  1500,
);
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  process.on("SIGTERM", drain);
  process.on("SIGINT", drain);
  // stdin is a deterministic gate controlled by the test, never a live endpoint.
  process.stdin.once("data", () => {
    release();
    process.stdin.destroy();
  });
  console.info(`Decognito listening on ${address.address}:${address.port}`);
});
