import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import type pg from "pg";
import type { Database } from "../../app/lib/db.server";
import type { DatabaseTarget } from "../../app/lib/db-target.server";

export async function publicRelations(client: pg.Client) {
  const { rows } = await client.query<{ relname: string }>(`
    SELECT relname FROM pg_catalog.pg_class
    WHERE relnamespace = 'public'::regnamespace ORDER BY relname
  `);
  return rows.map(({ relname }) => relname);
}

export async function migrationHistory(client: pg.Client) {
  const { rows } = await client.query(`
    SELECT id, migration_name, checksum, finished_at, rolled_back_at, applied_steps_count
    FROM public._prisma_migrations ORDER BY started_at, id
  `);
  return rows;
}

export function runDatabaseCommand(command: "migrate:deploy" | "seed") {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/db.ts", command, "--target=test"],
    { cwd: process.cwd(), encoding: "utf8", timeout: 15_000 },
  );
  if (result.error !== undefined) throw result.error;
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

export async function withFixtureNotes<Result>(
  database: Database,
  run: (own: (id: string) => void) => Promise<Result>,
): Promise<Result> {
  const owned = new Set<string>();
  try {
    return await run((id) => owned.add(id));
  } finally {
    if (owned.size > 0) {
      await database.exampleNote.deleteMany({
        where: { id: { in: [...owned] } },
      });
    }
  }
}

async function availableLoopbackPort(host: string) {
  const server = createServer().listen(0, host);
  await once(server, "listening");
  const address = server.address();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  if (address === null || typeof address === "string") {
    throw new Error("Could not select an isolated HTTP port.");
  }
  return address.port;
}

export async function withBuiltShell<Result>(
  target: DatabaseTarget,
  host: "127.0.0.1" | "::1",
  inspect: (origin: string) => Promise<Result>,
) {
  const port = await availableLoopbackPort(host);
  const origin = `http://${host === "::1" ? "[::1]" : host}:${port}`;
  const child = spawn(process.execPath, ["build/bootstrap/index.js"], {
    env: {
      NODE_ENV: "production",
      HOST: host,
      PORT: String(port),
      APP_ORIGIN: origin,
      DATABASE_URL: target.url,
      EXAMPLE_NOTES_ENABLED: "true",
    },
    stdio: ["ignore", "pipe", "ignore"],
  });
  const exited = once(child, "exit");

  try {
    let output = "";
    const listening = (async () => {
      for await (const chunk of child.stdout.iterator({
        destroyOnReturn: false,
      })) {
        output += String(chunk);
        if (output.includes('"event":"server.listening"')) return;
      }
      throw new Error("The built shell exited before listening.");
    })();
    await Promise.race([
      listening,
      once(AbortSignal.timeout(5_000), "abort").then(() => {
        throw new Error("The built shell did not start within its deadline.");
      }),
      exited.then(() => {
        throw new Error("The built shell exited before listening.");
      }),
    ]);
    child.stdout.resume();
    const result = await inspect(origin);
    child.kill("SIGTERM");
    const [code, signal] = await Promise.race([
      exited,
      once(AbortSignal.timeout(12_000), "abort").then(() => {
        throw new Error("The built shell did not stop within its deadline.");
      }),
    ]);
    if (code !== 0 || signal !== null)
      throw new Error("The built shell did not shut down cleanly.");
    return result;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await exited;
    }
  }
}

// The client intentionally does not send a terminator. A bounded server replies
// after crossing the limit (or seeing the declared size) while upload is open.
export function postWithoutFinishingUpload(
  url: string,
  headers: Record<string, string>,
  chunks: string[],
) {
  return new Promise<{ status?: number; connection?: string }>(
    (resolve, reject) => {
      const request = httpRequest(url, {
        method: "POST",
        headers: { Connection: "keep-alive", ...headers },
        agent: false,
        signal: AbortSignal.timeout(5_000),
      });
      request.on("error", reject);
      request.once("response", (response) => {
        response.on("error", reject);
        response.resume();
        response.once("end", () => {
          resolve({
            status: response.statusCode,
            connection: response.headers.connection,
          });
          request.destroy();
        });
      });
      request.flushHeaders();
      for (const chunk of chunks) request.write(chunk);
    },
  );
}
