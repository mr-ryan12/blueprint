import { describe, expect, it } from "vitest";
import {
  readPassword,
  readTargetConfig,
  rejectAmbientOverrides,
  validateDispatch,
  validateHistory,
} from "../../scripts/migrate-workflow";

const revision = "a".repeat(40);
const configDigest = "b".repeat(64);
const dispatchEnv = {
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_ACTOR: "reviewed-operator",
  GITHUB_RUN_ID: "1234",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_SHA: revision,
  MIGRATION_CHECKOUT_SHA: revision,
  MIGRATION_TRIGGERING_ACTOR: "reviewed-operator",
  MIGRATION_OPERATORS: "reviewed-operator, another-operator",
  MIGRATION_TARGET_SHA256: configDigest,
};
const inputs = {
  target: "production",
  confirmation: "migrate production",
  reviewed_sha: revision,
};

describe("production workflow dispatch", () => {
  it("binds successful validation to the initial run, exact SHA and configured production target", () => {
    expect(validateDispatch(dispatchEnv, { inputs }).evidence).toBe(
      `1234:1:${revision}:production:${configDigest}`,
    );
  });

  it.each([
    ["GITHUB_EVENT_NAME", "push"],
    ["GITHUB_REF", "refs/heads/feature"],
    ["GITHUB_REF", "refs/tags/main"],
    ["GITHUB_RUN_ATTEMPT", "2"],
    ["GITHUB_RUN_ATTEMPT", undefined],
    ["GITHUB_RUN_ID", "1\nevidence=forged"],
    ["GITHUB_SHA", "b".repeat(40)],
    ["MIGRATION_CHECKOUT_SHA", "b".repeat(40)],
    ["GITHUB_ACTOR", "unlisted-operator"],
    ["MIGRATION_TRIGGERING_ACTOR", "another-operator"],
    ["MIGRATION_OPERATORS", undefined],
    ["MIGRATION_OPERATORS", "reviewed-operator,"],
    ["MIGRATION_TARGET_SHA256", undefined],
    ["MIGRATION_TARGET_SHA256", "unconfigured"],
  ])("rejects %s=%s", (key, value) => {
    expect(() =>
      validateDispatch({ ...dispatchEnv, [key]: value }, { inputs }),
    ).toThrow();
  });

  it.each([
    { target: "staging" },
    { target: "Production" },
    { confirmation: "MIGRATE PRODUCTION" },
    { confirmation: undefined },
    { reviewed_sha: "b".repeat(40) },
    { reviewed_sha: revision.slice(0, 8) },
    { reviewed_sha: undefined },
  ])("rejects invalid dispatch inputs %j", (invalid) => {
    expect(() =>
      validateDispatch(dispatchEnv, { inputs: { ...inputs, ...invalid } }),
    ).toThrow();
  });
});

describe("production connection settings", () => {
  const expected = {
    host: "db.example.test",
    port: 5432,
    database: "service",
    role: "migrate",
  };
  const url =
    "postgresql://migrate:example%40password@db.example.test:5432/service";

  it("reads an encoded password with a schema-less credential or the approved options", () => {
    expect(readPassword(url, expected)).toBe("example@password");
    expect(
      readPassword(`${url}?%73chema=public&sslmode=require`, expected),
    ).toBe("example@password");
  });

  it("requires exact target configuration bound to the validation digest", () => {
    expect(() => readTargetConfig(undefined, configDigest)).toThrow(
      "Target configuration rejected.",
    );
    expect(() =>
      readTargetConfig(JSON.stringify(expected), configDigest),
    ).toThrow("Target configuration rejected.");
  });

  it.each([
    "schema=second",
    "schema=public&%73chema=public",
    "sslmode=require&sslmode=require",
    "sslmode=disable",
    "sslaccept=accept_invalid_certs",
    "sslcert=/tmp/untrusted.pem",
    "host=localhost",
    "options=-c%20search_path%3Dsecond",
    "search_path=second",
    "pgbouncer=true",
    "schema",
    "schema=public&",
    "schema=%FF",
    "%zz=public",
    "schema=public=extra",
  ])("rejects credential query %s", (query) => {
    expect(() => readPassword(`${url}?${query}`, expected)).toThrow();
  });

  it.each([
    undefined,
    url.replace(":5432", ""),
    url.replace(":5432", ":15432"),
    url.replace("db.example.test", "another.example.test"),
    url.replace("/service", "/wrong/service"),
    url.replace("migrate:", "app:"),
    url.replace("example%40password", "%00"),
    `${url}#fragment`,
  ])("rejects an ambiguous or mismatched credential", (invalid) => {
    expect(() => readPassword(invalid, expected)).toThrow();
  });

  it.each([
    "PGOPTIONS",
    "PGHOST",
    "SHADOW_DATABASE_URL",
    "DOTENV_CONFIG_PATH",
    "NODE_TLS_REJECT_UNAUTHORIZED",
    "PRISMA_SCHEMA_ENGINE_BINARY",
    "PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK",
    "SSL_CERT_FILE",
  ])("rejects %s", (variable) => {
    expect(() => rejectAmbientOverrides({ [variable]: "" })).toThrow();
  });
});

describe("reviewed Prisma migration history", () => {
  const first = { name: "20261127000000_initial", checksum: "c".repeat(64) };
  const next = { name: "20261128000000_next", checksum: "d".repeat(64) };
  const successful = {
    ...first,
    id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    steps: 1,
    valid_times: true,
    finished: true,
    rolled_back: false,
  };
  const rolledBack = {
    ...successful,
    id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    steps: 0,
    finished: false,
    rolled_back: true,
  };

  it("accepts an ordered prefix and preserves rollback attempts outside the applied prefix", () => {
    expect(validateHistory([rolledBack], [first, next])).toBe(0);
    expect(validateHistory([rolledBack, successful], [first, next])).toBe(1);
  });

  it("rejects a finished zero-step row recorded by resolve --applied", () => {
    expect(() =>
      validateHistory([rolledBack, { ...successful, steps: 0 }], [first, next]),
    ).toThrow("Migration history rejected.");
  });

  it.each(
    [
      [],
      [{ ...successful, checksum: next.checksum }],
      [{ ...successful, finished: false, steps: 0 }],
      [{ ...successful, rolled_back: true }],
      [{ ...successful, valid_times: false }],
      [{ ...successful, name: next.name, checksum: next.checksum }],
      [{ ...rolledBack, name: next.name, checksum: next.checksum }, successful],
      [successful, rolledBack],
      [rolledBack, { ...successful, id: rolledBack.id }],
    ].map((rows) => ({ rows })),
  )("rejects invalid history %#", ({ rows }) => {
    expect(() => validateHistory(rows, [first, next])).toThrow(
      "Migration history rejected.",
    );
  });
});
