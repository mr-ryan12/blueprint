import type { Route } from "./+types/home";

export const meta: Route.MetaFunction = () => [{ title: "Blueprint" }];

export default function Home() {
  return (
    <main>
      <h1>Blueprint</h1>
      <p>A full-stack starter kit for React Router applications.</p>
    </main>
  );
}
