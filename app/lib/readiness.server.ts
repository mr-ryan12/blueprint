import type { Pool } from "pg";

export function createReadinessCheck(pool: Pick<Pool, "query">) {
  let pending: Promise<boolean> | undefined;

  async function probe() {
    try {
      // Unlike a bare client query, Pool.query evicts its connection on error,
      // including on the client-side query timeout.
      await pool.query("SELECT 1");
      return true;
    } catch {
      return false;
    }
  }

  return () => {
    pending ??= probe().finally(() => {
      pending = undefined;
    });
    return pending;
  };
}
