import { createDatabase } from "../app/lib/db.server";
import {
  DatabaseTargetError,
  selectDatabaseTarget,
  withVerifiedDatabaseTarget,
} from "../app/lib/db-target.server";

export const exampleSeedId = "054904fc-549b-40ec-987e-e4f748016220";

async function seed() {
  const kind = process.env.BLUEPRINT_SEED_TARGET;
  if (kind !== "development" && kind !== "test") {
    throw new DatabaseTargetError(
      "Run yarn db:seed with an explicit development or test target.",
    );
  }
  const source =
    kind === "test" ? { ...process.env, DATABASE_URL: undefined } : process.env;
  const target = selectDatabaseTarget(kind, source);
  if (target.url !== process.env.DATABASE_URL) {
    throw new DatabaseTargetError(
      "The seed database does not match the verified target.",
    );
  }
  await withVerifiedDatabaseTarget(target, async () => {});
  const database = createDatabase(target.url, () => {
    process.stderr.write("Seed database connection failed.\n");
  });
  try {
    await database.exampleNote.createMany({
      data: {
        id: exampleSeedId,
        content: "Welcome to Blueprint’s notes example.",
      },
      skipDuplicates: true,
    });
  } finally {
    await database.$disconnect();
  }
}

if (import.meta.main) {
  try {
    await seed();
  } catch (error) {
    const message =
      error instanceof DatabaseTargetError
        ? error.message
        : "Could not seed the selected database.";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
