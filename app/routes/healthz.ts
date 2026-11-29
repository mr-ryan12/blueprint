export function loader() {
  return new Response("OK\n", {
    headers: { "Cache-Control": "no-store" },
  });
}
