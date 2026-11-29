import pino from "pino";
import { describe, expect, it } from "vitest";
import { createRequestContext } from "../../app/lib/request-context.server";

const settings = {
  trustedOrigin: "https://example.test",
  exampleNotesEnabled: false,
};
const logger = pino({ level: "silent" });

describe("request context", () => {
  it.each(["one", "caller.Id_1-2", "x".repeat(64)])(
    "preserves a valid correlation ID",
    (value) => {
      expect(createRequestContext(value, logger, settings).requestId).toBe(
        value,
      );
    },
  );

  it.each([
    undefined,
    "",
    "duplicate, joined",
    "unsafe/path",
    "x".repeat(65),
    ["one", "two"],
  ])("replaces absent or invalid ID %j", (value) => {
    expect(createRequestContext(value, logger, settings).requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("reports each failure once per request and excludes its contents", () => {
    const records: string[] = [];
    const rootLogger = pino(
      { base: undefined },
      { write: (record) => records.push(record) },
    );
    const first = createRequestContext("req-first", rootLogger, settings);
    const second = createRequestContext("req-second", rootLogger, settings);
    const error = new Error("synthetic-sensitive-content");

    first.reportUnexpectedError(error, "render");
    first.reportUnexpectedError(error, "router");
    second.reportUnexpectedError(error, "adapter");

    expect(records.map((record) => JSON.parse(record))).toMatchObject([
      {
        level: 50,
        event: "request.error",
        requestId: "req-first",
        phase: "render",
      },
      {
        level: 50,
        event: "request.error",
        requestId: "req-second",
        phase: "adapter",
      },
    ]);
    expect(records.join("")).not.toContain("synthetic-sensitive-content");
  });

  it("marks only the request with a Router error that needs a safe response", () => {
    const first = createRequestContext("req-first", logger, settings);
    const second = createRequestContext("req-second", logger, settings);
    first.reportUnexpectedError(new Error("ordinary error"), "router");
    expect(first.requiresSafeErrorResponse).toBe(false);

    first.reportUnexpectedError("unexpected thrown value", "router");
    expect(first.requiresSafeErrorResponse).toBe(true);
    expect(second.requiresSafeErrorResponse).toBe(false);
  });
});
