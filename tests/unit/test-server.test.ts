import { expect, it } from "vitest";
import {
  browserServerEnvironment,
  selectBrowserDatabase,
} from "../../scripts/test-server";

const source = {
  DB_DEVELOPMENT_TARGET: "127.0.0.1:5432/dev/dev",
  DB_TEST_TARGET: "127.0.0.1:5432/integration/integration",
  DB_BROWSER_TARGET: "127.0.0.1:5432/browser/browser",
  BROWSER_DATABASE_URL: "postgresql://browser:fixture@127.0.0.1:5432/browser",
  NODE_OPTIONS: "--expose-gc",
  PGHOST: "wrong.example",
  PORT: "3000",
};

it("requires an explicit, matching, non-development Chromium target", () => {
  expect(() => selectBrowserDatabase({})).toThrow(/DB_BROWSER_TARGET/);
  expect(() =>
    selectBrowserDatabase({
      ...source,
      BROWSER_DATABASE_URL: source.BROWSER_DATABASE_URL + "?schema=unexpected",
    }),
  ).toThrow(/URL options/);
  expect(() =>
    selectBrowserDatabase({
      ...source,
      DB_DEVELOPMENT_TARGET: source.DB_BROWSER_TARGET,
    }),
  ).toThrow(/separate database and role/);
  expect(() =>
    selectBrowserDatabase({
      ...source,
      DB_TEST_TARGET: source.DB_BROWSER_TARGET,
    }),
  ).toThrow(/separate database and role/);
  expect(() =>
    selectBrowserDatabase({
      ...source,
      DB_SHADOW_TARGET: source.DB_BROWSER_TARGET,
    }),
  ).toThrow(/separate database and role/);
});

it("passes an explicit production-mode loopback allowlist to the child", () => {
  expect(browserServerEnvironment(selectBrowserDatabase(source))).toEqual({
    NODE_ENV: "production",
    DATABASE_URL: source.BROWSER_DATABASE_URL,
    HOST: "127.0.0.1",
    PORT: "4174",
    APP_ORIGIN: "http://127.0.0.1:4174",
    EXAMPLE_NOTES_ENABLED: "true",
  });
});
