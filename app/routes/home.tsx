// Packages
import { Link } from "react-router";

// Types
import type { Route } from "./+types/home";

export const meta: Route.MetaFunction = () => [{ title: "Blueprint" }];

export function loader({ context }: Route.LoaderArgs) {
  return {
    exampleNotesEnabled: context.requestContext.settings.exampleNotesEnabled,
  };
}

export default function Home({
  loaderData,
}: Pick<Route.ComponentProps, "loaderData">) {
  return (
    <main>
      <h1>Blueprint</h1>
      <p>A full-stack starter kit for React Router applications.</p>
      {loaderData.exampleNotesEnabled && <Link to="/notes">Example notes</Link>}
    </main>
  );
}
