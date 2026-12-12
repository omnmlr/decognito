import { expect, it } from "vitest";
import {
  replay,
  world,
  type Visit,
} from "../labs/match-admission-pressure/replay.ts";

function entrant(join: number, overrides: Partial<Visit> = {}): Visit {
  return {
    join,
    choice: { mode: "shared", topics: ["design"] },
    introduction: { delay: 1000, action: "yes" },
    conversation: { delay: 2000, action: "yes" },
    ...overrides,
  };
}

it("counts each occupied seat to the older ticket cutoff, even after both decisions", () => {
  const fixture = { visits: [entrant(15_000), entrant(17_000)], blocks: [] };
  const early = replay(fixture, 2, "early");
  expect(early).toEqual({
    intentions: 2,
    refused: 0,
    offers: 2,
    introduced: 2,
    both: 2,
    expiredOffered: 0,
    expiredIntroduced: 0,
    withdrawn: 0,
    rare: 2,
    rareRefused: 0,
    rareOffered: 2,
    rareIntroduced: 2,
    rareWaitMs: 4000,
    inertMs: 30_000,
    waitingMs: 2000,
    offeredMs: 2000,
    introducedMs: 4000,
    bothMs: 200_000,
  });
  expect(replay(fixture, 2, "fixed")).toEqual({ ...early, inertMs: 0 });
  expect(replay(fixture, 2, "full")).toEqual({
    ...early,
    inertMs: 0,
    bothMs: 230_000,
  });
});

it("makes the deadline win over the second approval and keeps the absolute-cutoff contrast separate", () => {
  const fixture = {
    visits: [
      entrant(15_000, { introduction: { delay: 500, action: "yes" } }),
      entrant(119_000),
    ],
    blocks: [],
  };
  for (const arm of ["early", "fixed"] as const)
    expect(replay(fixture, 2, arm)).toMatchObject({
      offers: 2,
      expiredOffered: 2,
      introduced: 0,
      both: 0,
      rareWaitMs: 240_000,
    });
  expect(replay(fixture, 2, "full")).toMatchObject({
    expiredOffered: 0,
    introduced: 2,
    both: 2,
  });
});

it("never retries a refusal and cancels pending decisions at an explicit withdrawal", () => {
  const fixture = {
    visits: [
      entrant(15_000, { withdrawal: 5000 }),
      entrant(18_000, { introduction: { delay: 2000, action: "yes" } }),
      entrant(31_000),
      entrant(34_000),
    ],
    blocks: [],
  };
  expect(replay(fixture, 2, "early")).toMatchObject({
    intentions: 4,
    refused: 2,
    rareRefused: 2,
    offers: 2,
    withdrawn: 2,
    introduced: 0,
    both: 0,
  });
  expect(replay(fixture, 2, "fixed")).toMatchObject({
    intentions: 4,
    refused: 0,
    rareRefused: 0,
    offers: 4,
    withdrawn: 2,
    introduced: 2,
    both: 2,
  });
});

it("honors a prior block in either direction and never treats Anywhere as consent to override Shared", () => {
  const visits = [
    entrant(15_000),
    entrant(17_000, { choice: { mode: "anywhere", topics: [] } }),
    entrant(18_000),
  ];
  for (const [a, b] of [
    [0, 2],
    [2, 0],
  ] as const)
    expect(replay({ visits, blocks: [[a, b]] }, 3, "fixed")).toMatchObject({
      refused: 0,
      offers: 0,
      introduced: 0,
      both: 0,
      waitingMs: 315_000,
    });
  expect(replay({ visits, blocks: [] }, 3, "fixed").offers).toBe(2);
});

it("does not infer a second-stage decision or free the pair when one side stays silent", () => {
  const visits = [
    entrant(15_000),
    entrant(17_000, { conversation: { action: "silent", delay: 1 } }),
    entrant(70_000),
  ];
  expect(replay({ visits, blocks: [] }, 2, "fixed")).toMatchObject({
    refused: 1,
    offers: 2,
    introduced: 2,
    both: 0,
    expiredIntroduced: 2,
    introducedMs: 204_000,
  });
});

it("replays mixed arrivals deterministically without crossing the capacity-free control", () => {
  const sample = world(200_001, 90, true);
  const early = replay(sample, 64, "early");
  expect(early.refused).toBe(0);
  expect(replay(sample, 64, "fixed")).toEqual({ ...early, inertMs: 0 });
  const pressured = replay(sample, 12, "early");
  expect(pressured.refused).toBeGreaterThan(0);
  expect(replay(world(200_001, 90, true), 12, "early")).toEqual(pressured);
});

it("can displace a whole compatible pair when a different admission succeeds", () => {
  // A and B withdraw together at t=20s. Early C requests a seat at t=10s
  // and is refused. Fixed C gets one at t=25s and cannot match D.
  const choice: Visit["choice"] = { mode: "shared", topics: ["music"] };
  const visits = [
    entrant(15_000, { withdrawal: 5000, choice }),
    entrant(17_000, { choice }),
    entrant(25_000, { choice }),
    entrant(40_000),
    entrant(41_000),
  ];
  expect(replay({ visits, blocks: [] }, 2, "early")).toMatchObject({
    refused: 1,
    rareRefused: 0,
    introduced: 4,
    rareIntroduced: 2,
  });
  expect(replay({ visits, blocks: [] }, 2, "fixed")).toMatchObject({
    refused: 1,
    rareRefused: 1,
    introduced: 2,
    rareIntroduced: 0,
  });
});
