import {
  generate,
  regimes,
  policies,
  rareOnly,
  replay,
  type Outcome,
} from "./simulation.ts";

function metrics(rows: Outcome[]) {
  const offers = rows.filter((r) => r.peer);
  const rare = rows.filter((r) => rareOnly(r.visit));
  const percent = (n: number, d = rows.length) => (100 * n) / d;
  const ratio = (group: Outcome[]) =>
    percent(group.filter((r) => r.peer).length, group.length);
  const mean = (value: (r: Outcome) => number) =>
    rows.reduce((n, r) => n + value(r), 0) / rows.length;
  return {
    all: ratio(rows),
    rare: ratio(rare),
    rareBy30: percent(
      rare.filter((r) => r.peer && r.wait <= 30_000).length,
      rare.length,
    ),
    multi: ratio(rows.filter((r) => r.visit.topics.length > 1)),
    anywhere: ratio(rows.filter((r) => r.visit.mode === "anywhere")),
    once: ratio(rows.filter((r) => r.visit.id >= 40)),
    frequent: ratio(rows.filter((r) => r.visit.id < 40)),
    by30: percent(offers.filter((r) => r.wait <= 30_000).length),
    seconds: mean((r) => r.wait) / 1000,
    repeat: percent(offers.filter((r) => r.repeat).length, offers.length),
    scans: mean((r) => r.inspected),
  };
}

const seeds = Array.from({ length: 64 }, (_, i) => 17011 + 7919 * i);
const format = (n: number) => n.toFixed(3);

export function report() {
  const lines: string[] = [];
  for (const regime of Object.keys(regimes) as (keyof typeof regimes)[]) {
    const worlds = seeds.map((s) => generate(s, regime));
    for (const avoid of [false, true]) {
      const baseline = worlds.map((w) => metrics(replay(w, "fifo", avoid)));
      for (const policy of policies) {
        const rows = worlds.map((w) => replay(w, policy, avoid));
        const total = metrics(rows.flat());
        const changes = rows.map((r, i) => metrics(r).rare - baseline[i]!.rare);
        if (!lines.length)
          lines.push(
            [
              "regime",
              "avoid",
              "policy",
              ...Object.keys(total),
              "rareWins",
              "rareLosses",
              "rareMinPP",
              "rareMaxPP",
            ].join("\t"),
          );
        lines.push(
          [
            regime,
            Number(avoid),
            policy,
            ...Object.values(total).map(format),
            changes.filter((n) => n > 0).length,
            changes.filter((n) => n < 0).length,
            format(Math.min(...changes)),
            format(Math.max(...changes)),
          ].join("\t"),
        );
      }
    }
  }
  return lines.join("\n") + "\n";
}

if (import.meta.main) process.stdout.write(report());
