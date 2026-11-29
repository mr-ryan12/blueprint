import { describe, expect, it } from "vitest";
import { EnvironmentError, parseEnvironment } from "../../app/lib/env.server";

const validEnvironment = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://placeholder@127.0.0.1:1/blueprint",
  APP_ORIGIN: "https://blueprint.example",
};

describe("startup configuration", () => {
  it("defaults to a production listener with the example off", () => {
    expect(parseEnvironment(validEnvironment)).toMatchObject({
      host: "0.0.0.0",
      port: 3000,
      logLevel: "info",
      settings: {
        trustedOrigin: "https://blueprint.example",
        exampleNotesEnabled: false,
      },
    });
  });

  it("defaults to a development loopback listener with the example on", () => {
    expect(
      parseEnvironment({ ...validEnvironment, NODE_ENV: "development" }),
    ).toMatchObject({
      host: "127.0.0.1",
      settings: { exampleNotesEnabled: true },
    });
  });

  it("parses explicit settings with a canonical origin and boolean", () => {
    expect(
      parseEnvironment({
        ...validEnvironment,
        APP_ORIGIN: "https://Blueprint.Example:443/",
        EXAMPLE_NOTES_ENABLED: "true",
        HOST: "::1",
        LOG_LEVEL: "warn",
      }),
    ).toMatchObject({
      host: "::1",
      logLevel: "warn",
      settings: {
        trustedOrigin: "https://blueprint.example",
        exampleNotesEnabled: true,
      },
    });
    expect(
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: "development",
        EXAMPLE_NOTES_ENABLED: "false",
      }).settings.exampleNotesEnabled,
    ).toBe(false);
  });

  it.each([
    ["1", 1],
    ["4173", 4173],
    ["65535", 65535],
  ])("accepts decimal port %s", (value, expected) => {
    expect(parseEnvironment({ ...validEnvironment, PORT: value }).port).toBe(
      expected,
    );
  });

  it.each(["", "0", "65536", "4173.5", " 4173", "0x104d", "4e3", "abc"])(
    "rejects invalid PORT %j",
    (value) => {
      expect(() =>
        parseEnvironment({ ...validEnvironment, PORT: value }),
      ).toThrow("PORT. Use a decimal integer between 1 and 65535.");
    },
  );

  it.each([
    ["NODE_ENV", "staging"],
    ["DATABASE_URL", "https://example.test/database"],
    ["DATABASE_URL", "postgresql:///database"],
    ["DATABASE_URL", "postgresql://localhost:5432/"],
    ["DATABASE_URL", "postgresql://localhost:not-a-port/database"],
    ["DATABASE_URL", "postgresql://bad%credential@localhost/database"],
    ["HOST", ""],
    ["HOST", "localhost:5432"],
    ["HOST", "name/bad"],
    ["APP_ORIGIN", "https://user:password@blueprint.example"],
    ["APP_ORIGIN", "https://blueprint.example/private"],
    ["APP_ORIGIN", "https://blueprint.example/?query"],
    ["APP_ORIGIN", "https://blueprint.example/#"],
    ["APP_ORIGIN", "file://blueprint.example"],
    ["LOG_LEVEL", "verbose"],
    ["EXAMPLE_NOTES_ENABLED", "1"],
    ["EXAMPLE_NOTES_ENABLED", "TRUE"],
  ])("rejects invalid %s input", (key, value) => {
    expect(() =>
      parseEnvironment({ ...validEnvironment, [key]: value }),
    ).toThrow(`- ${key}.`);
  });

  it("reports missing and invalid fields together without their values", () => {
    function parseInvalid() {
      return parseEnvironment({
        LOG_LEVEL: "synthetic-sensitive-setting",
        DATABASE_URL: "postgresql://synthetic-sensitive-db",
      });
    }

    expect(parseInvalid).toThrow(EnvironmentError);
    expect(parseInvalid).toThrow(
      /^Invalid startup configuration\.\n- NODE_ENV\.[^\n]+\n- DATABASE_URL\.[^\n]+\n- APP_ORIGIN\.[^\n]+\n- LOG_LEVEL\.[^\n]+$/,
    );
    expect(parseInvalid).not.toThrow(/synthetic-sensitive/);
  });
});
