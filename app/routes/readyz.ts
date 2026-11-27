import type { Route } from "./+types/readyz";

export async function loader({ context }: Route.LoaderArgs) {
  const ready = await context.checkDatabaseReady();
  return new Response(ready ? "OK\n" : "Service Unavailable\n", {
    status: ready ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
