import { expect, test, type Page } from "@playwright/test";
import { pepiteCriteriaPayload, pepiteCriteriaViews } from "@/lib/sale-pepite-view";

/**
 * Fiche publique d'une vente (visiteur sans compte) : six ventes aux profils variés (dont une aux
 * valeurs transmises par l'avocat poursuivant), servies par le préchargement
 * `e2e/support/server-fetch-mock.cjs` côté serveur, et le repère « Pépite » dont la lecture des
 * critères répond d'abord 200 puis 503.
 */

const ids = {
  tribunal: "11111111-1111-4111-8111-111111111111",
  pepite: "77000000-0000-4000-8000-000000000002",
  notary: "77000000-0000-4000-8000-000000000003",
  past: "77000000-0000-4000-8000-000000000004",
  state: "77000000-0000-4000-8000-000000000005",
  lawyer: "77000000-0000-4000-8000-000000000006",
  postponed: "77000000-0000-4000-8000-000000000007",
};

const criteria = pepiteCriteriaPayload(
  pepiteCriteriaViews(
    ["pass:regime_open", "pass:sale_upcoming", "pass:test_c_cost"],
    [],
    "notary_auction",
  ),
);

/** Ce que le navigateur interroge : rien ne part vers la base. */
async function mockBrowser(page: Page, pepite: "ok" | "unavailable" = "ok") {
  await page.route("https://ci.supabase.co/**", (route) =>
    route.fulfill({ status: 200, json: [] }),
  );
  await page.route("**/api/sales/*/pepite*", (route) =>
    pepite === "ok"
      ? route.fulfill({ json: criteria })
      : route.fulfill({ status: 503, json: { ok: false, error: "Indisponible." } }),
  );
}

async function openSale(page: Page, id: string) {
  const response = await page.goto(`/sales/${id}`);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

async function expectNoHorizontalOverflow(page: Page) {
  const sizes = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.client);
}

test.describe("ventes aux profils variés", () => {
  test("une vente notariale sans ville, sans prix et sans date reste lisible", async ({ page }) => {
    await mockBrowser(page);
    await openSale(page, ids.notary);
    const body = page.locator("main");
    // Ni mise à prix ni date inventées : « À confirmer ».
    await expect(body).toContainText(/Mise à prix\s*À confirmer/);
    // Pas de date : pas de bouton d'agenda, la fiche ne dit pas qu'elle est passée.
    await expect(page.getByTestId("past-sale-date")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /agenda/i })).toHaveCount(0);
    await expect(page.getByTestId("public-signup")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("une vente dont la date est passée le dit, sans proposer d'agenda", async ({ page }) => {
    await mockBrowser(page);
    await openSale(page, ids.past);
    await expect(page.getByTestId("public-sale-over")).toContainText("Date de vente passée");
    await expect(page.getByRole("button", { name: /agenda/i })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /agenda/i })).toHaveCount(0);
    await expect(page.getByTestId("public-signup")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("une vente reportée le dit, sans l'ancienne date", async ({ page }) => {
    await mockBrowser(page);
    await openSale(page, ids.postponed);
    await expect(page.getByTestId("public-sale-over")).toContainText(
      "Vente reportée · nouvelle date à confirmer",
    );
    await expect(page.getByTestId("public-sale-deadline")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /agenda/i })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  });

  test("une vente domaniale sans prix n'invente pas de montant", async ({ page }) => {
    await mockBrowser(page);
    await openSale(page, ids.state);
    await expect(page.locator("main")).toContainText(/Prix non (communiqué|publié)/);
    await expect(page.getByTestId("public-signup")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("une vente au tribunal ordinaire n'a ni pastille ni bloc Pépite", async ({ page }) => {
    await mockBrowser(page);
    await openSale(page, ids.tribunal);
    await expect(page.getByTestId("pepite-badge")).toHaveCount(0);
    await expect(page.locator("#pepite")).toHaveCount(0);
    // Aucune valeur transmise par l'avocat poursuivant : aucune mention.
    await expect(page.getByTestId("lawyer-fact-source")).toHaveCount(0);
  });

  test("une valeur transmise par l'avocat poursuivant le dit à côté de la valeur", async ({
    page,
  }) => {
    // Le plus petit écran visé : 320 px de large, sur tous les projets (bureau comme mobile).
    await page.setViewportSize({ width: 320, height: 800 });
    await mockBrowser(page);
    await openSale(page, ids.lawyer);
    const mentions = page.getByTestId("lawyer-fact-source");
    // Mise à prix (texte retenu le 14/11/2026, sous le montant) et surface (une mention pour le bloc
    // « Le bien », qui nomme la valeur), chacune suivie du lien vers les pièces, dans le HTML du
    // serveur, sans attendre le navigateur.
    await expect(mentions).toHaveCount(2);
    await expect(mentions.nth(0)).toHaveText(
      "Source : avocat poursuivant, message du 12/11/2026. À confirmer dans le cahier des conditions de vente, comme toute donnée de la fiche. Où consulter le cahier",
    );
    await expect(mentions.nth(1)).toHaveText(
      "Source de la surface : avocat poursuivant, message du 12/11/2026. À confirmer dans le cahier des conditions de vente, comme toute donnée de la fiche. Où consulter le cahier",
    );
    for (const mention of await mentions.all()) {
      await mention.scrollIntoViewIfNeeded();
      await expect(mention).toBeVisible();
    }
    await expectNoHorizontalOverflow(page);
  });
});

test.describe("la fiche servie, sans JavaScript", () => {
  // Stockage vide : sans JavaScript, Firefox ne peut pas y poser la réponse aux cookies et se bloque.
  test.use({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });

  test("montre l'illustration et tous ses blocs, à leur place", async ({ page }) => {
    await openSale(page, ids.tribunal);
    const main = page.locator("main");
    await expect(main.getByRole("list", { name: "Pièces et sources" })).toBeVisible();
    await expect(main.getByRole("list", { name: "Déroulement de la vente" })).toBeVisible();
    await expect(main.getByRole("region", { name: "Pour aller plus loin" })).toBeVisible();
    await expect(
      main.getByRole("region", { name: "Être prévenu des nouvelles ventes" }),
    ).toBeVisible();
    await expect(main.getByRole("img", { name: /^Illustration générique/ })).toBeVisible();
  });
});

test.describe("repère « Pépite » de la fiche publique", () => {
  test("avec les critères : pastille, « Pourquoi ? » vers le bloc, et bloc verrouillé pour un visiteur", async ({
    page,
  }) => {
    await mockBrowser(page, "ok");
    await openSale(page, ids.pepite);
    await expect(page.getByTestId("pepite-badge").first()).toBeVisible();
    const block = page.locator("#pepite");
    await expect(block).toBeVisible();
    const why = page.getByRole("link", { name: "Pourquoi ?" });
    await expect(why).toHaveAttribute("href", "#pepite");
    // Un visiteur lit ce qui est réservé, jamais un montant ; une seule invitation par écran (N5) :
    // celle de la fiche de vente, pas une de plus dans le bloc.
    await expect(block).toContainText(
      "Montant et détail réservés à l’offre Analyse ou à une vente débloquée",
    );
    await expect(block.getByRole("link", { name: "Créez un compte gratuit" })).toHaveCount(0);
    await expect(block).not.toContainText("€");
  });

  test("si les critères ne se chargent pas (503) : ni lien mort, ni bloc, une ligne d'erreur", async ({
    page,
  }) => {
    await mockBrowser(page, "unavailable");
    await openSale(page, ids.pepite);
    await expect(page.getByTestId("pepite-badge").first()).toBeVisible();
    await expect(page.getByTestId("pepite-block-error")).toBeVisible();
    // « Pourquoi ? » n'existe plus : la pastille renvoie à la page de méthode.
    await expect(page.getByRole("link", { name: "Pourquoi ?" })).toHaveCount(0);
    await expect(page.locator("a[href='#pepite']")).toHaveCount(0);
    await expect(
      page
        .locator("main")
        .getByRole("link", { name: /Comment repérons-nous/ })
        .first(),
    ).toHaveAttribute("href", "/methode-pepites");
    await expectNoHorizontalOverflow(page);
  });

  test("la lecture lente laisse un emplacement, puis le bloc arrive sans lien mort entre-temps", async ({
    page,
  }) => {
    await page.route("https://ci.supabase.co/**", (route) =>
      route.fulfill({ status: 200, json: [] }),
    );
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/sales/*/pepite*", async (route) => {
      await gate;
      await route.fulfill({ json: criteria });
    });
    await openSale(page, ids.pepite);
    await expect(page.getByTestId("pepite-block-loading")).toBeVisible();
    await expect(page.getByRole("link", { name: "Pourquoi ?" })).toHaveCount(0);
    release();
    await expect(page.locator("#pepite")).toBeVisible();
    await expect(page.getByRole("link", { name: "Pourquoi ?" })).toHaveAttribute("href", "#pepite");
  });

  test("« Pourquoi ? » se suit au clavier jusqu'au bloc", async ({ page }) => {
    await mockBrowser(page, "ok");
    await openSale(page, ids.pepite);
    await page.getByRole("link", { name: "Pourquoi ?" }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#pepite$/);
  });
});

test.describe("barre du bas et bandeau des cookies, au premier écran d'un téléphone", () => {
  // Premier visiteur : personne n'a encore répondu au bandeau.
  test.use({ storageState: { cookies: [], origins: [] } });

  test("le défilement réserve la hauteur du bandeau plus celle de la barre", async ({ page }) => {
    await mockBrowser(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await openSale(page, ids.tribunal);
    await expect(page.getByTestId("cookie-consent-banner")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("public-signup-bar")).toBeVisible();

    const reserve = await page.evaluate(() => {
      const root = document.documentElement;
      // La hauteur que publie la barre, mesurée sur un élément témoin.
      const probe = document.createElement("div");
      probe.style.height = "var(--sale-mobile-bar-height)";
      document.body.append(probe);
      const bar = probe.getBoundingClientRect().height;
      probe.remove();
      return {
        scrollPadding: getComputedStyle(root).scrollPaddingBottom,
        banner: root.style.getPropertyValue("--cookie-banner-height"),
        bar,
      };
    });
    expect(reserve.banner).toMatch(/^[1-9]\d*px$/);
    expect(reserve.bar).toBe(88);
    expect(reserve.scrollPadding).toBe(`${parseFloat(reserve.banner) + reserve.bar}px`);
  });
});
