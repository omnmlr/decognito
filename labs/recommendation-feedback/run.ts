import {
  arms,
  design,
  rates,
  seeds,
  simulate,
  world,
  type Obs,
  type Rates,
  type Scenario,
} from "./model.ts";
const flag = process.argv[2];
if (process.argv.length > 3 || (flag !== undefined && flag !== "--rows"))
  throw Error("Use no flag or --rows");
export type Row = {
  seed: number;
  scenario: Scenario;
  arm: string;
  observed: Obs;
  rates: Rates;
};
const rows: Row[] = [];
for (const supply of [12, 96])
  for (const visitors of [2, 6])
    for (const aligned of [false, true])
      for (const seed of seeds) {
        const scenario = { supply, visitors, aligned },
          facts = world(seed, scenario);
        for (const [arm, policy] of Object.entries(arms)) {
          const observed = simulate(facts, seed, scenario, policy);
          rows.push({ seed, scenario, arm, observed, rates: rates(observed) });
        }
      }
const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
const avg = (rs: Row[], key: keyof Rates) =>
  mean(rs.flatMap((r) => (r.rates[key] === null ? [] : [r.rates[key]!])));
const f = (n: number) => (Number.isFinite(n) ? n.toFixed(5) : "NA");
const table = (heads: string[], values: (string | number)[][]) =>
  [heads, ...values].map((r) => r.join("\t")).join("\n");
if (flag === "--rows") {
  for (const r of rows) console.log(JSON.stringify(r));
} else {
  console.log(
    "Synthetic first useful reply, v1. Six worlds per scenario; policy effects are paired by seed. Fractions, not percentages.",
  );
  const keys = [
    "firstUseful",
    "firstReply",
    "everShown",
    "displays",
    "restrictedWait",
    "inspectedPerVisit",
    "scoredPerVisit",
    "slotChanged",
  ] as const;
  console.log(
    table(
      ["arm", ...keys],
      Object.keys(arms).map((arm) => [
        arm,
        ...keys.map((k) =>
          f(
            avg(
              rows.filter((r) => r.arm === arm),
              k,
            ),
          ),
        ),
      ]),
    ),
  );
  console.log(
    "\nContrast vs baseline. Primary: firstUseful within 12h. The two coverages are measured on the same unmodified BASELINE exposure trace.",
  );
  const cells: (string | number)[][] = [];
  for (const supply of [12, 96])
    for (const visitors of [2, 6])
      for (const aligned of [false, true]) {
        const cell = rows.filter(
          (r) =>
            r.scenario.supply === supply &&
            r.scenario.visitors === visitors &&
            r.scenario.aligned === aligned,
        );
        const base = cell.filter((r) => r.arm === "baseline");
        const paired = (key: keyof Rates, arm: string) =>
          base.map(
            (b) =>
              cell.find((r) => r.seed === b.seed && r.arm === arm)!.rates[
                key
              ]! - b.rates[key]!,
          );
        const both = paired("firstUseful", "both");
        const coverage = (key: "recentDemand" | "extraDemand") =>
          base.reduce((a, r) => a + r.observed[key], 0) /
          base.reduce((a, r) => a + r.observed.eligibleDemand, 0);
        cells.push([
          supply,
          visitors,
          aligned ? "aligned" : "independent",
          base.reduce((a, r) => a + r.observed.eligible, 0),
          f(avg(base, "firstUseful")),
          f(mean(paired("firstUseful", "slot"))),
          f(mean(paired("firstUseful", "wide"))),
          f(mean(both)),
          f(Math.min(...both)),
          f(Math.max(...both)),
          both.filter((v) => v > 0).length,
          f(mean(paired("firstReply", "both"))),
          f(mean(paired("everShown", "both"))),
          f(mean(paired("restrictedWait", "both"))),
          f(coverage("recentDemand")),
          f(coverage("extraDemand")),
        ]);
      }
  console.log(
    table(
      [
        "posts/h",
        "visits/h",
        "skill",
        "cohortAcrossSeeds",
        "baseUseful",
        "deltaSlot",
        "deltaWide",
        "deltaBoth",
        "bothMin",
        "bothMax",
        "seedsPositive",
        "deltaFirstReply",
        "deltaReach",
        "deltaWaitH",
        "sameStateRecentCoverage",
        "sameStateExtendedCoverage",
      ],
      cells,
    ),
  );
  console.log(
    "\nThe useful label is fictional and never visible to ranking. No deployment, interaction recording, or evidence of human satisfaction.",
  );
}
