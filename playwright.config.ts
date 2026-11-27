import { defineConfig } from "@playwright/test";

const host = "127.0.0.1";
const port = "4173";
const baseURL = `http://${host}:${port}`;

export default defineConfig({
  testDir: "./tests/e2e",
  use: { baseURL },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: {
    // This shell needs no service prerequisites.
    command: "yarn start",
    env: { HOST: host, PORT: port },
    url: baseURL,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 12_000 },
  },
});
