import { expect, test } from "@playwright/test";
import { shellBrowserOrigin } from "../../playwright.shell.config";

test.use({ baseURL: shellBrowserOrigin });

test("serves meaningful home content before client JavaScript runs", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
  });
  try {
    const page = await context.newPage();
    const response = await page.goto("/");

    expect(response?.status()).toBe(200);
    expect(response?.headers()["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(response?.headers()["x-powered-by"]).toBeUndefined();
    await expect(page).toHaveTitle("Blueprint");
    await expect(
      page.getByRole("main").getByRole("heading", { name: "Blueprint" }),
    ).toBeVisible();
    await expect(
      page.getByText("A full-stack starter kit for React Router applications."),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test("preserves valid correlation IDs and replaces malformed IDs", async ({
  request,
}) => {
  const correlated = await request.head("/", {
    headers: { "x-request-id": "browser-shell-1" },
  });
  const malformed = await request.get("/", {
    headers: { "x-request-id": "private/invalid" },
  });

  expect(correlated.ok()).toBe(true);
  expect(correlated.headers()["x-request-id"]).toBe("browser-shell-1");
  expect(await correlated.text()).toBe("");
  expect(malformed.ok()).toBe(true);
  expect(malformed.headers()["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
});

test("renders the shell's safe not-found boundary", async ({ page }) => {
  const response = await page.goto("/missing-blueprint-page");

  expect(response?.status()).toBe(404);
  await expect(
    page.getByRole("main").getByRole("heading", { name: "Page not found" }),
  ).toBeVisible();
});

test("keeps health and home available with the database and notes disabled", async ({
  page,
  request,
}) => {
  const live = await request.get("/healthz");
  expect(live.status()).toBe(200);
  expect(live.headers()["cache-control"]).toBe("no-store");
  expect(await live.text()).toBe("OK\n");

  const ready = await request.get("/readyz");
  expect(ready.status()).toBe(503);
  expect(ready.headers()["cache-control"]).toBe("no-store");
  expect(await ready.text()).toBe("Service Unavailable\n");

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Blueprint" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Example notes" })).toHaveCount(
    0,
  );

  const forged = "/notes?EXAMPLE_NOTES_ENABLED=true";
  const headers = {
    "x-example-notes-enabled": "true",
    cookie: "EXAMPLE_NOTES_ENABLED=true",
  };
  expect((await request.get(forged, { headers })).status()).toBe(404);
  expect(
    (
      await request.post(forged, {
        headers,
        form: { EXAMPLE_NOTES_ENABLED: "true" },
      })
    ).status(),
  ).toBe(404);
});

test("serves built JavaScript with immutable caching and conditional range responses", async ({
  page,
  request,
}) => {
  await page.goto("/");
  const preload = page.locator('link[rel="modulepreload"]').first();
  await expect(preload).toHaveAttribute("href", /^\/assets\/.+\.js$/);

  const assetUrl = await preload.getAttribute("href");
  if (!assetUrl) {
    throw new Error("The server did not send a module preload URL.");
  }
  const asset = await request.get(assetUrl);
  expect(asset.status()).toBe(200);
  expect(asset.headers()["content-type"]).toContain("javascript");
  expect(asset.headers()["cache-control"]).toBe(
    "public, max-age=31536000, immutable",
  );
  const etag = asset.headers()["etag"];
  const length = asset.headers()["content-length"];
  expect(etag).toBeTruthy();
  expect(length).toMatch(/^[1-9]\d*$/);

  const [fresh, partial, precondition, range] = await Promise.all([
    request.get(assetUrl, { headers: { "if-none-match": etag } }),
    request.get(assetUrl, { headers: { range: "bytes=0-0" } }),
    request.get(assetUrl, {
      headers: {
        "if-match": '"different-asset"',
        "x-request-id": "asset-precondition",
      },
    }),
    request.get(assetUrl, {
      headers: { range: `bytes=${length}-`, "x-request-id": "asset-range" },
    }),
  ]);

  expect(fresh.status()).toBe(304);
  expect(partial.status()).toBe(206);
  expect(partial.headers()["content-range"]).toBe(`bytes 0-0/${length}`);
  expect(await partial.body()).toHaveLength(1);
  expect(precondition.status()).toBe(412);
  expect(precondition.headers()["x-request-id"]).toBe("asset-precondition");
  expect(precondition.headers()["cache-control"]).toBe("no-store");
  expect(range.status()).toBe(416);
  expect(range.headers()["content-range"]).toBe(`bytes */${length}`);
  expect(range.headers()["x-request-id"]).toBe("asset-range");
  expect(range.headers()["cache-control"]).toBe("no-store");
});
