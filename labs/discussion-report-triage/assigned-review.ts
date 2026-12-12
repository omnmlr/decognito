import { randomUUID } from "node:crypto";
import { createSyntheticCaseEvidence } from "./reader.ts";

// Exercise parameters only. A reservation outlives the 60 s evidence grant.
const capacity = 8;
const retentionMs = 120_000;
type Reviewer = "A" | "B";
type Receipt = {
  issuedAt: number;
  ticket: string;
  reviewer: Reviewer;
  released: boolean;
};
const unavailable = () => ({ state: "unavailable" }) as const;

// Keep the original bearer-grant exercise private to this fixture. The issuer
// receives an assignment handle, never the reviewer's callable interface.
export function createSyntheticAssignedReview() {
  const evidence = createSyntheticCaseEvidence();
  const sessions = new Map<Reviewer, symbol>();
  let enabled = true;
  let receipts: Receipt[] = [];
  let active: Receipt | undefined;

  function revoke() {
    active = undefined;
    evidence.issuer.revoke();
  }
  function prune() {
    const now = performance.now();
    receipts = receipts.filter(({ issuedAt }) => {
      const age = now - issuedAt;
      return age >= 0 && age < retentionMs;
    });
    if (active && !receipts.includes(active)) revoke();
  }
  function issue(reference: unknown, assignment: unknown) {
    revoke();
    prune();
    if (receipts.length >= capacity) return unavailable();
    for (const [reviewer, handle] of sessions) {
      if (handle !== assignment) continue;
      const issued = evidence.issuer.issue(reference);
      if (issued.state !== "issued") return unavailable();
      active = {
        issuedAt: performance.now(),
        ticket: randomUUID(),
        reviewer,
        released: false,
      };
      receipts.push(active);
      return { ...issued, ticket: active.ticket };
    }
    return unavailable();
  }

  function endSession(slot: Reviewer) {
    if (active?.reviewer === slot) revoke();
    sessions.delete(slot);
  }
  function startSession(slot: Reviewer) {
    if (!enabled || (slot !== "A" && slot !== "B")) return unavailable();
    endSession(slot);
    const assignment = Symbol();
    sessions.set(slot, assignment);
    function assigned() {
      prune();
      return sessions.get(slot) === assignment && active?.reviewer === slot;
    }
    const reviewer = Object.freeze({
      request(reference: unknown, grant: unknown) {
        if (!assigned()) return unavailable();
        return evidence.reviewer.request(reference, grant);
      },
      confirm(reference: unknown, grant: unknown, action: unknown) {
        if (!assigned() || !active) return unavailable();
        const result = evidence.reviewer.confirm(reference, grant, action);
        if (result.state === "opened") {
          // Mark the reserved record synchronously before returning any text.
          active.released = true;
          revoke();
        }
        return result;
      },
    });
    return { state: "started", assignment, reviewer } as const;
  }

  function stop() {
    enabled = false;
    sessions.clear();
    revoke();
    evidence.owner.revoke();
  }
  return {
    owner: {
      db: evidence.owner.db,
      readGrant: evidence.owner.readGrant,
      startSession,
      endSession,
      revoke: stop,
      close() {
        stop();
        receipts = [];
        evidence.owner.close();
      },
    },
    reader: evidence.reader,
    issuer: Object.freeze({ issue, revoke }),
    auditor: Object.freeze({
      recent() {
        prune();
        return receipts.map(({ ticket, reviewer, released }) => ({
          ticket,
          reviewer,
          released,
        }));
      },
    }),
  };
}
