import { defineConfig } from "@playwright/test";

const binary = process.env.PLAYWRIGHT_CHROMIUM_PATH;
const browserServer = (port: number) => {
  const origin = `http://localhost:${port}`;
  return {
    command: "node --disable-warning=ExperimentalWarning server/index.ts",
    url: `${origin}/api/v1/status`,
    env: {
      PORT: String(port),
      DECOGNITO_ORIGIN: origin,
      DECOGNITO_DB: ":memory:",
    },
    timeout: 15_000,
  };
};
export default defineConfig({
  testDir: "./tests/browser",
  workers: 1,
  use: {
    baseURL: "http://localhost:3103",
    ...(binary ? { launchOptions: { executablePath: binary } } : {}),
  },
  // This scenario creates two participants against the real API. Give it an
  // independent listener, database, and ordinary signup budget.
  webServer: [browserServer(3103), browserServer(3104)],
});
