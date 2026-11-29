import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequestHandler } from "@react-router/express";
import express, {
  type ErrorRequestHandler,
  type RequestHandler,
  type Response,
} from "express";
import type { Logger } from "pino";
import type { ServerBuild } from "react-router";
import type { ViteDevServer } from "vite";
import { createDatabaseRuntime } from "../app/lib/db.server";
import { EnvironmentError, parseEnvironment } from "../app/lib/env.server";
import { createLogger } from "../app/lib/logger.server";
import {
  createRequestContext,
  requestIdHeader,
  type RequestContext,
} from "../app/lib/request-context.server";

function serveStatic(
  root: string,
  options: Parameters<typeof express.static>[1],
): RequestHandler {
  const serve = express.static(root, options);
  return (req, res, next) =>
    serve(req, res, (error: unknown) => {
      if (
        !(error instanceof Error) ||
        !("statusCode" in error) ||
        (error.statusCode !== 412 && error.statusCode !== 416) ||
        res.headersSent
      ) {
        next(error);
        return;
      }

      // send sets the representation length on the response before reporting 416.
      const contentRange = res.getHeader("Content-Range");
      if (
        error.statusCode === 416 &&
        (typeof contentRange !== "string" ||
          !/^bytes \*\/\d+$/.test(contentRange))
      ) {
        next(error);
        return;
      }
      for (const header of res.getHeaderNames()) {
        const keepRange =
          error.statusCode === 416 && header === "content-range";
        if (header !== requestIdHeader && !keepRange) res.removeHeader(header);
      }
      res.status(error.statusCode).set("Cache-Control", "no-store").end();
    });
}

async function startServer() {
  const { mode, databaseUrl, host, port, logLevel, settings } =
    parseEnvironment(process.env);
  const logger = createLogger(logLevel, mode === "development");
  const app = express();
  const server = createServer(app);
  const contexts = new WeakMap<Response, RequestContext>();
  let vite: ViteDevServer | undefined;
  const databaseRuntime = createDatabaseRuntime(databaseUrl, () =>
    logger.error({ event: "database.pool_error" }, "Database pool error"),
  );

  app.disable("x-powered-by");
  app.disable("trust proxy");
  app.use((req, res, next) => {
    const context = createRequestContext(
      req.headers[requestIdHeader],
      logger,
      settings,
    );
    contexts.set(res, context);
    res.setHeader(requestIdHeader, context.requestId);
    res.once("finish", () => {
      context.logger.info({
        event: "request.complete",
        method: req.method,
        statusCode: res.statusCode,
      });
    });
    next();
  });

  try {
    let build: ServerBuild | (() => Promise<ServerBuild>);
    if (mode === "development") {
      const { createServer: createViteServer } = await import("vite");
      const devServer = await createViteServer({
        appType: "custom",
        server: { middlewareMode: true, ws: { server } },
      });
      vite = devServer;
      app.use(devServer.middlewares);
      build = async () =>
        (await devServer.ssrLoadModule(
          "virtual:react-router/server-build",
        )) as typeof import("virtual:react-router/server-build");
    } else {
      // Resolve at runtime so the bootstrap bundle leaves the separate Router build intact.
      const buildUrl = pathToFileURL(resolve("build/server/index.js"));
      build = (await import(buildUrl.href)) as ServerBuild;

      app.use(
        "/assets",
        serveStatic("build/client/assets", {
          immutable: true,
          maxAge: "1y",
          index: false,
          redirect: false,
        }),
      );
      app.use(
        serveStatic("build/client", {
          maxAge: 0,
          index: false,
          redirect: false,
        }),
      );
    }

    app.use(
      createRequestHandler({
        build,
        mode,
        getLoadContext(_req, res) {
          const requestContext = contexts.get(res);
          if (requestContext === undefined) {
            throw new Error("Missing request context.");
          }
          const { database, checkDatabaseReady } = databaseRuntime;
          return { requestContext, database, checkDatabaseReady };
        },
      }),
    );

    const handleAdapterError: ErrorRequestHandler = (
      error: unknown,
      _req,
      res,
      _next,
    ) => {
      // Express identifies terminal error middleware by its four arguments.
      void _next;
      const context = contexts.get(res);
      if (context === undefined) {
        logger.error(
          { event: "request.error", phase: "adapter" },
          "Unexpected request error",
        );
      } else {
        context.reportUnexpectedError(error, "adapter");
      }
      if (res.headersSent) {
        res.destroy();
        return;
      }
      // The adapter can fail after copying some of the upstream response headers.
      for (const header of res.getHeaderNames()) {
        res.removeHeader(header);
      }
      if (context !== undefined) {
        res.setHeader(requestIdHeader, context.requestId);
      }
      res.statusMessage = "Internal Server Error";
      res
        .status(500)
        .set("Cache-Control", "no-store")
        .type("text/plain")
        .send("Unexpected Server Error");
    };
    app.use(handleAdapterError);
    server.listen(port, host);
    await once(server, "listening");
  } catch (error) {
    await closeResources(server, vite, databaseRuntime, logger);
    throw error;
  }

  registerShutdown(server, vite, databaseRuntime, logger);
  logger.info(
    { event: "server.listening", mode, host, port },
    "Blueprint listening",
  );
}

async function closeResources(
  server: Server,
  vite: ViteDevServer | undefined,
  databaseRuntime: ReturnType<typeof createDatabaseRuntime>,
  logger: Logger,
) {
  const deadline = setTimeout(() => {
    logger.error(
      { event: "server.shutdown_timeout" },
      "Server shutdown exceeded its deadline.",
    );
    process.exit(1);
  }, 10_000);
  deadline.unref();

  try {
    const drain = server.listening
      ? new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        })
      : undefined;
    // Vite closes its upgraded WebSocket connections while HTTP drains.
    const closeVite = Promise.resolve().then(() => vite?.close());
    const closed = await Promise.allSettled([drain, closeVite]);
    await databaseRuntime.close();
    if (closed.some(({ status }) => status === "rejected")) {
      throw new Error("Could not close the HTTP or Vite server.");
    }
    clearTimeout(deadline);
  } catch {
    logger.error({ event: "server.shutdown_error" }, "Server shutdown failed.");
    process.exitCode = 1;
  }
}

function registerShutdown(
  server: Server,
  vite: ViteDevServer | undefined,
  databaseRuntime: ReturnType<typeof createDatabaseRuntime>,
  logger: Logger,
) {
  let shuttingDown = false;

  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    void closeResources(server, vite, databaseRuntime, logger);
  }

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

if (import.meta.main) {
  try {
    await startServer();
  } catch (error) {
    const message =
      error instanceof EnvironmentError
        ? error.message
        : "Could not start Blueprint. Check the build output and listener availability.";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
