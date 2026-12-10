import { spawn } from "node:child_process";

const port = process.env.VITE_PORT ?? "3000";
const api = spawn(
  process.execPath,
  ["--disable-warning=ExperimentalWarning", "server/index.ts"],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      PORT: "3101",
      DECOGNITO_DEV: "1",
      DECOGNITO_ORIGIN:
        process.env.DECOGNITO_ORIGIN ?? `http://localhost:${port}`,
    },
  },
);
const ui = spawn(
  process.execPath,
  [
    "node_modules/vite/bin/vite.js",
    "--host",
    "localhost",
    "--port",
    port,
    "--strictPort",
  ],
  { stdio: "inherit" },
);
function stop() {
  api.kill();
  ui.kill();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const child of [api, ui])
  child.once("exit", (code) => {
    if (code) process.exitCode = code;
    stop();
  });
