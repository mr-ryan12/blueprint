import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";

export type Database = PrismaClient;

export function createDatabase(databaseUrl: string, onPoolError: () => void) {
  const url = new URL(databaseUrl);
  // node-postgres applies URL query parameters after the supplied client options.
  for (const key of [
    "connectionTimeoutMillis",
    "statement_timeout",
    "query_timeout",
    "options",
  ]) {
    url.searchParams.delete(key);
  }
  const adapter = new PrismaPg(
    {
      connectionString: url.href,
      connectionTimeoutMillis: 1_000,
      statement_timeout: 2_000,
      query_timeout: 2_500,
      options: "-c statement_timeout=2000",
      idleTimeoutMillis: 10_000,
      max: 5,
    },
    { onPoolError },
  );

  return new PrismaClient({ adapter });
}
