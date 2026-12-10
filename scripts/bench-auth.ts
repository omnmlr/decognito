import { performance } from "node:perf_hooks";
import { argon2id } from "hash-wasm";
import { derive } from "../server/auth.ts";

const iterations = 10;
const salt = Buffer.alloc(16, 37);
const password = "Local benchmark input only";
const wasm = () =>
  argon2id({
    password,
    salt,
    memorySize: 65_536,
    iterations: 3,
    parallelism: 1,
    hashLength: 32,
  });
const cases = [
  { name: "Node Argon2id, serial", run: () => derive(password, salt) },
  {
    name: "Node Argon2id, pairs",
    run: () => Promise.all([derive(password, salt), derive(password, salt)]),
  },
  { name: "Wasm Argon2id, serial", run: wasm },
];
if ((await derive(password, salt)).toString("hex") !== (await wasm()))
  throw new Error("Argon2id implementations disagree.");
console.log(
  `${process.version}, ${process.arch}, matching outputs, 64 MiB, 3 passes, parallelism 1`,
);
for (const item of cases) {
  const timings: number[] = [];
  const cpu = process.cpuUsage();
  for (let index = 0; index < iterations; index++) {
    const start = performance.now();
    await item.run();
    timings.push(performance.now() - start);
  }
  const used = process.cpuUsage(cpu);
  timings.sort((a, b) => a - b);
  const cpuMs = ((used.user + used.system) / 1000 / iterations).toFixed(1);
  console.log(
    `${item.name}: median wall ${timings[5]!.toFixed(1)} ms, slowest ${timings[9]!.toFixed(1)} ms, mean CPU ${cpuMs} ms`,
  );
}
console.log(
  `Peak process RSS across all cases: ${(process.resourceUsage().maxRSS / 1024).toFixed(1)} MiB`,
);
