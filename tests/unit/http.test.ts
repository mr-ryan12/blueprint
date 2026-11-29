import { once } from "node:events";
import {
  createServer,
  type RequestListener,
  type ServerResponse,
} from "node:http";
import pino from "pino";
import { describe, expect, it, onTestFinished } from "vitest";
import { createHttpClient, HttpRequestError } from "../../app/lib/http.server";

const origin = "https://upstream.example";
const context = { logger: pino({ level: "silent" }), requestId: "fixture-id" };

describe("outbound destination configuration", () => {
  it.each([
    "https://outside.example/path",
    "//outside.example/path",
    "/\\outside.example/path",
    "/allowed#fragment",
  ])(
    "rejects a configured endpoint outside the allowed path contract",
    (path) => {
      expect(() =>
        createHttpClient({ origin, endpoints: { example: path } }),
      ).toThrow(
        "Outbound HTTP endpoints must be paths on their configured origin.",
      );
    },
  );

  it.each([
    "https://user:secret@upstream.example",
    "https://upstream.example/path",
    "file:///tmp",
  ])("rejects an invalid configured origin", (invalidOrigin) => {
    expect(() =>
      createHttpClient({ origin: invalidOrigin, endpoints: {} }),
    ).toThrow("Outbound HTTP requires a configured HTTP(S) origin.");
  });

  it.each([0, 1.25, Infinity, 60_001])(
    "rejects an invalid timeout %j",
    (timeoutMs) => {
      expect(() =>
        createHttpClient({ origin, endpoints: {}, timeoutMs }),
      ).toThrow("Outbound HTTP timeout must be between 1 and 60000 ms.");
    },
  );

  it.each([
    "https://outside.example/private",
    "//outside.example/private",
    "constructor",
  ])(
    "rejects a caller-supplied destination before sending credentials",
    async (endpoint) => {
      const client = createHttpClient({
        origin,
        endpoints: { allowed: "/known" },
      });
      const request = client.get(endpoint, context, {
        authorization: "Bearer fixture",
      });
      await expect(request).rejects.toBeInstanceOf(HttpRequestError);
      await expect(request).rejects.toMatchObject({
        kind: "destination",
        status: undefined,
      });
    },
  );
});

async function listenOnLoopback(handler: RequestListener) {
  const server = createServer(handler);
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  onTestFinished(async () => {
    const closed = new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    server.closeAllConnections();
    await closed;
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected a TCP test listener.");
  }
  return `http://127.0.0.1:${address.port}`;
}

function captureOutboundLogs() {
  const lines: string[] = [];
  const logger = pino(
    { base: undefined, level: "debug" },
    {
      write: (line) => lines.push(line),
    },
  );
  return {
    context: (requestId: string) => ({
      requestId,
      logger: logger.child({ requestId }),
    }),
    records: (): unknown[] => lines.map((line) => JSON.parse(line)),
    output: () => lines.join(""),
  };
}

describe("outbound HTTP over loopback", () => {
  it("isolates overlapping credentials and includes only safe correlation metadata", async () => {
    const pending: ServerResponse[] = [];
    const delivered: {
      id: string | string[] | undefined;
      authorization?: string;
    }[] = [];
    const upstream = await listenOnLoopback((request, response) => {
      delivered.push({
        id: request.headers["x-request-id"],
        authorization: request.headers.authorization,
      });
      if (request.url === "/overlap?private=fixture-private-query") {
        pending.push(response);
        // Releasing either response requires both requests to arrive.
        if (pending.length === 2) {
          for (const waiting of pending)
            waiting.end("fixture-private-response");
        }
      } else {
        response.end("anonymous");
      }
    });
    const logs = captureOutboundLogs();
    const client = createHttpClient({
      origin: upstream,
      endpoints: {
        overlap: "/overlap?private=fixture-private-query",
        anonymous: "/anonymous",
      },
      timeoutMs: 1_500,
    });

    await expect(
      Promise.all([
        client.get("overlap", logs.context("outbound-one"), {
          authorization: "Bearer fixture-private-one",
        }),
        client.get("overlap", logs.context("outbound-two"), {
          authorization: "Bearer fixture-private-two",
        }),
      ]),
    ).resolves.toEqual([
      "fixture-private-response",
      "fixture-private-response",
    ]);
    await expect(
      client.get("anonymous", logs.context("outbound-anonymous")),
    ).resolves.toBe("anonymous");

    expect(delivered).toHaveLength(3);
    expect(delivered.slice(0, 2)).toEqual(
      expect.arrayContaining([
        { id: "outbound-one", authorization: "Bearer fixture-private-one" },
        { id: "outbound-two", authorization: "Bearer fixture-private-two" },
      ]),
    );
    expect(delivered[2]).toEqual({
      id: "outbound-anonymous",
      authorization: undefined,
    });
    expect(logs.records()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestId: "outbound-one",
          event: "outbound.request",
          endpoint: "overlap",
          method: "GET",
        }),
        expect.objectContaining({
          requestId: "outbound-two",
          event: "outbound.response",
          statusCode: 200,
        }),
      ]),
    );
    expect(logs.output()).not.toMatch(
      /fixture-private-|authorization|127\.0\.0\.1/i,
    );
  });

  it("refuses to follow a redirect and normalizes HTTP and network failures", async () => {
    let redirectHits = 0;
    const otherOrigin = await listenOnLoopback((_request, response) => {
      redirectHits++;
      response.end("fixture-private-redirect");
    });
    const upstream = await listenOnLoopback((request, response) => {
      if (request.url === "/redirect") {
        response.writeHead(302, {
          Location: `${otherOrigin}/fixture-private-redirect`,
        });
        response.end();
      } else if (request.url === "/unavailable") {
        response.writeHead(503);
        response.end("fixture-private-error-payload");
      } else {
        request.socket.destroy();
      }
    });
    const logs = captureOutboundLogs();
    const client = createHttpClient({
      origin: upstream,
      endpoints: {
        redirect: "/redirect",
        unavailable: "/unavailable",
        disconnect: "/disconnect",
      },
      timeoutMs: 1_500,
    });
    const outboundContext = logs.context("outbound-failure");
    await expect(
      client.get("redirect", outboundContext, {
        authorization: "Bearer fixture-private-redirect-credential",
      }),
    ).rejects.toMatchObject({ kind: "http", status: 302 });
    await expect(
      client.get("unavailable", outboundContext),
    ).rejects.toMatchObject({
      kind: "http",
      status: 503,
    });
    await expect(
      client.get("disconnect", outboundContext),
    ).rejects.toMatchObject({
      kind: "network",
      status: undefined,
    });
    expect(redirectHits).toBe(0);
    expect(logs.records()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestId: "outbound-failure",
          event: "outbound.failure",
          kind: "http",
          statusCode: 503,
        }),
        expect.objectContaining({
          requestId: "outbound-failure",
          event: "outbound.failure",
          kind: "network",
        }),
      ]),
    );
    expect(logs.output()).not.toMatch(
      /fixture-private-|authorization|127\.0\.0\.1/i,
    );
  });

  it("enforces the elapsed deadline while a response continues to send data", async () => {
    let chunksSent = 0;
    let upstreamFinished = false;
    const upstream = await listenOnLoopback((_request, response) => {
      response.write("fixture-private-stream");
      const drip = setInterval(() => {
        chunksSent++;
        response.write(".");
      }, 25);
      const finish = setTimeout(() => {
        upstreamFinished = true;
        response.end();
      }, 1_500);
      response.once("close", () => {
        clearInterval(drip);
        clearTimeout(finish);
      });
    });
    const logs = captureOutboundLogs();
    const client = createHttpClient({
      origin: upstream,
      endpoints: { slow: "/slow" },
      timeoutMs: 500,
    });
    await expect(
      client.get("slow", logs.context("outbound-slow")),
    ).rejects.toMatchObject({
      kind: "timeout",
      status: undefined,
    });
    expect(chunksSent).toBeGreaterThan(1);
    expect(upstreamFinished).toBe(false);
    expect(logs.records()).toContainEqual(
      expect.objectContaining({
        requestId: "outbound-slow",
        event: "outbound.failure",
        kind: "timeout",
      }),
    );
    expect(logs.output()).not.toMatch(/fixture-private-|127\.0\.0\.1/);
  });
});
