import { Context } from "hono";
import { createApp } from "../../server/app.ts";
import { sessions } from "../../server/auth.ts";
import { openDatabase } from "../../server/db.ts";
import {
  createMatchService,
  type MatchState,
} from "../../server/match-service.ts";

// Unmounted, single-owner, synthetic composition. No caller can supply a DB,
// origin, account ID, route handler or lifecycle callback. No network listener.
export const fixtureOrigin = "http://127.0.0.1";
type Service = ReturnType<typeof createMatchService>;
type Options = Omit<Parameters<typeof createMatchService>[1], "secure"> & {
  sweepEveryMs: number;
};

export function createMatchAccountFixture(options: Options) {
  const { now, sweepEveryMs } = options;
  if (
    !Number.isSafeInteger(sweepEveryMs) ||
    sweepEveryMs < 1 ||
    sweepEveryMs > 60_000
  )
    throw new RangeError("Invalid fixture sweep interval");
  const db = openDatabase(":memory:");
  let service: Service | undefined;
  let app: ReturnType<typeof createApp>;
  try {
    app = createApp(db, fixtureOrigin, now);
    service = createMatchService(db, { ...options, secure: false });
  } catch (error) {
    db.close();
    throw error;
  }
  const auth = sessions(db, false, now);
  let busy = false,
    closed = false;
  let timer: ReturnType<typeof setInterval>;
  function stopMatch() {
    service = undefined;
    clearInterval(timer);
  }
  // A failed cleanup makes every Match control unavailable, rather than silently
  // resuming an instance that may have missed a short-lived committed block.
  function reconcile(retiring?: string) {
    try {
      if (retiring) service?.afterIdentityRetired(retiring);
      service?.sweep();
    } catch {
      stopMatch();
    }
  }
  timer = setInterval(() => {
    if (!busy) reconcile();
  }, sweepEveryMs);
  timer.unref();
  function withOwner<T>(
    cookie: string,
    fallback: T,
    operation: (running: Service, c: Context) => T,
  ): T {
    if (!service || busy) return fallback;
    const c = new Context(new Request(fixtureOrigin, { headers: { cookie } }));
    return operation(service, c);
  }
  const denied: MatchState = Object.freeze({ state: "unavailable" });
  return {
    // The fixture owner sequences account operations; do not buffer credentials
    // or allow a competing unblock to overtake post-commit reconciliation.
    async account(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.origin !== fixtureOrigin || !url.pathname.startsWith("/api/v1/"))
        throw new RangeError("Expected an in-process fixture request");
      if (closed || busy) throw new Error("Fixture unavailable");
      busy = true;
      let retiring: string | undefined;
      try {
        if (request.method === "DELETE")
          retiring = auth.read(new Context(request))?.id;
        return await app.fetch(request);
      } finally {
        // Even an unconfirmed response is not proof of rollback. The service
        // checks the actual committed tombstone for this caller, live sessions,
        // both block directions and expiry. Never clear by mere request intent.
        try {
          reconcile(retiring);
        } finally {
          busy = false;
        }
      }
    },
    status(cookie: string) {
      return withOwner(cookie, denied, (s, c) => s.status(c));
    },
    prepare(cookie: string) {
      return withOwner(cookie, denied, (s, c) => s.prepare(c));
    },
    join(cookie: string, ticket: string, choice: unknown) {
      return withOwner(cookie, denied, (s, c) => s.join(c, ticket, choice));
    },
    accept(
      cookie: string,
      ticket: string,
      stage: "introduction" | "conversation",
    ) {
      return withOwner(cookie, denied, (s, c) => s.accept(c, ticket, stage));
    },
    leave(cookie: string, ticket: string) {
      return withOwner(cookie, denied, (s, c) => s.leave(c, ticket));
    },
    exclude(cookie: string, ticket: string) {
      return withOwner<ReturnType<Service["excludeCurrentMatch"]>>(
        cookie,
        { exclusion: "not-confirmed" },
        (s, c) => s.excludeCurrentMatch(c, ticket),
      );
    },
    // Diagnostic for the private fixture owner only. No counts or identities.
    running() {
      return Boolean(service);
    },
    close() {
      if (closed) return;
      if (busy)
        throw new Error("Wait for the account operation before closing");
      closed = true;
      stopMatch();
      db.close();
    },
  };
}
