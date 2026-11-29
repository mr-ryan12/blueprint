import { defineConfig } from "@playwright/test";

export const shellBrowserOrigin = "http://127.0.0.1:4173";
export const shellWebServer = {
  command: "yarn start",
  env: {
    HOST: "127.0.0.1",
    PORT: "4173",
    APP_ORIGIN: shellBrowserOrigin,
    DATABASE_URL: "postgresql://placeholder@127.0.0.1:1/blueprint_shell",
    EXAMPLE_NOTES_ENABLED: "false",
    LOG_LEVEL: "info",
  },
  url: shellBrowserOrigin,
  reuseExistingServer: false,
  gracefulShutdown: { signal: "SIGTERM" as const, timeout: 12_000 },
};

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "shell.spec.ts",
  use: { baseURL: shellBrowserOrigin },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: shellWebServer,
});
