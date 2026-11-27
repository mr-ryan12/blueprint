import { describe, expect, it } from "vitest";
import { selectDatabaseTarget } from "../../app/lib/db-target.server";
import { parseDatabaseCommand } from "../../scripts/db";

const source = {
  DB_DEVELOPMENT_TARGET: "127.0.0.1:5432/blueprint_dev/dev_actor",
  DATABASE_URL: "postgresql://dev_actor:dummy@127.0.0.1:5432/blueprint_dev",
  DB_TEST_TARGET: "127.0.0.1:5432/blueprint_test/test_actor",
  TEST_DATABASE_URL:
    "postgresql://test_actor:dummy@127.0.0.1:5432/blueprint_test",
};

describe("guarded database commands", () => {
  it("permits only reviewed command shapes and stages development SQL", () => {
    expect(
      parseDatabaseCommand([
        "migrate:dev",
        "--target=development",
        "--name",
        "next_note",
      ]),
    ).toMatchObject({
      arguments: ["migrate", "dev", "--create-only", "--name", "next_note"],
    });
    expect(parseDatabaseCommand(["migrate:deploy", "--target=test"]).kind).toBe(
      "test",
    );
    expect(parseDatabaseCommand(["seed", "--target=development"]).kind).toBe(
      "development",
    );
  });

  it.each([
    ["migrate:deploy"],
    ["migrate:deploy", "--target=production"],
    ["migrate:deploy", "--target=test", "--config", "elsewhere.ts"],
    ["migrate:dev", "--target=test", "--name", "name"],
    ["migrate:dev", "--target=development", "--name", "--force"],
    ["migrate:dev", "--target=development", "--name", "name\n"],
    ["migrate:dev", "--target=development", "--name", "name", "--force"],
    ["migrate:reset", "--target=test"],
    ["seed", "--target=test", "--", "value"],
  ])("rejects unsafe arguments %j", (...args) => {
    expect(() => parseDatabaseCommand(args)).toThrow("Use migrate:dev");
  });
});

describe("guarded database targets", () => {
  it("requires explicit loopback server, database and role matches", () => {
    expect(selectDatabaseTarget("test", source)).toMatchObject({
      kind: "test",
      port: 5432,
      database: "blueprint_test",
      role: "test_actor",
    });
    expect(selectDatabaseTarget("development", source).database).toBe(
      "blueprint_dev",
    );
    expect(
      selectDatabaseTarget("shadow", {
        ...source,
        DB_SHADOW_TARGET: "127.0.0.1:5432/blueprint_shadow/shadow_actor",
        SHADOW_DATABASE_URL:
          "postgresql://shadow_actor:safe%40password@127.0.0.1:5432/blueprint_shadow",
      }).role,
    ).toBe("shadow_actor");
  });

  it.each([
    { DB_DEVELOPMENT_TARGET: undefined },
    { DB_TEST_TARGET: undefined },
    { TEST_DATABASE_URL: undefined },
    { DB_TEST_TARGET: "localhost:5432/blueprint_test/test_actor" },
    { DB_TEST_TARGET: "192.0.2.10:5432/blueprint_test/test_actor" },
    { DB_TEST_TARGET: "127.0.0.1:65536/blueprint_test/test_actor" },
    { DB_TEST_TARGET: "127.0.0.1:5432/postgres/test_actor" },
    { DB_TEST_TARGET: "127.0.0.1:5432/blueprint_test/postgres" },
    { DB_TEST_TARGET: `${source.DB_TEST_TARGET}\n` },
    { TEST_DATABASE_URL: `${source.TEST_DATABASE_URL}\n` },
    { TEST_DATABASE_URL: `${source.TEST_DATABASE_URL}?host=other.example` },
    { TEST_DATABASE_URL: source.TEST_DATABASE_URL.replace(":5432", "") },
    {
      TEST_DATABASE_URL: source.TEST_DATABASE_URL.replace(
        "/blueprint_test",
        "/%62lueprint_test",
      ),
    },
    {
      TEST_DATABASE_URL: source.TEST_DATABASE_URL.replace(
        "test_actor:dummy",
        "dev_actor:dummy",
      ),
    },
    { TEST_DATABASE_URL: source.TEST_DATABASE_URL.replace("dummy", "%00") },
    { DATABASE_URL: source.TEST_DATABASE_URL },
    {
      DB_DEVELOPMENT_TARGET: "127.0.0.1:5432/blueprint_test/another_role",
      DATABASE_URL: undefined,
    },
    {
      DB_DEVELOPMENT_TARGET: "127.0.0.1:5432/other_database/test_actor",
      DATABASE_URL: undefined,
    },
    { DB_SHADOW_TARGET: "127.0.0.1:5432/blueprint_test/shadow_actor" },
  ])("rejects ambiguous or overlapping identities case %#", (change) => {
    expect(() =>
      selectDatabaseTarget("test", { ...source, ...change }),
    ).toThrow();
  });

  it("keeps credentials out of diagnostics", () => {
    function reject() {
      selectDatabaseTarget("test", {
        ...source,
        TEST_DATABASE_URL:
          "postgresql://test_actor:synthetic-secret@127.0.0.1:5432/wrong_database",
      });
    }
    expect(reject).toThrow("Set TEST_DATABASE_URL");
    expect(reject).not.toThrow("synthetic-secret");
  });

  it("also rejects development when a configured test identity overlaps", () => {
    expect(() =>
      selectDatabaseTarget("development", {
        ...source,
        DB_TEST_TARGET: source.DB_DEVELOPMENT_TARGET,
      }),
    ).toThrow("Use a separate database and role");
  });
});
