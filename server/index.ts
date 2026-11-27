import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequestHandler } from "@react-router/express";
import express from "express";
import type { ServerBuild } from "react-router";
import type { ViteDevServer } from "vite";

export function resolvePort(value: string | undefined): number {
  if (value === undefined) {
    return 3000;
  }

  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }

  return port;
}

async function startServer() {
  const mode =
    process.env.NODE_ENV === "development" ? "development" : "production";
  const host =
    process.env.HOST ?? (mode === "development" ? "127.0.0.1" : "0.0.0.0");
  const port = resolvePort(process.env.PORT);
  const app = express();
  const server = createServer(app);
  let vite: ViteDevServer | undefined;

  app.disable("x-powered-by");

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
        express.static("build/client/assets", {
          immutable: true,
          maxAge: "1y",
          index: false,
          redirect: false,
        }),
      );
      app.use(
        express.static("build/client", {
          maxAge: 0,
          index: false,
          redirect: false,
        }),
      );
    }

    app.use(createRequestHandler({ build, mode }));
    server.listen(port, host);
    await once(server, "listening");
  } catch (error) {
    await vite?.close();
    throw error;
  }

  registerShutdown(server, vite);
  console.log(`Blueprint listening on ${host}:${port}`);
}

function registerShutdown(server: Server, vite: ViteDevServer | undefined) {
  let shuttingDown = false;

  async function shutdown() {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    const deadline = setTimeout(() => {
      console.error("Server shutdown exceeded its deadline.");
      process.exit(1);
    }, 10_000);
    deadline.unref();

    try {
      const drain = new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      // In development, Vite closes its upgraded WebSocket connections while HTTP drains.
      await Promise.all([drain, vite?.close()]);
      clearTimeout(deadline);
    } catch {
      console.error("Server shutdown failed.");
      process.exitCode = 1;
    }
  }

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

if (import.meta.main) {
  await startServer();
}
