import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSyntheticAssignedReview } from "../labs/discussion-report-triage/assigned-review.ts";

let f: ReturnType<typeof createSyntheticAssignedReview>;
const unavailable = { state: "unavailable" };
const excerpt = "Please repost the same link each hour.";
const opened = {
  state: "opened",
  exhibit: { source: "synthetic discussion excerpt", excerpt },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance"] });
  f = createSyntheticAssignedReview();
  f.owner.db.exec(`
    INSERT INTO identities(id,username,created_at)
      VALUES ('author','authorfixture',0), ('reporter','reporterfixture',0);
    INSERT INTO posts(id,author,title,body,type,created_at,anonymous)
      VALUES ('discussion','author','Private marker','Synthetic exercise B. ${excerpt} End of exercise.','Discussion',1,1);
    INSERT INTO reports(reporter,post,reason,created_at)
      VALUES ('reporter','discussion','Private report marker',2);
    PRAGMA query_only=ON;
  `);
});
afterEach(() => {
  f.owner.close();
  vi.useRealTimers();
});

function page() {
  const result = f.reader.first(f.owner.readGrant);
  if (result.state !== "page") throw new Error("Missing page");
  return result.cases[0]!.reference;
}

function session(slot: "A" | "B", fixture = f) {
  const result = fixture.owner.startSession(slot);
  if (result.state !== "started") throw new Error("Missing reviewer");
  return result;
}

function prepare(
  ref: string,
  { assignment, reviewer }: ReturnType<typeof session>,
) {
  const issued = f.issuer.issue(ref, assignment);
  if (issued.state !== "issued") throw new Error("Missing grant");
  const request = reviewer.request(ref, issued.grant);
  if (request.state !== "confirmation-required")
    throw new Error("Missing action");
  return [ref, issued.grant, request.action] as const;
}

it("requires the assigned session even with the exact case, grant and latest action", () => {
  const a = session("A"),
    b = session("B"),
    ref = page();
  const other = createSyntheticAssignedReview();
  try {
    const foreign = session("A", other);
    for (const bad of [
      undefined,
      "A",
      Symbol(),
      a.reviewer,
      f.owner.readGrant,
      foreign.assignment,
    ])
      expect(f.issuer.issue(ref, bad)).toEqual(unavailable);
    expect(f.auditor.recent()).toEqual([]);
    const args = prepare(ref, a);
    for (const { reviewer } of [b, foreign]) {
      expect(reviewer.request(ref, args[1])).toEqual(unavailable);
      expect(reviewer.confirm(...args)).toEqual(unavailable);
    }
    expect(f.auditor.recent()).toStrictEqual([
      { ticket: expect.any(String), reviewer: "A", released: false },
    ]);
    const ticket = f.auditor.recent()[0]!.ticket;
    expect(a.reviewer.confirm(...args)).toStrictEqual(opened);
    expect(a.reviewer.confirm(...args)).toEqual(unavailable);
    const snapshot = f.auditor.recent();
    expect(snapshot).toStrictEqual([{ ticket, reviewer: "A", released: true }]);
    snapshot[0]!.released = false;
    expect(f.auditor.recent()[0]!.released).toBe(true);
    expect(Object.keys(f).sort()).toEqual([
      "auditor",
      "issuer",
      "owner",
      "reader",
    ]);
    expect(Object.keys(a.reviewer).sort()).toEqual(["confirm", "request"]);
  } finally {
    other.owner.close();
  }
});

it("rotation cannot transfer access and unrelated session retirement leaves the assignee intact", () => {
  const old = session("A"),
    ref = page(),
    pending = prepare(ref, old);
  const next = session("A");
  expect(old.reviewer.confirm(...pending)).toEqual(unavailable);
  expect(next.reviewer.confirm(...pending)).toEqual(unavailable);
  expect(f.issuer.issue(ref, old.assignment)).toEqual(unavailable);
  const b = session("B");
  const current = prepare(ref, b);
  f.owner.endSession("A");
  expect(b.reviewer.confirm(...current)).toEqual(opened);
  expect(f.auditor.recent()).toStrictEqual([
    { ticket: expect.any(String), reviewer: "A", released: false },
    { ticket: expect.any(String), reviewer: "B", released: true },
  ]);
});

it.each([
  "owner",
  "issuer",
  "session",
  "replacement",
  "refresh",
  "report removed",
  "expired",
  "unknown body",
] as const)(
  "withholds the excerpt without marking a release after %s",
  (condition) => {
    if (condition === "unknown body")
      f.owner.db.exec(
        "PRAGMA query_only=OFF; UPDATE posts SET body=body || ' Extra private text'",
      );
    const a = session("A"),
      ref = page(),
      args = prepare(ref, a);
    switch (condition) {
      case "owner":
        f.owner.revoke();
        expect(f.owner.startSession("B")).toEqual(unavailable);
        break;
      case "issuer":
        f.issuer.revoke();
        break;
      case "session":
        f.owner.endSession("A");
        break;
      case "replacement":
        prepare(ref, session("B"));
        break;
      case "refresh":
        page();
        break;
      case "report removed":
        f.owner.db.exec("PRAGMA query_only=OFF; DELETE FROM reports");
        break;
      case "expired":
        vi.advanceTimersByTime(60_000);
        break;
    }
    expect(a.reviewer.confirm(...args)).toEqual(unavailable);
    expect(f.auditor.recent().every((r) => !r.released)).toBe(true);
    f.owner.close();
    expect(f.auditor.recent()).toEqual([]);
    expect(a.reviewer.confirm(...args)).toEqual(unavailable);
  },
);

it("refuses new grants at capacity and expires only due receipts at the boundary", () => {
  const a = session("A"),
    ref = page();
  expect(a.reviewer.confirm(...prepare(ref, a))).toEqual(opened);
  vi.advanceTimersByTime(1);
  const issue = () => {
    const result = f.issuer.issue(ref, a.assignment);
    if (result.state !== "issued") throw new Error("Missing ticket");
    return result.ticket;
  };
  const retained = Array.from({ length: 7 }, issue);
  expect(new Set(retained).size).toBe(7);
  expect(f.issuer.issue(ref, a.assignment)).toEqual(unavailable);
  vi.advanceTimersByTime(119_998);
  expect(f.issuer.issue(ref, a.assignment)).toEqual(unavailable);
  expect(f.auditor.recent()).toHaveLength(8);
  vi.advanceTimersByTime(1);
  const ticket = issue();
  expect(f.auditor.recent().map((r) => r.ticket)).toEqual([
    ...retained,
    ticket,
  ]);
  vi.advanceTimersByTime(1);
  expect(f.auditor.recent()).toStrictEqual([
    { ticket, reviewer: "A", released: false },
  ]);
  vi.advanceTimersByTime(119_999);
  expect(f.auditor.recent()).toEqual([]);
});
