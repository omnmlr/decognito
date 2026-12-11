import { writeSync } from "node:fs";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

type Dispatch = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

// The application and adapter must await work that can still access SQLite.
// Socket closure alone does not mean an async handler has settled.
export function attachReleaseDrain(
  server: Server,
  dispatch: Dispatch,
  closeStorage: () => void,
  graceMs = 10_000,
) {
  let state: "serving" | "draining" | "finished" = "serving";
  let pending = 0;
  let socketsClosed = false;
  let timer: NodeJS.Timeout;

  function fail(message: string): never {
    // On timeout, do not close SQLite underneath an unresolved handler and
    // then return to it. The OS reclaims the descriptor when this process exits.
    try {
      writeSync(2, message + "\n");
    } finally {
      process.exit(1);
    }
  }
  function finish() {
    if (state !== "draining" || !socketsClosed || pending !== 0) return;
    state = "finished";
    clearTimeout(timer);
    try {
      closeStorage();
    } catch {
      fail("Decognito could not close storage cleanly.");
    }
    console.info("Decognito stopped cleanly.");
  }

  server.on("request", async (req, res) => {
    if (state !== "serving") {
      res.writeHead(503, { Connection: "close", "Cache-Control": "no-store" });
      res.end();
      return;
    }
    pending++;
    // A connection can become idle after close() did its first idle sweep.
    res.once("finish", () => {
      if (state === "draining")
        setImmediate(() => server.closeIdleConnections());
    });
    try {
      await dispatch(req, res);
    } finally {
      pending--;
      finish();
    }
  });

  return function begin() {
    if (state !== "serving") return;
    state = "draining";
    // Keep this timer referenced even if a disconnected client's pending
    // handler is the only work left and has no other event-loop handle.
    timer = setTimeout(
      () =>
        fail("Decognito drain timed out; stopping without a clean shutdown."),
      graceMs,
    );
    server.close((error) => {
      if (error) fail("Decognito could not close the HTTP listener cleanly.");
      socketsClosed = true;
      finish();
    });
    console.info("Decognito draining.");
  };
}
