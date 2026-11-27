import { PrismaPg } from "@prisma/adapter-pg";
import { Pool, type PoolConfig } from "pg";
import { PrismaClient } from "../generated/prisma/client";
import { createReadinessCheck } from "./readiness.server";

export type Database = PrismaClient;

function poolConfig(databaseUrl: string): PoolConfig {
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
  return {
    connectionString: url.href,
    connectionTimeoutMillis: 1_000,
    statement_timeout: 2_000,
    query_timeout: 2_500,
    options: "-c statement_timeout=2000",
    idleTimeoutMillis: 10_000,
    max: 5,
  };
}

export function createDatabase(databaseUrl: string, onPoolError: () => void) {
  return new PrismaClient({
    adapter: new PrismaPg(poolConfig(databaseUrl), { onPoolError }),
  });
}

export function createDatabaseRuntime(
  databaseUrl: string,
  onPoolError: () => void,
) {
  const pool = new Pool(poolConfig(databaseUrl));
  pool.on("error", onPoolError);
  const database = new PrismaClient({ adapter: new PrismaPg(pool) });

  return {
    database,
    checkDatabaseReady: createReadinessCheck(pool),
    async close() {
      try {
        await database.$disconnect();
      } finally {
        // Readiness can open connections even if Prisma never connects.
        await pool.end();
      }
    },
  };
}
