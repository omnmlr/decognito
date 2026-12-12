import { policies, replay } from "./model.ts";
import { seeds } from "../recommendation-feedback/model.ts";
const flags = process.argv.slice(2);
if (flags.some((f) => f !== "--rows" && f !== "--sensitivity"))
  throw Error("Use --rows and/or --sensitivity");
const raw = flags.includes("--rows");
const sensitivity = flags.includes("--sensitivity");
const worlds = sensitivity
  ? Array.from({ length: 12 }, (_, i) => 88001 + i)
  : seeds;
if (!raw)
  console.log(
    [
      "posts/h",
      "readers",
      "extra",
      ...(sensitivity ? ["irregular", "secondLook"] : []),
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
function* conditions() {
  if (sensitivity) {
    for (const irregular of [false, true])
      for (const secondLook of [false, true])
        yield {
          scenario: { supply: 48, returning: true, extra: false },
          options: { irregular, secondLook },
        };
  } else {
    for (const supply of [2, 12, 48])
      for (const returning of [false, true])
        for (const extra of [false, true])
          yield {
            scenario: { supply, returning, extra },
            options: { irregular: false, secondLook: false },
          };
  }
}
for (const { scenario, options } of conditions()) {
  const { supply, returning, extra } = scenario;
  const runs = worlds.map((seed) =>
    policies.map((policy) => {
      const stats = replay(seed, scenario, policy, options);
      if (raw)
        console.log(JSON.stringify({ seed, scenario, options, policy, stats }));
      return stats;
    }),
  );
  if (raw) continue;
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
        ...(sensitivity
          ? [Number(options.irregular), Number(options.secondLook)]
          : []),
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
