import { defineConfig } from "@playwright/test";

const binary = process.env.PLAYWRIGHT_CHROMIUM_PATH;
export default defineConfig({
  testDir: "./tests/browser",
  workers: 1,
  use: {
    baseURL: "http://localhost:3103",
    ...(binary ? { launchOptions: { executablePath: binary } } : {}),
  },
  webServer: {
    command: "node --disable-warning=ExperimentalWarning server/index.ts",
    url: "http://localhost:3103/api/v1/status",
    env: {
      PORT: "3103",
      DECOGNITO_ORIGIN: "http://localhost:3103",
      DECOGNITO_DB: ":memory:",
    },
    timeout: 15_000,
  },
});
