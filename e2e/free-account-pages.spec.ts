import { expect, test, type Page } from "@playwright/test";

/** Compte gratuit, vu par un visiteur sur /login et /offres, souscription fermée. */
async function mock(page: Page) {
  await page.route("**/api/billing/offer", (route) =>
    route.fulfill({
      json: { configured: false, trialDays: 7, trialAvailable: false, label: "59 € / mois" },
    }),
  );
  await page.route("https://ci.supabase.co/**", (route) =>
    route.fulfill({ status: 200, json: [] }),
  );
}

async function expectNoHorizontalOverflow(page: Page) {
  const sizes = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.client);
}

test("/login?mode=investor propose le compte gratuit, sans promettre d'essai", async ({ page }) => {
  await mock(page);
  await page.goto("/login?mode=investor");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByTestId("login-free-promise")).not.toContainText("7 jours");
  await expect(page.locator("main [role=alert]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Créer mon compte gratuit" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("/offres annonce le tarif prévu et répond qu'il n'y a pas d'essai", async ({ page }) => {
  await mock(page);
  await page.goto("/offres");
  await expect(page.getByTestId("price-note")).toContainText("pas encore souscriptible");
  await page.getByText("Y a-t-il un essai gratuit ?").click();
  await expect(page.getByText(/^Non\. Le catalogue reste accessible/)).toBeVisible();
  await expectNoHorizontalOverflow(page);
});
