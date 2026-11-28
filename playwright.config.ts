import { defineConfig } from "@playwright/test";
import { shellWebServer } from "./playwright.shell.config";
import { notesBrowserOrigin } from "./scripts/test-server";

export default defineConfig({
  testDir: "./tests/e2e",
  use: { baseURL: notesBrowserOrigin },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: [
    shellWebServer,
    {
      command: "yarn start:test",
      url: `${notesBrowserOrigin}/healthz`,
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 12_000 },
    },
  ],
});
