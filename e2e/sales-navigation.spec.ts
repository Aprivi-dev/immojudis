import { expect, test, type Page } from "@playwright/test";
import { mapPreviewRows, type PreviewSearchRow } from "@/lib/search/preview-search";

/**
 * Navigation de /sales : « Retour » du navigateur (page, carte mobile, fenêtres, fiche), saisie des critères,
 * panne et liens d'évitement.
 * Le catalogue est servi par la route d'aperçu simulée ci-dessous, sur 3 pages de 24 annonces.
 */

/** La vente que le serveur de test sait servir (e2e/support/server-fetch-mock.cjs). */
const KNOWN_SALE = "11111111-1111-4111-8111-111111111111";
const TOTAL = 60;
const PAGE_SIZE = 24;
/**
 * Rang de la vente connue : la 11e annonce de la page 2. Depuis le lot 5a, le premier écran d'un
 * mobile montre déjà la première annonce sans défiler ; la vente doit donc être plus bas pour que
 * le test vérifie vraiment la restauration du défilement.
 */
const KNOWN_SALE_INDEX = PAGE_SIZE + 10;

function previewRow(index: number, knownIndex = KNOWN_SALE_INDEX): PreviewSearchRow {
  const id =
    index === knownIndex
      ? KNOWN_SALE
      : `78000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
  return {
    id,
    starting_price_eur: 60_000 + index * 1000,
    sale_venue_type: "tribunal",
    sale_verification_status: "verified",
    city: `Ville ${index + 1}`,
    department: "69",
    property_type: "apartment",
    sale_date: "2099-12-12T09:00:00.000Z",
    app_surface_m2: 40 + (index % 30),
    app_surface_kind: "habitable",
    rooms_count: 3,
    bedrooms_count: 2,
    bathrooms_count: 1,
    latitude: 45.76,
    longitude: 4.83,
    thumbnail_url: null,
    total_count: TOTAL,
  } as unknown as PreviewSearchRow;
}

/** `knownIndex` : rang (à partir de 0) où la recherche place la vente que le serveur sait servir. */
async function mockCatalogue(page: Page, knownIndex = KNOWN_SALE_INDEX) {
  await page.route("**/api/catalogue/preview*", async (route) => {
    const url = new URL(route.request().url());
    const pageNumber = Number(url.searchParams.get("page") ?? "1");
    const first = (pageNumber - 1) * PAGE_SIZE;
    const rows = Array.from({ length: Math.max(0, Math.min(PAGE_SIZE, TOTAL - first)) }, (_, i) =>
      previewRow(first + i, knownIndex),
    );
    await route.fulfill({
      status: 200,
      json: { items: mapPreviewRows(rows), count: TOTAL, mirrors: [] },
    });
  });
  await page.route("https://ci.supabase.co/**", (route) =>
    route.fulfill({ status: 200, json: [] }),
  );
}

test.describe("« Retour » sur /sales", () => {
  test("défait le changement de page au lieu de quitter la recherche", async ({ page }) => {
    await mockCatalogue(page);
    await page.goto("/sales");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // Le premier clic peut précéder l'hydratation (le lien se suit alors comme un lien ordinaire).
    await expect(async () => {
      await page.getByRole("link", { name: "Page suivante" }).click();
      await expect(page).toHaveURL(/[?&]page=2(&|$)/, { timeout: 1000 });
    }).toPass();

    await page.goBack();
    await expect(page).toHaveURL(/\/sales$/);
    await expect(page.getByRole("link", { name: "Page suivante" })).toBeVisible();
  });

  test("revient à la page 2 et au défilement après avoir ouvert une fiche", async ({ page }) => {
    await mockCatalogue(page);
    await page.goto("/sales?page=2");
    const saleLink = page.locator(`a[href^="/sales/${KNOWN_SALE}"]`).first();
    await expect(saleLink).toBeAttached();
    // Les liens du HTML n'ont pas de ?from= : l'origine s'ajoute quand on approche le lien.
    expect(await saleLink.getAttribute("href")).toBe(`/sales/${KNOWN_SALE}`);

    // Défilement explicite de la fenêtre jusqu'à la position réelle de l'annonce : WebKit ne semble pas
    // défiler de façon fiable avec scrollIntoViewIfNeeded() (non vérifié : WebKit absent en local).
    await saleLink.evaluate((link) => {
      window.scrollTo({
        top: link.getBoundingClientRect().top + window.scrollY - 80,
        behavior: "instant",
      });
    });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    const scrolledTo = await page.evaluate(() => window.scrollY);

    await saleLink.click();
    await expect(page).toHaveURL(new RegExp(`/sales/${KNOWN_SALE}`));
    // Le « Retour aux ventes » de la fiche ramène à la même page du catalogue, sur la carte ouverte.
    const back = page.getByRole("link", { name: /Retour aux ventes/ });
    await expect(back).toHaveAttribute("href", `/sales?page=2#sale-card-${KNOWN_SALE}`);

    await page.goBack();
    await expect(page).toHaveURL(/\/sales\?page=2$/);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(scrolledTo / 2);
  });

  test("ferme la carte mobile au lieu de quitter le site", async ({ page }, testInfo) => {
    test.skip(!testInfo.project.name.startsWith("mobile-"), "Carte plein écran des mobiles");
    await mockCatalogue(page);
    await page.goto("/sales");

    await expect(async () => {
      // « Voir sur la carte » n'apparaît qu'après un premier défilement (il couvrait le premier prix).
      await page.evaluate(() => window.scrollTo(0, 300));
      await page.getByRole("button", { name: "Voir sur la carte", exact: true }).click();
      await expect(page).toHaveURL(/[?&]map=true/, { timeout: 1000 });
    }).toPass();
    // Le bouton « Liste » de la carte plein écran : la bascule de vue de la liste porte le même nom.
    const map = page.getByRole("dialog", { name: "Carte des ventes" });
    await expect(map.getByRole("button", { name: "Liste" })).toBeVisible();
    // Fenêtre modale : la bascule de vue, derrière elle, n'est plus exposée ; un seul « Liste ».
    await expect(page.getByRole("button", { name: "Liste" })).toHaveCount(1);

    await page.goBack();
    await expect(page).toHaveURL(/\/sales$/);
    await expect(map).toBeHidden();
  });
});

test.describe("« Retour » sur téléphone : fenêtres de /sales", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(!testInfo.project.name.startsWith("mobile-"), "Fenêtres plein écran des mobiles");
    await mockCatalogue(page);
  });

  test("referme les filtres et garde les critères choisis, puis les défait", async ({ page }) => {
    await page.goto("/offres");
    await page.goto("/sales");
    const filters = page.getByRole("dialog", { name: "Tous les filtres" });
    const openFilters = page
      .getByRole("group", { name: "Filtres rapides" })
      .getByRole("button", { name: /^Filtres/ });
    await expect(async () => {
      // Déjà ouverte, encore en chargement : le bouton est recouvert, ne pas y revenir.
      if (!(await filters.isVisible())) await openFilters.click();
      await expect(filters.getByRole("button", { name: "Fermer" })).toBeVisible({ timeout: 1000 });
    }).toPass();
    await page.goBack();
    await expect(filters).toBeHidden();
    await expect(page).toHaveURL(/\/sales$/);

    await openFilters.click();
    await filters.getByRole("button", { name: "Au tribunal" }).click();
    await expect(page).toHaveURL(/\/sales\?saleType=tribunal$/);
    await page.goBack();
    await expect(filters).toBeHidden();
    await expect(page).toHaveURL(/\/sales\?saleType=tribunal$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/sales$/);
  });

  /** Le comparateur ouvert sur une vente, « /offres » étant la page d'avant. */
  async function openComparison(page: Page) {
    await page.goto("/offres");
    await page.goto("/sales");
    const open = page.getByRole("button", { name: "Comparer (1)" });
    await expect(async () => {
      // Le choix reste d'un essai à l'autre : ne pas le retirer.
      if (!(await open.isVisible())) {
        await page
          .getByRole("button", { name: /^Comparer Appartement/ })
          .first()
          .click();
      }
      await expect(open).toBeVisible({ timeout: 1000 });
    }).toPass();
    await open.click();
    await expect(page.getByRole("dialog")).toBeVisible();
  }

  test("referme le comparateur", async ({ page }) => {
    await openComparison(page);
    await page.goBack();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page).toHaveURL(/\/sales$/);
  });

  const onWindowEntry = (page: Page) =>
    page.evaluate(() => Boolean(window.history.state?.pageWindow));

  test("page rechargée comparateur ouvert : un seul « Retour » en sort, « Avancer » ne boucle pas", async ({
    page,
  }) => {
    await openComparison(page);
    expect(await onWindowEntry(page)).toBe(true);
    await page.reload();
    await expect.poll(() => onWindowEntry(page)).toBe(false);
    await expect(page).toHaveURL(/\/sales$/);

    await page.goForward();
    await expect.poll(() => onWindowEntry(page)).toBe(true);
    // Le temps qu'un retour automatique, s'il se rejouait, ait lieu.
    await page.waitForTimeout(500);
    expect(await onWindowEntry(page)).toBe(true);
    await expect(page.getByRole("dialog")).toBeHidden();
    await page.goBack();
    await page.goBack();
    await expect(page).toHaveURL(/\/offres$/);
  });

  test("page rechargée filtres ouverts : le critère choisi reste, « Retour » le défait", async ({
    page,
  }) => {
    await page.goto("/sales");
    const filters = page.getByRole("dialog", { name: "Tous les filtres" });
    await expect(async () => {
      if (!(await filters.isVisible())) {
        await page
          .getByRole("group", { name: "Filtres rapides" })
          .getByRole("button", { name: /^Filtres/ })
          .click();
      }
      await expect(filters.getByRole("button", { name: "Fermer" })).toBeVisible({ timeout: 1000 });
    }).toPass();
    await filters.getByRole("button", { name: "Au tribunal" }).click();
    await expect(page).toHaveURL(/\/sales\?saleType=tribunal$/);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(/\/sales\?saleType=tribunal$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/sales$/);
  });

  /** La carte ouverte en plein écran, « /offres » étant la page d'avant. */
  async function openMap(page: Page) {
    await page.goto("/offres");
    await page.goto("/sales");
    await expect(async () => {
      await page.evaluate(() => window.scrollTo(0, 300));
      await page.getByRole("button", { name: "Voir sur la carte", exact: true }).click();
      await expect(page).toHaveURL(/[?&]map=true/, { timeout: 1000 });
    }).toPass();
    return page.getByRole("dialog", { name: "Carte des ventes" });
  }

  for (const close of ["« Liste »", "« Retour »"]) {
    test(`zone choisie sur la carte : ${close} la garde, un autre « Retour » la défait`, async ({
      page,
    }) => {
      const map = await openMap(page);
      // Sans jeton Mapbox, pas de carte à déplacer : la même écriture que « Rechercher dans cette zone ».
      await page.evaluate(() => {
        const { mobileMap } = window.history.state;
        window.history.replaceState({ mobileMap }, "", "/sales?map=true&bbox=-0.7,44.7,-0.5,44.9");
      });
      await expect(page).toHaveURL(/bbox=/);
      // Le temps que le routeur suive l'adresse.
      await page.waitForTimeout(500);
      if (close === "« Liste »") await map.getByRole("button", { name: "Liste" }).click();
      else await page.goBack();
      await expect(map).toBeHidden();
      await expect(page).toHaveURL(/\/sales\?bbox=[^&]+$/);
      await page.goBack();
      await expect(page).toHaveURL(/\/sales$/);
      await page.goBack();
      await expect(page).toHaveURL(/\/offres$/);
    });
  }

  test("fiche ouverte depuis la carte, puis « Retour » et « Liste » : un seul « Retour » sort de la page", async ({
    page,
  }) => {
    const map = await openMap(page);
    // Sans jeton Mapbox, pas de bulle à toucher : son lien est un lien ordinaire, suivi ici de même.
    await page.evaluate((id) => {
      const link = document.createElement("a");
      link.href = `/sales/${id}`;
      document.body.append(link);
      link.click();
    }, KNOWN_SALE);
    await expect(page).toHaveURL(new RegExp(`/sales/${KNOWN_SALE}`));
    await page.goBack();
    await expect(page).toHaveURL(/\/sales\?map=true$/);
    await map.getByRole("button", { name: "Liste" }).click();
    await expect(map).toBeHidden();
    await expect(page).toHaveURL(/\/sales$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/offres$/);
  });

  test("page quittée depuis le comparateur : « Retour » la rend, puis en sort", async ({
    page,
  }) => {
    await openComparison(page);
    const comparison = page.getByRole("dialog");
    await comparison.getByRole("button", { name: "Enregistrer ou partager" }).click();
    await comparison.getByRole("link", { name: "Se connecter ou créer un compte" }).click();
    await expect(page).toHaveURL(/\/login/);

    await page.goBack();
    await expect(page).toHaveURL(/\/sales$/);
    await expect(comparison).toBeHidden();
    // L'entrée de la fenêtre est défaite dès que la page est prête.
    await expect
      .poll(() => page.evaluate(() => Boolean(window.history.state?.pageWindow)))
      .toBe(false);
    await page.goBack();
    await expect(page).toHaveURL(/\/offres$/);
  });
});

test.describe("filtres rapides sur téléphone", () => {
  test("les critères choisis n'élargissent pas la page", async ({ page }, testInfo) => {
    test.skip(!testInfo.project.name.startsWith("mobile"), "Rangée propre au téléphone");
    await mockCatalogue(page);
    await page.goto("/sales?minSaleDate=2027-01-05&maxPrice=100000&homeTypes=house");
    await expect(page.getByRole("group", { name: "Filtres rapides" })).toBeVisible();
    // Une page trop large fait dézoomer le téléphone et sortir la barre du bas de l'écran.
    const { content, screen } = await page.evaluate(() => ({
      content: document.documentElement.scrollWidth,
      screen: document.documentElement.clientWidth,
    }));
    expect(content).toBe(screen);
  });
});

test.describe("critères saisis au clavier", () => {
  test("la date de fin tapée chiffre à chiffre garde la date de début", async ({
    page,
    hasTouch,
    browserName,
  }) => {
    await mockCatalogue(page);
    await page.goto("/sales?minSaleDate=2027-01-05");
    const to = page.getByLabel("Date de vente maximum");
    await expect(async () => {
      if (!(await to.isVisible())) {
        await page
          .getByRole("button", { name: /Date de vente/ })
          .filter({ visible: true })
          .click();
      }
      await expect(to).toBeVisible({ timeout: 1000 });
    }).toPass();

    await to.focus();
    await expect(to).toBeFocused();
    // Entre deux chiffres, plus que l'attente avant l'écriture de l'adresse : chaque étape de l'année y passerait.
    const delay = 400;
    if (hasTouch || browserName === "webkit") {
      // Aucune date au clavier, même sur une page vide, pour le WebKit de Playwright hors macOS ni pour le
      // Chromium tactile de la CI ; un téléphone, lui, ouvre son calendrier. Le champ reçoit donc une à une
      // les valeurs que donne la frappe de l'année.
      for (const year of ["0002", "0020", "0202", "2027"]) {
        await to.fill(`${year}-02-02`);
        await page.waitForTimeout(delay);
      }
    } else {
      // Le 2 février se tape pareil quel que soit l'ordre jour et mois, celui de la langue du navigateur.
      await page.keyboard.type("02022027", { delay });
    }
    await expect(to).toHaveValue("2027-02-02");
    await expect(page.getByLabel("Date de vente minimum")).toHaveValue("2027-01-05");
    await expect(page).toHaveURL(/minSaleDate=2027-01-05&maxSaleDate=2027-02-02/);
  });

  test("une ville tapée s'applique à la sortie du champ", async ({ page }) => {
    await mockCatalogue(page);
    await page.goto("/sales");
    const place = page.getByRole("textbox", { name: "Ville, département ou région" });
    await expect(async () => {
      await place.fill("");
      await place.pressSequentially("Bordeaux");
      await page.keyboard.press("Tab");
      await expect(page).toHaveURL(/\/sales\?city=Bordeaux$/, { timeout: 1500 });
    }).toPass();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("à Bordeaux");

    await place.pressSequentially("x");
    await page.keyboard.press("Escape");
    await expect(place).toHaveValue("Bordeaux");
  });

  /** Page prête à réagir : une première ville validée, puis « Bordeaux » tapé sans quitter le champ. */
  async function typeCity(page: Page) {
    await mockCatalogue(page, 0);
    await page.goto("/sales");
    const place = page.getByRole("textbox", { name: "Ville, département ou région" });
    await expect(async () => {
      await place.fill("Pau");
      await place.press("Enter");
      await expect(page).toHaveURL(/\/sales\?city=Pau$/, { timeout: 1500 });
    }).toPass();
    await page.evaluate(() => window.scrollTo(0, 100));
    await place.fill("Bordeaux");
  }

  test("une ville tapée puis la carte : « Retour » referme la carte et garde la ville", async ({
    page,
  }, testInfo) => {
    test.skip(!testInfo.project.name.startsWith("mobile-"), "Carte plein écran des mobiles");
    await typeCity(page);
    await page.getByRole("button", { name: "Voir sur la carte", exact: true }).click();
    const map = page.getByRole("dialog", { name: "Carte des ventes" });
    await expect(map).toBeVisible();
    await expect(page).toHaveURL(/\/sales\?city=Bordeaux&map=true$/);
    await page.goBack();
    await expect(map).toBeHidden();
    await expect(page).toHaveURL(/\/sales\?city=Bordeaux$/);
  });

  test("une ville tapée puis une fiche : la fiche s'ouvre, « Retour » rend la ville", async ({
    page,
  }) => {
    await typeCity(page);
    await page.locator(`a[href^="/sales/${KNOWN_SALE}"]`).first().click();
    await expect(page).toHaveURL(new RegExp(`/sales/${KNOWN_SALE}`));
    await page.goBack();
    await expect(page).toHaveURL(/\/sales\?city=Bordeaux$/);
  });
});

test("« Réessayer » après une panne relance la liste et le total", async ({ page }) => {
  await mockCatalogue(page);
  let down = true;
  await page.route("**/api/catalogue/preview*", (route) =>
    down ? route.fulfill({ status: 503, json: { error: "panne" } }) : route.fallback(),
  );
  await page.goto("/sales");
  const retry = page.getByRole("button", { name: "Réessayer" });
  await expect(async () => {
    await page.getByRole("button", { name: "Chez le notaire" }).click();
    await expect(page).toHaveURL(/[?&]saleType=notary/, { timeout: 1500 });
  }).toPass();
  await expect(retry).toBeVisible({ timeout: 20_000 });
  down = false;
  await retry.click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("60 ventes");
  await expect(page.getByRole("link", { name: "Page suivante" })).toBeVisible();
});

/** Ouvre la fiche de la vente connue depuis la recherche `search`, comme un clic dans la liste. */
async function openKnownSaleFrom(page: Page, search: string) {
  await page.goto(search);
  const saleLink = page.locator(`a[href^="/sales/${KNOWN_SALE}"]`).first();
  await expect(saleLink).toBeAttached();
  await saleLink.evaluate((link) => {
    window.scrollTo({
      top: link.getBoundingClientRect().top + window.scrollY - 80,
      behavior: "instant",
    });
  });
  await saleLink.click();
  await expect(page).toHaveURL(new RegExp(`/sales/${KNOWN_SALE}`));
}

test.describe("fiche ouverte depuis la recherche : vente précédente et suivante", () => {
  test("dit « 35 sur 60 dans votre recherche » et mène aux voisines de la page", async ({
    page,
  }) => {
    await mockCatalogue(page);
    await page.goto("/sales?page=2");
    const saleLink = page.locator(`a[href^="/sales/${KNOWN_SALE}"]`).first();
    await expect(saleLink).toBeAttached();
    await saleLink.evaluate((link) => {
      window.scrollTo({
        top: link.getBoundingClientRect().top + window.scrollY - 80,
        behavior: "instant",
      });
    });
    await saleLink.click();
    await expect(page).toHaveURL(new RegExp(`/sales/${KNOWN_SALE}`));

    const nav = page.getByRole("navigation", { name: "Ventes de votre recherche" });
    await expect(nav).toContainText("35 sur 60 dans votre recherche");
    const from = encodeURIComponent("/sales?page=2");
    await expect(
      nav.getByRole("link", { name: "Vente précédente de votre recherche" }),
    ).toHaveAttribute("href", `/sales/${previewRow(KNOWN_SALE_INDEX - 1).id}?from=${from}`);
    await expect(
      nav.getByRole("link", { name: "Vente suivante de votre recherche" }),
    ).toHaveAttribute("href", `/sales/${previewRow(KNOWN_SALE_INDEX + 1).id}?from=${from}`);
    // « Retour » ne change pas, et la page ne déborde pas.
    await expect(page.getByRole("link", { name: /Retour aux ventes/ })).toHaveAttribute(
      "href",
      `/sales?page=2#sale-card-${KNOWN_SALE}`,
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });

  test("fin de page : « Suivante » ouvre la page de résultats suivante, au début de la liste", async ({
    page,
  }) => {
    // La 48e vente : la dernière de la page 2, quand 12 ventes suivent encore sur la page 3.
    await mockCatalogue(page, 2 * PAGE_SIZE - 1);
    await openKnownSaleFrom(page, "/sales?page=2");

    const nav = page.getByRole("navigation", { name: "Ventes de votre recherche" });
    await expect(nav).toContainText("48 sur 60 dans votre recherche");
    const next = nav.getByRole("link", { name: "Page suivante des résultats" });
    await expect(next).toHaveAttribute("href", "/sales?page=3#sales-results");
    await next.click();
    await expect(page).toHaveURL(/\/sales\?page=3#sales-results$/);
    // La 49e vente, première de la page 3, est à l'écran sans défiler.
    await expect(page.getByRole("link", { name: /Ville 49\b/ }).first()).toBeInViewport();
  });

  test("début de page : « Précédente » ouvre la page de résultats précédente, à la fin de la liste", async ({
    page,
  }) => {
    // La 25e vente : la première de la page 2.
    await mockCatalogue(page, PAGE_SIZE);
    await openKnownSaleFrom(page, "/sales?page=2");

    const nav = page.getByRole("navigation", { name: "Ventes de votre recherche" });
    await expect(nav).toContainText("25 sur 60 dans votre recherche");
    const previous = nav.getByRole("link", { name: "Page précédente des résultats" });
    await expect(previous).toHaveAttribute("href", "/sales#sales-pagination");
    await previous.click();
    await expect(page).toHaveURL(/\/sales#sales-pagination$/);
    // Fin de la page 1 : la 24e vente, celle qui précède la fiche dans la recherche.
    await expect(page.getByRole("link", { name: /Ville 24\b/ }).first()).toBeInViewport();
  });

  test("dernière vente de la recherche : « Suivante » reste grisée", async ({ page }) => {
    await mockCatalogue(page, TOTAL - 1);
    await openKnownSaleFrom(page, "/sales?page=3");

    const nav = page.getByRole("navigation", { name: "Ventes de votre recherche" });
    await expect(nav).toContainText("60 sur 60 dans votre recherche");
    await expect(nav.getByRole("link")).toHaveCount(1);
    await expect(nav.getByRole("link")).toHaveAccessibleName("Vente précédente de votre recherche");
  });

  test("arrivée directe : aucune navigation, ni dans le HTML du serveur", async ({ page }) => {
    const address = `/sales/${KNOWN_SALE}?from=${encodeURIComponent("/sales?page=2")}`;
    const html = await (await page.request.get(address)).text();
    expect(html).not.toContain("Ventes de votre recherche");

    await mockCatalogue(page);
    await page.goto(address);
    await expect(page.getByRole("link", { name: /Retour aux ventes/ })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Ventes de votre recherche" })).toHaveCount(
      0,
    );
  });
});

test("la liste garde sa longueur : une annonce pas encore à l'écran occupe déjà sa place", async ({
  page,
}) => {
  await mockCatalogue(page);
  await page.goto("/sales");
  const listings = page.locator("article").filter({ has: page.locator('[id^="sale-card-"]') });
  await expect(listings).toHaveCount(PAGE_SIZE);
  const heights = await listings.evaluateAll((cards) =>
    cards.map((card) => Math.round(card.getBoundingClientRect().height)),
  );
  expect(heights.filter((height) => height < 100)).toEqual([]);
});

test.describe("liens d'évitement de /sales", () => {
  test("mènent aux résultats, à la pagination et à la carte, dans cet ordre au clavier", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "Parcours au clavier du bureau");
    await mockCatalogue(page);
    await page.goto("/sales");
    await expect(page.getByRole("link", { name: "Page suivante" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Aller à la carte" })).toBeAttached();

    const seen: string[] = [];
    for (let presses = 0; presses < 12 && seen.length < 3; presses += 1) {
      await page.keyboard.press("Tab");
      const text = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
      if (/^Aller (aux résultats|à la pagination|à la carte)$/.test(text)) seen.push(text);
    }
    expect(seen).toEqual(["Aller aux résultats", "Aller à la pagination", "Aller à la carte"]);

    await page.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: "Carte des ventes" })).toBeFocused();
  });
});
