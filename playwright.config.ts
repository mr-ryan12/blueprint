import { defineConfig } from "@playwright/test";

const host = "127.0.0.1";
const port = "4173";
const baseURL = `http://${host}:${port}`;

export default defineConfig({
  testDir: "./tests/e2e",
  use: { baseURL },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: {
    command: "yarn start",
    env: {
      HOST: host,
      PORT: port,
      APP_ORIGIN: baseURL,
      DATABASE_URL: "postgresql://placeholder@127.0.0.1:1/blueprint_shell",
      EXAMPLE_NOTES_ENABLED: "false",
      LOG_LEVEL: "info",
    },
    url: baseURL,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 12_000 },
  },
});
