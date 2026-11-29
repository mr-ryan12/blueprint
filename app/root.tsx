import type { ReactNode } from "react";
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useRouteError,
  type HeadersFunction,
} from "react-router";
import "./app.css";

export const headers: HeadersFunction = ({ errorHeaders }) => {
  const headers = new Headers();
  for (const name of ["Cache-Control", "Allow", "Connection"]) {
    const value = errorHeaders?.get(name);
    if (value !== undefined && value !== null) headers.set(name, value);
  }
  return headers;
};

export function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary() {
  const error = useRouteError();
  let heading = "Unexpected Server Error";
  if (isRouteErrorResponse(error)) {
    if (error.status === 404) {
      heading = "Page not found";
    } else if (error.status === 413) {
      heading = "Request is too large";
    } else if (error.status >= 400 && error.status < 500) {
      heading = "Request could not be completed";
    }
  }
  return (
    <main>
      <h1>{heading}</h1>
    </main>
  );
}
