import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import {
  DatabaseTargetError,
  selectDatabaseTarget,
  withVerifiedDatabaseTarget,
  type DatabaseTarget,
} from "../app/lib/db-target.server";

export const notesBrowserOrigin = "http://127.0.0.1:4174";
const listener = new URL(notesBrowserOrigin);
const root = fileURLToPath(new URL("../", import.meta.url));

export function selectBrowserDatabase(source: NodeJS.ProcessEnv) {
  if (!source.DB_BROWSER_TARGET || !source.BROWSER_DATABASE_URL) {
    throw new DatabaseTargetError(
      "Set DB_BROWSER_TARGET and BROWSER_DATABASE_URL for the dedicated Chromium test database.",
    );
  }
  // The same target validator owns connection syntax, comparison and privileges.
  const settings = {
    DB_DEVELOPMENT_TARGET: source.DB_DEVELOPMENT_TARGET,
    DATABASE_URL: source.DATABASE_URL,
    DB_TEST_TARGET: source.DB_BROWSER_TARGET,
    TEST_DATABASE_URL: source.BROWSER_DATABASE_URL,
    DB_SHADOW_TARGET: source.DB_SHADOW_TARGET,
  };
  const target = selectDatabaseTarget("test", settings);
  if (source.DB_TEST_TARGET !== undefined) {
    selectDatabaseTarget("test", {
      ...settings,
      DB_SHADOW_TARGET: source.DB_TEST_TARGET,
    });
  }
  return target;
}

export function browserServerEnvironment(target: DatabaseTarget) {
  return {
    NODE_ENV: "production",
    HOST: listener.hostname,
    PORT: listener.port,
    APP_ORIGIN: notesBrowserOrigin,
    DATABASE_URL: target.url,
    EXAMPLE_NOTES_ENABLED: "true",
  };
}

async function run() {
  const target = selectBrowserDatabase(process.env);
  const shutdown = new AbortController();
  function requestShutdown() {
    shutdown.abort();
  }
  process.on("SIGINT", requestShutdown);
  process.on("SIGTERM", requestShutdown);
  try {
    return await withVerifiedDatabaseTarget(target, async (client) => {
      // The integration suite uses the same lock key on its distinct target.
      const {
        rows: [lock],
      } = await client.query<{ acquired: boolean }>(
        "SELECT pg_try_advisory_lock(80571, 5) AS acquired",
      );
      if (!lock?.acquired) {
        throw new DatabaseTargetError(
          "Another verification run owns this database.",
        );
      }

      let empty: boolean;
      try {
        const {
          rows: [state],
        } = await client.query<{ empty: boolean }>(`
          SELECT NOT EXISTS (SELECT FROM public."ExampleNote") AS empty
        `);
        empty = state?.empty === true;
      } catch {
        throw new DatabaseTargetError(
          "Apply the reviewed migrations to the isolated Chromium database before running the suite.",
        );
      }
      if (!empty) {
        throw new DatabaseTargetError(
          "Use an empty disposable Chromium notes database.",
        );
      }
      if (shutdown.signal.aborted) return 0;

      const child = spawn(process.execPath, ["build/bootstrap/index.js"], {
        cwd: root,
        env: browserServerEnvironment(target),
        stdio: ["ignore", "inherit", "inherit"],
      });
      const exited = once(child, "exit");
      let deadline: NodeJS.Timeout | undefined;
      function stopChild() {
        child.kill("SIGTERM");
        deadline = setTimeout(() => child.kill("SIGKILL"), 11_000);
        deadline.unref();
      }
      shutdown.signal.addEventListener("abort", stopChild, { once: true });
      try {
        const [code, signal] = await exited;
        if (shutdown.signal.aborted && (code === 0 || signal === "SIGTERM"))
          return 0;
        if (signal || code === 0) return 1;
        return typeof code === "number" ? code : 1;
      } finally {
        clearTimeout(deadline);
        shutdown.signal.removeEventListener("abort", stopChild);
        if (
          child.pid !== undefined &&
          child.exitCode === null &&
          child.signalCode === null
        ) {
          child.kill("SIGKILL");
          await exited.catch(() => {});
        }
      }
    });
  } finally {
    process.off("SIGINT", requestShutdown);
    process.off("SIGTERM", requestShutdown);
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await run();
  } catch (error) {
    const message =
      error instanceof DatabaseTargetError
        ? error.message.replace(/DB_TEST_TARGET|TEST_DATABASE_URL/g, (field) =>
            field === "DB_TEST_TARGET"
              ? "DB_BROWSER_TARGET"
              : "BROWSER_DATABASE_URL",
          )
        : "Could not run the isolated Chromium server. Check the build and test database.";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
