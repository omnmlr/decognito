import assert from "node:assert/strict";
import { arms, replay, world, type Arm } from "./replay.ts";

type Stats = ReturnType<typeof replay>;
function summarize(samples: Stats[], baseline: Stats[]) {
  const total = (key: keyof Stats) => samples.reduce((v, s) => v + s[key], 0);
  const paired = (key: keyof Stats, direction: 1 | -1) =>
    samples.filter(
      (s, i) => Math.sign(s[key] - baseline[i]![key]) === direction,
    ).length;
  const mean = (key: keyof Stats, denominator = total("intentions")) =>
    (total(key) / denominator / 1000).toFixed(3);
  return {
    intended: total("intentions"),
    refused: total("refused"),
    offered: total("offers"),
    introduced: total("introduced"),
    both: total("both"),
    expiredOffered: total("expiredOffered"),
    expiredIntroduced: total("expiredIntroduced"),
    withdrawn: total("withdrawn"),
    rare: total("rare"),
    rareRefused: total("rareRefused"),
    rareOffered: total("rareOffered"),
    rareIntroduced: total("rareIntroduced"),
    rareWait: mean("rareWaitMs", total("rare")),
    inert: mean("inertMs"),
    waiting: mean("waitingMs"),
    offeredTime: mean("offeredMs"),
    introducedTime: mean("introducedMs"),
    bothTime: mean("bothMs"),
    wins: paired("introduced", 1),
    losses: paired("introduced", -1),
    rareWins: paired("rareIntroduced", 1),
    rareLosses: paired("rareIntroduced", -1),
  };
}

export function report(holdout = false) {
  const seeds = holdout
    ? Array.from({ length: 240 }, (_, i) => 300_001 + i)
    : Array.from({ length: 24 }, (_, i) => 200_001 + i);
  const variants: Arm[] = holdout
    ? ["early", "fixed"]
    : ["early", "fixed", "full"];
  const rows = [];
  for (const width of holdout ? [90] : [90, 360])
    for (const slow of [false, true])
      for (const capacity of holdout ? [12] : [12, 64]) {
        const worlds = seeds.map((seed) => world(seed, width, slow));
        const early = worlds.map((w) => replay(w, capacity, "early"));
        for (const arm of variants) {
          const samples =
            arm === "early"
              ? early
              : worlds.map((w) => replay(w, capacity, arm));
          for (const [i, s] of samples.entries()) {
            assert(
              s.both <= s.introduced &&
                s.introduced <= s.offers &&
                s.offers <= s.intentions - s.refused,
            );
            assert(
              s.rareIntroduced <= s.rareOffered &&
                s.rareOffered <= s.rare - s.rareRefused,
            );
            assert.equal(
              s.inertMs,
              (s.intentions - s.refused) * arms[arm].advance,
            );
            if (capacity >= s.intentions) {
              assert.equal(s.refused, 0);
              if (arm === "fixed")
                assert.deepEqual(s, { ...early[i], inertMs: 0 });
            }
          }
          rows.push({
            width,
            response: slow ? "slow" : "prompt",
            capacity,
            arm,
            ...summarize(samples, early),
          });
        }
      }
  return [Object.keys(rows[0]!), ...rows.map((row) => Object.values(row))]
    .map((row) => row.join("\t") + "\n")
    .join("");
}

if (import.meta.main)
  process.stdout.write(report(process.argv.includes("--holdout")));
