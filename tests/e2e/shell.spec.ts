import { expect, test } from "@playwright/test";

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

test("serves the shell's built JavaScript with immutable caching", async ({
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
  expect(asset.ok()).toBe(true);
  expect(asset.headers()["content-type"]).toContain("javascript");
  expect(asset.headers()["cache-control"]).toBe(
    "public, max-age=31536000, immutable",
  );
});
