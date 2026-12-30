import { expect, test, type Page } from "@playwright/test";
import { holdScripts } from "./support/hydration";

/**
 * Le champ « Rechercher un barreau » de l'annuaire : ce qui y est écrit avant l'arrivée des scripts reste, et
 * sinon il suit l'adresse. Le titre des résultats, qui nomme le barreau cherché, dit que la page répond.
 */

const SALE = "4655881c-249d-4eab-beba-f2624d8a1af0";

/** L'annuaire répond sans avocat : pour une annonce, le barreau du tribunal ; sinon, le barreau demandé. */
async function mockDirectory(page: Page) {
  await page.route("**/api/lawyers/directory*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const barAssociation = query.has("saleId") ? "Bordeaux" : query.get("bar");
    return route.fulfill({
      json: {
        lawyers: [],
        pagination: { page: 1, pageSize: 50, total: 0, hasMore: false },
        sectorLabel: `Barreau de ${barAssociation}`,
        barAssociation,
        isDemo: false,
        officialSource: null,
      },
    });
  });
}

const barField = (page: Page) => page.getByRole("textbox", { name: "Rechercher un barreau" });
const resultsFor = (page: Page, bar: string) =>
  page.getByRole("heading", { name: `Aucun avocat trouvé pour le barreau de ${bar}` });

/** La page servie, avant tout script. */
async function openServedPage(page: Page, address: string) {
  await mockDirectory(page);
  const releaseScripts = await holdScripts(page);
  await page.goto(address, { waitUntil: "commit" });
  await expect(barField(page)).toBeVisible();
  return releaseScripts;
}

test("le barreau écrit très tôt reste, avec le focus, et la page servie n'est pas recréée", async ({
  page,
}) => {
  const releaseScripts = await openServedPage(page, "/avocats?bar=Pau");
  const servedTitle = await page.getByRole("heading", { level: 1 }).elementHandle();
  await barField(page).fill("Lyon");

  releaseScripts();
  await expect(resultsFor(page, "Pau")).toBeVisible();
  await expect(barField(page)).toHaveValue("Lyon");
  await expect(barField(page)).toBeFocused();
  expect(await servedTitle?.evaluate((title) => title.isConnected)).toBe(true);
});

test("depuis une annonce, le barreau écrit très tôt reste et l'annonce est reprise", async ({
  page,
}) => {
  const releaseScripts = await openServedPage(page, `/avocats?saleId=${SALE}`);
  await barField(page).fill("Lyon");

  releaseScripts();
  await expect(resultsFor(page, "Bordeaux")).toBeVisible();
  await expect(barField(page)).toHaveValue("Lyon");
  await expect(barField(page)).toBeFocused();
  await expect(page.locator('input[name="saleId"]')).toHaveValue(SALE);
  await expect(page.getByRole("link", { name: "Retour à l'annonce" })).toHaveAttribute(
    "href",
    `/sales/${SALE}`,
  );
});

test("depuis une annonce, le champ laissé vide reçoit le barreau du tribunal et garde le focus", async ({
  page,
}) => {
  const releaseScripts = await openServedPage(page, `/avocats?saleId=${SALE}`);
  await barField(page).focus();

  releaseScripts();
  await expect(barField(page)).toHaveValue("Bordeaux");
  await expect(barField(page)).toBeFocused();
});

test("depuis une annonce, seule la recherche d'un autre barreau quitte l'annonce", async ({
  page,
}) => {
  await mockDirectory(page);
  await page.goto(`/avocats?saleId=${SALE}`);
  await expect(barField(page)).toHaveValue("Bordeaux");
  const search = page.getByRole("button", { name: "Rechercher", exact: true });
  await search.click();
  await expect(page).toHaveURL(`/avocats?saleId=${SALE}&bar=Bordeaux`);
  await expect(barField(page)).toHaveValue("Bordeaux");

  await barField(page).fill("Lyon");
  await search.click();
  await expect(page).toHaveURL("/avocats?bar=Lyon");
  await expect(resultsFor(page, "Lyon")).toBeVisible();
  await expect(barField(page)).toHaveValue("Lyon");
});

test("une recherche envoyée avant l'arrivée des scripts aboutit", async ({ page }) => {
  const releaseScripts = await openServedPage(page, "/avocats");
  await barField(page).fill("Lyon");
  await page.getByRole("button", { name: "Rechercher", exact: true }).click({ noWaitAfter: true });
  await page.waitForURL("**/avocats?bar=Lyon", { waitUntil: "commit" });

  releaseScripts();
  await expect(resultsFor(page, "Lyon")).toBeVisible();
  await expect(barField(page)).toHaveValue("Lyon");
});

test("un lien interne vers l'annuaire sans filtre vide le champ, même après une saisie", async ({
  page,
}) => {
  await mockDirectory(page);
  await page.goto("/avocats?bar=Pau");
  await expect(resultsFor(page, "Pau")).toBeVisible();
  const title = await page.getByRole("heading", { level: 1 }).elementHandle();
  await barField(page).fill("Lyon");

  await page
    .getByRole("navigation", { name: "Navigation pied de page" })
    .getByRole("link", { name: "Annuaire des avocats" })
    .click();
  await expect(page).toHaveURL(/\/avocats$/);
  await expect(resultsFor(page, "Pau")).toHaveCount(0);
  await expect(barField(page)).toHaveValue("");
  // Le même titre est toujours là : la page n'a pas été rechargée.
  expect(await title?.evaluate((element) => element.isConnected)).toBe(true);
});
