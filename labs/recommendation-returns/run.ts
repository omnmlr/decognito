import { policies, replay } from "./model.ts";
import { seeds } from "../recommendation-feedback/model.ts";
const flag = process.argv[2];
if (process.argv.length > 3 || (flag !== undefined && flag !== "--rows"))
  throw Error("Use no flag or --rows");
if (!flag)
  console.log(
    [
      "posts/h",
      "readers",
      "extra",
      "policy",
      "eligible",
      "reach",
      "answered",
      "useful",
      "repeatShare",
      "extraShare",
      "topics",
      "ageHours",
      "winsVsOldest",
      "lossesVsOldest",
    ].join("\t"),
  );
for (const supply of [2, 12, 48])
  for (const returning of [false, true])
    for (const extra of [false, true]) {
      const scenario = { supply, returning, extra };
      const runs = seeds.map((seed) =>
        policies.map((policy) => {
          const stats = replay(seed, scenario, policy);
          if (flag)
            console.log(JSON.stringify({ seed, scenario, policy, stats }));
          return stats;
        }),
      );
      if (flag) continue;
      for (const [index, policy] of policies.entries()) {
        const sum = (key: keyof ReturnType<typeof replay>) =>
          runs.reduce((total, r) => total + r[index]![key], 0);
        const ratio = (
          n: keyof ReturnType<typeof replay>,
          d: keyof ReturnType<typeof replay>,
        ) => (sum(d) ? (sum(n) / sum(d)).toFixed(5) : "NA");
        const paired = runs.map(
          (r) => r[index]!.useful - r[policies.indexOf("oldest")]!.useful,
        );
        console.log(
          [
            supply,
            returning ? "return" : "once",
            Number(extra),
            policy,
            sum("eligible"),
            ratio("reached", "eligible"),
            ratio("answered", "eligible"),
            ratio("useful", "eligible"),
            ratio("repeats", "displays"),
            ratio("extra", "displays"),
            ratio("topics", "visits"),
            ratio("ageHours", "displays"),
            paired.filter((v) => v > 0).length,
            paired.filter((v) => v < 0).length,
          ].join("\t"),
        );
      }
    }
