import { spawnSync } from "node:child_process";
import { devNull } from "node:os";
import { fileURLToPath } from "node:url";
import { config as loadEnvironment } from "dotenv";
import {
  DatabaseTargetError,
  selectDatabaseTarget,
  withVerifiedDatabaseTarget,
} from "../app/lib/db-target.server";

import {
  inspectMigrationState,
  verifyTestMigrationHistory,
} from "./db-migration-state";

const root = new URL("../", import.meta.url);
export function parseDatabaseCommand(args: string[]) {
  const [command, target, nameFlag, name] = args;
  if (
    command === "migrate:dev" &&
    args.length === 4 &&
    target === "--target=development" &&
    nameFlag === "--name" &&
    /^[a-z][a-z0-9_]{0,48}$/.exec(name)?.[0] === name
  ) {
    return {
      kind: "development",
      arguments: ["migrate", "dev", "--create-only", "--name", name],
      command,
    } as const;
  }
  if (
    (command === "migrate:deploy" || command === "seed") &&
    args.length === 2 &&
    (target === "--target=development" || target === "--target=test")
  ) {
    return {
      kind: target === "--target=test" ? "test" : "development",
      arguments: command === "seed" ? ["db", "seed"] : ["migrate", "deploy"],
      command,
    } as const;
  }

  throw new DatabaseTargetError(
    "Use migrate:dev --target=development --name <name>, or migrate:deploy/seed --target=development or --target=test.",
  );
}

async function main() {
  const selected = parseDatabaseCommand(process.argv.slice(2));
  loadEnvironment({ path: fileURLToPath(new URL(".env", root)), quiet: true });
  const target = selectDatabaseTarget(selected.kind, process.env);
  const shadow =
    selected.command === "migrate:dev"
      ? selectDatabaseTarget("shadow", process.env)
      : undefined;
  if (shadow) {
    await withVerifiedDatabaseTarget(shadow, async (client) => {
      if ((await inspectMigrationState(client)).has_objects) {
        throw new DatabaseTargetError(
          "Use a fresh disposable shadow database without existing objects.",
        );
      }
    });
  }
  await withVerifiedDatabaseTarget(target, async (client) => {
    if (target.kind === "test") {
      await verifyTestMigrationHistory(client);
    }
  });

  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^PG|^PRISMA_|^DOTENV_CONFIG_/.test(key),
    ),
  );
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(import.meta.resolve("prisma/build/index.js")),
      ...selected.arguments,
      "--config",
      "prisma.config.ts",
    ],
    {
      cwd: fileURLToPath(root),
      env: {
        ...env,
        DATABASE_URL: target.url,
        SHADOW_DATABASE_URL: shadow?.url ?? "",
        BLUEPRINT_SEED_TARGET: selected.kind,
        DOTENV_CONFIG_PATH: devNull,
        DOTENV_CONFIG_QUIET: "true",
      },
      stdio: "ignore",
      timeout: target.kind === "test" ? 10_000 : undefined,
      killSignal: "SIGKILL",
    },
  );
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    process.stderr.write(
      `Could not complete ${selected.command}. Check the selected target, privileges and migration history.\n`,
    );
    return;
  }
  process.stdout.write(
    `Completed ${selected.command} for the ${selected.kind} target.\n`,
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    const message =
      error instanceof DatabaseTargetError
        ? error.message
        : "Could not verify or prepare the database operation.";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
